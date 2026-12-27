import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitize, validBatch, validEvent } from '../src/telemetry/schema.ts';
import { classifyTranslateError, errorType } from '../src/telemetry/errors.ts';
import { EventQueue } from '../src/telemetry/queue.ts';
import worker from '../workers/telemetry/index.ts';

const common = {
  installId: 'bdf16d8d-e959-43bb-8042-c666a387be1a',
  extVersion: '0.2.0', vscodeVersion: '1.85.0-insider', platform: 'darwin',
  uiLanguage: 'zh-cn', appName: 'Visual Studio Code', timestamp: Date.now()
};
const newFeatures = ['figure_analyze', 'paper_qa', 'related_recommend', 'topic_tracker'] as const;
const activation = { ...common, event: 'activate' } as const;

test('only allow known events with exactly their own enum properties', () => {
  for (const event of ['activate', 'pdf_open', 'key_config_open', 'translate_first_success', 'waitlist_click', 'cloud_cta_click', 'cloud_key_saved']) {
    assert.deepEqual(sanitize(event), { event });
    assert.ok(validEvent({ ...common, event }));
    assert.equal(validEvent({ ...common, event, key: 'private' }), false);
    assert.equal(sanitize(event, { title: 'private' }), undefined);
  }
  for (const [event, props] of [
    ['key_config_success', { engine: 'openai' }],
    ['feature_use', { feature: 'export' }],
    ['translate_error', { errorType: 'network' }]
  ] as const) {
    assert.deepEqual(sanitize(event, props), { event, ...props });
    assert.equal(sanitize(event, { ...props, apiKey: 'private' }), undefined);
    assert.equal(sanitize(event), undefined);
  }
  assert.equal(sanitize('key_config_success', { engine: 'https://private' }), undefined);
  for (const feature of newFeatures) {
    const usage = { event: 'feature_use', feature };
    assert.deepEqual(sanitize('feature_use', { feature }), usage);
    assert.ok(validEvent({ ...common, ...usage }));
    assert.equal(validEvent({ ...common, ...usage, query: 'private' }), false);
  }
  assert.equal(sanitize('feature_use', { feature: 'unknown' }), undefined);
  assert.equal(sanitize('feature_use', { feature: ['export'] }), undefined);
  assert.equal(sanitize('translate_error', { errorType: 'raw message' }), undefined);
  assert.equal(sanitize('constructor'), undefined);
  assert.equal(sanitize('activate', null), undefined);
});

test('reject unsafe or extra common properties and invalid envelopes', () => {
  assert.ok(validEvent(activation));
  for (const extra of [
    { fileName: 'x' }, { platform: 'secret' }, { uiLanguage: 'en/path' }, { timestamp: 'today' },
    { appName: '/tmp/private.pdf' }, { installId: 'machine' }, { extVersion: 'https://host' },
    { vscodeVersion: undefined }, { event: 'error' }, { props: {} }
  ]) assert.equal(validEvent({ ...activation, ...extra }), false);
  for (const body of [null, {}, [], { events: [] }, { events: [activation], ip: 'x' },
    { events: Array(21).fill(activation) }]) assert.equal(validBatch(body), false);
  assert.ok(validBatch({ events: Array(20).fill(activation) }));
});

test('error details collapse to bounded categories', () => {
  for (const [err, expected] of [
    [{ status: 401 }, 'auth'], [new Error('DeepL 请求失败 403: private'), 'auth'],
    [{ status: 429 }, 'rate_limit'], [{ status: 422 }, 'bad_request'],
    [{ status: 408 }, 'timeout'], [{ code: 'ETIMEDOUT' }, 'timeout'],
    [new Error('fetch failed'), 'network'], [{ code: 'ENOTFOUND' }, 'network'],
    [{ status: 503 }, 'other'], [new Error('private'), 'other'], [null, 'other']
  ]) {
    const { category, status } = classifyTranslateError(err);
    assert.equal(errorType(category, status), expected);
  }
});

test('queue signals at 20, caps at 100, preserves order and clears', () => {
  const queue = new EventQueue();
  for (let i = 1; i <= 125; i++) assert.equal(queue.enqueue({ ...activation, timestamp: i }), i >= 20);
  assert.equal(queue.size, 100);
  assert.deepEqual(queue.take().map(e => e.timestamp), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(queue.size, 80);
  queue.clear();
  assert.deepEqual(queue.take(), []);
});

test('Worker validates whole batch before writing and discards headers', async () => {
  const points: unknown[] = [];
  const env = { EVENTS: { writeDataPoint: (point: unknown) => points.push(point) } };
  const send = async (body: string) => (await worker.fetch(new Request('https://test.invalid/v1/events', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' }, body
  }), env)).status;
  assert.equal(await send('x'.repeat(16385)), 413);
  assert.equal(await send('{'), 400);
  assert.equal(await send(JSON.stringify({ events: [activation, { ...activation, path: 'x' }] })), 400);
  assert.deepEqual(points, []);
  assert.equal(await send(JSON.stringify({ events: [{ ...common, event: 'feature_use', feature: 'export' }] })), 204);
  assert.deepEqual(points, [{
    indexes: [common.installId], doubles: [common.timestamp],
    blobs: ['feature_use', common.extVersion, common.platform, common.appName, common.uiLanguage, 'export', common.vscodeVersion]
  }]);
});

test('logger respects live switches, drops queued data and remembers first success', async t => {
  const previous = process.env.CHUNZEN_TELEMETRY_ENDPOINT;
  process.env.CHUNZEN_TELEMETRY_ENDPOINT = 'https://test.invalid/v1/events';
  t.after(() => {
    if (previous === undefined) delete process.env.CHUNZEN_TELEMETRY_ENDPOINT;
    else process.env.CHUNZEN_TELEMETRY_ENDPOINT = previous;
  });
  const vscode = await import('vscode');
  const { DEFAULT_TELEMETRY_ENDPOINT, initTelemetry, disposeTelemetry, track, trackPanelEvent } = await import('../src/telemetry/index.ts');
  assert.equal(DEFAULT_TELEMETRY_ENDPOINT, 'https://api.chunzen.haocit.com/v1/events');
  const state = new Map();
  const context = {
    globalState: { get: key => state.get(key), update: async (k, v) => state.set(k, v) },
    extension: { packageJSON: { version: common.extVersion } }
  };
  const messages = [];
  const requests = [];
  let usage = true;
  let changeUsage, changeConfig;
  globalThis.__chunzenTestLocale = 'en';
  const config = vscode.workspace.getConfiguration('chunzen');
  await config.update('telemetry.enabled', true);
  vscode.env.appName = 'Cursor';
  vscode.env.createTelemetryLogger = (sender, options) => ({
    get isUsageEnabled() { return usage; },
    onDidChangeEnableStates(cb) { changeUsage = cb; return { dispose() {} }; },
    logUsage(name, data) {
      if (!options.ignoreBuiltInCommonProperties) data.machine = 'private';
      if (usage) sender.sendEventData('HaoC.chunzen/' + name, data);
    },
    dispose() {}
  });
  vscode.workspace.onDidChangeConfiguration = cb => {
    changeConfig = () => cb({ affectsConfiguration: () => true });
    return { dispose() {} };
  };
  let choice = 'OK';
  t.mock.method(vscode.window, 'showInformationMessage', async message => {
    messages.push(message);
    return choice;
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://test.invalid/v1/events');
    requests.push(JSON.parse(options.body));
    return new Response(null, { status: 204 });
  });
  t.after(disposeTelemetry);
  initTelemetry(context);
  track('activate');
  usage = false;
  changeUsage();
  track('pdf_open');
  usage = true;
  changeUsage();
  track('activate');
  await config.update('telemetry.enabled', false);
  changeConfig();
  track('pdf_open');
  await config.update('telemetry.enabled', true);
  changeConfig();
  trackPanelEvent('activate');
  trackPanelEvent('key_config_open', { path: 'private' });
  trackPanelEvent('key_config_open');
  trackPanelEvent('cloud_cta_click', { url: 'private' });
  trackPanelEvent('cloud_key_saved');
  trackPanelEvent('feature_use', { feature: 'export' });
  trackPanelEvent('cloud_cta_click');
  track('cloud_key_saved');
  for (const feature of newFeatures) trackPanelEvent('feature_use', { feature });
  track('translate_first_success');
  track('translate_first_success');
  await disposeTelemetry();
  initTelemetry(context);
  track('translate_first_success');
  track('pdf_open');
  await disposeTelemetry();
  assert.equal(messages.length, 1);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(validBatch));
  const events = requests.flatMap(r => r.events);
  assert.deepEqual(events.map(e => e.event), [
    'key_config_open', 'cloud_cta_click', 'cloud_key_saved', ...newFeatures.map(() => 'feature_use'),
    'translate_first_success', 'pdf_open'
  ]);
  assert.deepEqual(events.filter(e => e.event === 'feature_use').map(e => e.feature), newFeatures);
  assert.equal(new Set(events.map(e => e.installId)).size, 1);

  initTelemetry(context);
  for (let n = 0; n < 19; n++) track('pdf_open');
  assert.equal(requests.length, 2);
  track('pdf_open');
  assert.equal(requests[2].events.length, 20);
  await disposeTelemetry();

  state.clear();
  choice = 'Disable';
  initTelemetry(context);
  track('activate');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(config.get('telemetry.enabled'), false);
  track('pdf_open');
  await disposeTelemetry();
  assert.equal(requests.length, 3);
});
