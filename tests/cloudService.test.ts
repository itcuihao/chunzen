import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CloudService, DEFAULT_CLOUD_BASE_URL, retrieveChunks } from '../src/services/cloudService.ts';

import { CloudCoordinator } from '../src/sidePanel/cloudCoordinator.ts';
import { ConfigService } from '../src/services/configService.ts';
import { DocumentSessionStore } from '../src/services/documentSessionStore.ts';
import { SECRET_KEYS, secretStore } from '../src/services/secretStore.ts';
import type { ExtToPanelMessage } from '../src/types/messages.ts';
import { TopicTrackerService } from '../src/services/topicTrackerService.ts';

const key = 'cz_live_test';
const plan = { plan_code: 'beta', plan_label: 'Beta', expires_at: null };
const status = {
  ...plan, activated_at: '2026-01-01T00:00:00Z', active: true, expired: false, exhausted: false,
  remaining_percent: 80, estimated_papers_left: 5
};

function mock(data: unknown, statusCode = 200, base = '', language: 'zh-CN' | 'en' = 'zh-CN') {
  const calls: { url: string; method?: string; auth: string | null; body?: unknown }[] = [];
  const client = new CloudService(base, async (url, init) => {
    calls.push({
      url: String(url), method: init?.method, auth: new Headers(init?.headers).get('Authorization'),
      body: init?.body ? JSON.parse(String(init.body)) : undefined
    });
    return Response.json(data, { status: statusCode });
  }, language);
  return { client, calls };
}

test('status uses the official host by default, trims overrides and sends no body', async () => {
  assert.equal(DEFAULT_CLOUD_BASE_URL, 'https://api.chunzen.haocit.com');
  for (const base of ['', ' https://cloud.example.org/ ']) {
    const { client, calls } = mock(status, 200, base);
    assert.deepEqual(await client.getStatus(key), status);
    assert.deepEqual(calls, [{ url: (base ? 'https://cloud.example.org' : DEFAULT_CLOUD_BASE_URL) + '/v1/status',
      auth: 'Bearer ' + key, method: 'GET', body: undefined }]);
  }
});

test('only renewal sends the current key and accepts a keyless response', async () => {
  for (const renewed of [false, true]) {
    const data = { ...plan, renewed, ...(!renewed && { key }) };
    const { client, calls } = mock(data);
    assert.deepEqual(await client.redeemOrder(' 123 ', renewed ? key : undefined), data);
    assert.deepEqual(calls, [{ url: DEFAULT_CLOUD_BASE_URL + '/v1/redeem', method: 'POST',
      auth: renewed ? 'Bearer ' + key : null, body: { order_no: '123' } }]);
  }
});

function taskMock(task: string, result: unknown, input: object) {
  const { client, calls } = mock({ task, result });
  return { client, check: (actual: unknown) => {
    assert.deepEqual(actual, result);
    assert.deepEqual(calls, [{ url: DEFAULT_CLOUD_BASE_URL + '/v1/translate', auth: 'Bearer ' + key,
      method: 'POST', body: { task, target_lang: 'en', stream: false, ...input } }]);
  } };
}

test('figure analysis with and without image', async () => {
  for (const image of [undefined, { mime: 'image/png' as const, base64: 'YQ==' }]) {
    const input = { caption: 'Fig 1', refs: ['Fig 1 shows growth.'], ...(image && { image }) };
    const { client, check } = taskMock('figure_analyze', { kind: 'figure', summary: 'growth', x_axis: 'time',
      y_axis: null, findings: ['increase'], conclusion: 'steady', limitations: [] }, input);
    check(await client.figureAnalyze(key, 'en', input));
  }
});

test('question and evidence IDs round trip', async () => {
  const chunks = [{ id: 'p7-b3', text: 'Growth was steady.' }];
  const question = 'What changed?';
  const { client, check } = taskMock('paper_qa', {
    answer: 'Growth', insufficient_evidence: false, evidence_ids: ['p7-b3']
  }, { question, chunks });
  check(await client.paperQA(key, 'en', question, chunks));
});

test('recommendations preserve candidate IDs and reasons', async () => {
  const current = { title: 'A', abstract: 'Alpha' };
  const candidates = [{ id: 'c0', title: 'B', abstract: 'Beta', year: 2024, venue: 'V' }];
  const { client, check } = taskMock('related_recommend', { recommendations: [
    { id: 'c0', reason: 'Shared method', direction: 'Biology', difference: 'New site' }
  ] }, { current, candidates });
  check(await client.relatedRecommend(key, 'en', current, candidates));
});

for (const [http, code, zh, en] of [
  [401, 'invalid_api_key', /订阅码/, /subscription code/],
  [402, 'subscription_expired', /到期/, /expired/],
  [402, 'quota_exhausted', /用完/, /used up/],
  [409, 'order_already_redeemed', /已兑换/, /redeemed/],
  [413, 'too_large', /过大/, /large/],
  [429, 'rate_limited', /频繁/, /wait/],
  [502, 'upstream_error', /繁忙/, /busy/],
  [503, 'vision_unavailable', /当前暂不支持图像解析，可先基于图注与正文解析/, /caption/],
  [503, 'unavailable', /暂不可用/, /unavailable/]
] as const) {
  test('localized error ' + code, async () => {
    for (const lang of ['zh-CN', 'en'] as const) {
      const { client } = mock({ error: { code, message: key } }, http, '', lang);
      await assert.rejects(client.getStatus(key), (error: Error) => {
        assert.match(error.message, lang === 'en' ? en : zh);
        assert.ok(!error.message.includes(key));
        return true;
      });
    }
  });
}

test('rejects mismatched tasks and keeps transport errors private', async () => {
  await assert.rejects(mock({ task: 'other', result: {} }).client.paperQA(key, 'en', '?', []), /繁忙/);
  const client = new CloudService('', async () => { throw new Error(key); });
  await assert.rejects(client.getStatus(key), /暂不可用/);
  const insecure = mock(status, 200, 'http://example.com');
  await assert.rejects(insecure.client.getStatus(key));
  assert.equal(insecure.calls.length, 0);
});

test('retrieval scores distinct terms, preserves page-local block indices and respects both limits', () => {
  const pages = [
    ...[0, -1, 1.5, 100000].map(page => ({ page, text: 'Growth rate' })),
    { page: 99999, text: 'growth growth' }, { page: 99999, text: 'RATE of Growth' },
    ...Array.from({ length: 20 }, () => ({ page: 2, text: 'x'.repeat(2500) }))
  ];
  const chunks = retrieveChunks('growth rate', pages);
  assert.equal(chunks.length, 12);
  assert.deepEqual(chunks.slice(0, 3).map(c => c.id), ['p99999-b1', 'p99999-b0', 'p2-b0']);
  assert.ok(chunks.every(c => /^p[1-9][0-9]{0,4}-b[0-9]{1,5}$/.test(c.id)));
  assert.ok(chunks.reduce((n, c) => n + c.text.length, 0) <= 12000);
  assert.equal(retrieveChunks('如何降低误差', [{ page: 1, text: '背景' }, { page: 5, text: '测量误差降低' }])[0].id, 'p5-b0');
  assert.equal(retrieveChunks('enzyme', [{ page: 1, text: 'x'.repeat(1000) + 'enzyme' }])[0].text, 'enzyme');
  assert.deepEqual(retrieveChunks('question', [{ page: 1, text: '  ' }]), []);
});

test('cloud settings isolate secrets, renew in place and never contact the service while off', async t => {
  const storage = new Map<string, string>();
  await secretStore.init({
    get: async name => storage.get(name),
    store: async (name, value) => { storage.set(name, value); },
    delete: async name => { storage.delete(name); },
    onDidChange: () => ({ dispose() {} })
  });
  const config = new ConfigService();
  const messages: ExtToPanelMessage[] = [];
  const cloud = new CloudCoordinator(config, new DocumentSessionStore(), m => messages.push(m), () => undefined, () => 'en');
  const send = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/status')) return Response.json(status);
    const renewed = new Headers(init.headers).has('Authorization');
    return Response.json({ ...plan, renewed, ...(!renewed && { key }) });
  });
  await cloud.settings({ type: 'cloudGetState' });
  assert.equal(send.mock.callCount(), 0);
  await cloud.settings({ type: 'cloudRedeemOrder', orderNo: '123' });
  assert.equal(storage.get(SECRET_KEYS.CLOUD_KEY), key);
  assert.equal(config.cloudEnabled(), true);
  await cloud.settings({ type: 'cloudRedeemOrder', orderNo: '456', renew: true });
  assert.equal(send.mock.callCount(), 4);
  assert.equal(storage.get(SECRET_KEYS.CLOUD_KEY), key);
  await cloud.settings({ type: 'cloudSetEnabled', enabled: false });
  await cloud.settings({ type: 'cloudGetState' });
  assert.equal(send.mock.callCount(), 4);
  await cloud.settings({ type: 'cloudClearKey' });
  assert.equal(storage.size, 0);
  await cloud.settings({ type: 'cloudSaveKey', key });
  assert.equal(config.hasCloudKey(), true);
  assert.equal(config.cloudEnabled(), true);
  assert.equal(send.mock.callCount(), 5);
  assert.ok(!JSON.stringify(messages).includes(key));
  assert.ok(!JSON.stringify(globalThis.__chunzenTestConfig).includes(key));
  await cloud.settings({ type: 'cloudClearKey' });
  assert.equal(config.cloudEnabled(), false);
});

test('only cited local chunks become previews and switching documents cancels a pending upload', async t => {
  const config = new ConfigService();
  await config.setCloudEnabled(true);
  await secretStore.set(SECRET_KEYS.CLOUD_KEY, key);
  const sessions = new DocumentSessionStore();
  const pdfUri = 'file:///paper.pdf';
  sessions.getOrCreate(pdfUri);
  sessions.setActivePdf(pdfUri);
  const messages: ExtToPanelMessage[] = [];
  let switchPaper = false;
  const cloud = new CloudCoordinator(config, sessions, m => messages.push(m), async (uri, id) => {
    if (switchPaper) sessions.setActivePdf('file:///other.pdf');
    cloud.pagesReceived(uri, id, [{ page: 9, text: 'Local evidence' }]);
    return true;
  }, () => 'en');
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({
    task: 'paper_qa', result: { answer: 'Yes', evidence_ids: ['p9-b0', 'p8-b1'], insufficient_evidence: false }
  }));
  const msg = { type: 'cloudPaperQA' as const, pdfUri, requestId: 'one', question: 'Evidence?' };
  await cloud.task(msg);
  assert.deepEqual(messages.pop(), { type: 'cloudPaperQAResult', pdfUri, requestId: 'one', cached: false,
    result: { answer: 'Yes', evidence: [{ id: 'p9-b0', page: 9, snippet: 'Local evidence' }], insufficient_evidence: false } });
  switchPaper = true;
  await cloud.task({ ...msg, forceRefresh: true });
  assert.equal(send.mock.callCount(), 1);
  const failure = messages.pop();
  assert.ok(failure?.type === 'cloudPaperQAResult' && failure.error);
  await cloud.settings({ type: 'cloudClearKey' });
});

test('recommendations use only local candidate links and preserve the cloud ranking', async t => {
  const config = new ConfigService();
  await config.setCloudEnabled(true);
  await secretStore.set(SECRET_KEYS.CLOUD_KEY, key);
  const pdfUri = 'file:///paper.pdf';
  const sessions = new DocumentSessionStore();
  const session = sessions.getOrCreate(pdfUri);
  sessions.setActivePdf(pdfUri);
  session.citationQuery = { title: 'Current' };
  const messages: ExtToPanelMessage[] = [];
  const cloud = new CloudCoordinator(config, sessions, m => messages.push(m), async (uri, id) => {
    cloud.pagesReceived(uri, id, [{ page: 1, text: 'Abstract text.' }]);
    return true;
  }, () => 'en');
  t.mock.method(TopicTrackerService.prototype, 'search', async () => ({
    papers: Array.from({ length: 11 }, (_, i) => ({
      id: 'https://openalex.org/W' + i, title: i ? 'Study ' + i : 'Current', url: 'https://example.org/' + i,
      year: 2024, venue: 'Journal', abstract: 'abc'.repeat(1000)
    }))
  }));
  let body;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Response.json({ task: 'related_recommend', result: {
      recommendations: ['c2', 'unknown', 'c0'].map(id => ({ id, reason: 'why', direction: 'topic', difference: 'diff' }))
    } });
  });
  await cloud.task({ type: 'cloudRelatedRecommend', pdfUri, requestId: 'related' });
  assert.equal(body.candidates.length, 8);
  assert.deepEqual(body.current, { title: 'Current', abstract: 'Abstract text.' });
  assert.ok(!JSON.stringify(body).includes('https://'));
  const msg = messages.pop();
  assert.ok(msg?.type === 'cloudRelatedRecommendResult');
  assert.deepEqual(msg.result?.map(p => p.url), ['https://example.org/3', 'https://example.org/1']);
  await cloud.settings({ type: 'cloudClearKey' });
});
