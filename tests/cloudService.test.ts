import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CloudService, DEFAULT_CLOUD_BASE_URL, retrieveChunks } from '../src/services/cloudService.ts';

import { buildCloudCacheKey, CloudInsightsCache } from '../src/sidePanel/cloudCache.ts';
import { CloudCoordinator } from '../src/sidePanel/cloudCoordinator.ts';
import { ConfigService } from '../src/services/configService.ts';
import { DocumentSessionStore } from '../src/services/documentSessionStore.ts';
import { SECRET_KEYS, secretStore } from '../src/services/secretStore.ts';
import type { ExtToPanelMessage } from '../src/types/messages.ts';
import { TopicTrackerService } from '../src/services/topicTrackerService.ts';

import { TranslationService } from '../src/services/translationService.ts';

const key = 'cz_live_' + 'a'.repeat(32);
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

test('paid requests carry distinct opaque IDs and disallow redirects', async () => {
  const ids = new Set<string>();
  const client = new CloudService('', async (_, init) => {
    assert.equal(init?.redirect, 'error');
    const id = new Headers(init?.headers).get('Idempotency-Key')!;
    assert.match(id, /^[a-f0-9]{32}$/);
    ids.add(id);
    return Response.json({ task: 'translate', text: 'ok' });
  });
  for (let i = 0; i < 2; i++) await client.translateText(key, 'en', 'hello');
  assert.equal(ids.size, 2);
});

test('QA keys include the whole case-sensitive question without storing it in clear text', () => {
  const prefix = 'A'.repeat(301);
  const hash = (s: string) => buildCloudCacheKey('paper', 'paper_qa', 'en', prefix + s);
  assert.notEqual(hash('X'), hash('x'));
  assert.ok(!hash('x').includes(prefix));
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
  [409, 'already_settled', /已处理/, /already processed/],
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

test('validate before replacement, retain previous code on failure and stay offline when disabled', async t => {
  const storage = new Map<string, string>();
  let broken = false;
  await secretStore.init({
    get: async name => storage.get(name),
    store: async (name, value) => {
      if (broken) throw new Error('storage unavailable');
      storage.set(name, value);
    },
    delete: async name => { storage.delete(name); },
    onDidChange: () => ({ dispose() {} })
  });
  const config = new ConfigService();
  const messages: ExtToPanelMessage[] = [];
  const cloud = new CloudCoordinator(config, new DocumentSessionStore(), m => messages.push(m), () => undefined, () => 'en');
  const next = 'cz_live_' + 'b'.repeat(32);
  const save = (candidate: string) => cloud.settings({ type: 'cloudSaveKey', key: candidate });
  let response = () => Response.json(status);
  const send = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(url.endsWith('/status'));
    assert.equal(init.method, 'GET');
    return response();
  });
  await cloud.settings({ type: 'cloudGetState' });
  await save('12345');
  assert.equal(send.mock.callCount(), 0);
  await save(key);
  assert.equal(storage.get(SECRET_KEYS.CLOUD_KEY), key);
  assert.equal(config.cloudEnabled(), true);
  for (response of [
    () => Response.json({}, { status: 401 }),
    () => Response.json({ ...status, active: false, expired: true }),
    () => Response.json({ ...status, active: false, exhausted: true }),
    () => Response.json({ ...status, active: true, remaining_percent: 0 }),
    () => { broken = true; return Response.json(status); }
  ]) {
    await save(next);
    assert.equal(storage.get(SECRET_KEYS.CLOUD_KEY), key);
    assert.equal(secretStore.getCached(SECRET_KEYS.CLOUD_KEY), key);
    const state = messages.at(-1);
    assert.ok(state?.type === 'cloudState' && state.error && state.status?.active && !state.saved);
  }
  broken = false;
  response = () => Response.json({ ...status, activated_at: null });
  await save(next);
  assert.equal(storage.get(SECRET_KEYS.CLOUD_KEY), next);
  assert.equal(secretStore.getCached(SECRET_KEYS.CLOUD_KEY), next);
  const state = messages.at(-1);
  assert.ok(state?.type === 'cloudState' && state.saved && !state.status?.activated_at);
  const count = send.mock.callCount();
  await cloud.settings({ type: 'cloudSetEnabled', enabled: false });
  await cloud.settings({ type: 'cloudGetState' });
  assert.equal(send.mock.callCount(), count);
  await cloud.settings({ type: 'cloudClearKey' });
  assert.equal(storage.size, 0);
  for (const code of [key, next]) {
    assert.ok(!JSON.stringify(messages).includes(code));
    assert.ok(!JSON.stringify(globalThis.__chunzenTestConfig).includes(code));
  }
  assert.equal(config.cloudEnabled(), false);
});

test('cloud-only tasks work and failures never fall through to a personal provider', async t => {
  const config = new ConfigService();
  await config.setCloudEnabled(true);
  await secretStore.set(SECRET_KEYS.CLOUD_KEY, key);
  t.after(async () => { await config.setCloudEnabled(false); await secretStore.delete(SECRET_KEYS.CLOUD_KEY); });
  const service = new TranslationService({ globalStorageUri: { fsPath: '/tmp/cloud' } }, { getMatchingTerms: () => [] });
  assert.ok(service.getConfiguredEngines().includes('春蝉云端翻译'));
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { task } = JSON.parse(init.body);
    calls.push(task);
    if (task === 'translate') return Response.json({ error: { code: 'subscription_expired' } }, { status: 402 });
    return Response.json({ task, text: 'ok' });
  });
  for (const task of ['skim', 'explain'] as const) assert.equal(await service.cloudText(task, 'text', 'en'), 'ok');
  await assert.rejects(service.translate('text'), /到期|expired/);
  assert.deepEqual(calls, ['skim', 'explain', 'translate']);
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

test('recommendations send the 12 most cited papers and keep five cloud-ranked results with local metadata', async t => {
  const config = new ConfigService();
  await config.setCloudEnabled(true);
  await secretStore.set(SECRET_KEYS.CLOUD_KEY, key);
  const pdfUri = 'file:///paper.pdf';
  const sessions = new DocumentSessionStore();
  const session = sessions.getOrCreate(pdfUri);
  sessions.setActivePdf(pdfUri);
  session.citationQuery = { title: 'Current', doi: '10.1234/current' };
  const messages: ExtToPanelMessage[] = [];
  const cloud = new CloudCoordinator(config, sessions, m => messages.push(m), async (uri, id) => {
    cloud.pagesReceived(uri, id, [{ page: 1, text: 'Abstract text.' }]);
    return true;
  }, () => 'en');
  const papers = Array.from({ length: 16 }, (_, i) => ({
    id: 'https://openalex.org/W' + i, title: i ? 'Study ' + i : 'Current', url: i === 2 ? '' : 'https://example.org/' + i,
    doi: i === 1 ? '10.1234/current' : '10.1234/' + i, citedByCount: i < 3 ? 999 : i + 0.5,
    year: 2024, venue: 'Journal', abstract: 'abc'.repeat(1000)
  }));
  let retry = false;
  const search = t.mock.method(TopicTrackerService.prototype, 'search', async (_query: string, sort: string) => ({
    papers: !retry ? papers : sort === 'cited' ? papers.slice(0, 3) : [{ ...papers[3], citedByCount: 0 }]
  }));
  let body;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Response.json({ task: 'related_recommend', result: {
      recommendations: ['c2', 'unknown', 'c0', 'c1', 'c3', 'c4', 'c5'].map(id => ({ id, reason: 'why', direction: 'topic', difference: 'diff' }))
    } });
  });
  await cloud.task({ type: 'cloudRelatedRecommend', pdfUri, requestId: 'related' });
  assert.deepEqual(search.mock.calls.map(call => call.arguments), [['Current', 'cited', { sources: ['openalex'] }]]);
  assert.deepEqual(body.candidates.map(p => p.citations), [15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
  assert.ok(body.candidates.reduce((n, p) => n + [...(p.title + p.abstract + p.venue)].length, 0) <= 16000);
  assert.deepEqual(body.current, { title: 'Current', abstract: 'Abstract text.' });
  assert.ok(!JSON.stringify(body).includes('https://'));
  const msg = messages.pop();
  assert.ok(msg?.type === 'cloudRelatedRecommendResult');
  assert.deepEqual(msg.result?.map(p => [p.url, p.doi, p.citations]),
    [13, 15, 14, 12, 11].map(i => ['https://example.org/' + i, '10.1234/' + i, i]));

  retry = true;
  await cloud.task({ type: 'cloudRelatedRecommend', pdfUri, requestId: 'retry', forceRefresh: true });
  assert.deepEqual(search.mock.calls.map(call => call.arguments[1]), ['cited', 'cited', 'relevance']);
  assert.equal(body.candidates[0].citations, 0);
  const fallback = messages.pop();
  assert.ok(fallback?.type === 'cloudRelatedRecommendResult');
  assert.equal(fallback.result?.[0].citations, 0);
  await cloud.settings({ type: 'cloudClearKey' });
});

test('paper follow-ups prioritize local context, cite its page and cache by passage', async t => {
  const config = new ConfigService();
  await config.setCloudEnabled(true);
  await secretStore.set(SECRET_KEYS.CLOUD_KEY, key);
  const sessions = new DocumentSessionStore();
  const pdfUri = 'file:///context.pdf';
  sessions.getOrCreate(pdfUri);
  sessions.setActivePdf(pdfUri);
  const messages: ExtToPanelMessage[] = [];
  const cloud = new CloudCoordinator(config, sessions, m => messages.push(m), async (uri, id) => {
    cloud.pagesReceived(uri, id, [
      { page: 3, text: 'Nearby' },
      ...Array.from({ length: 14 }, (_, i) => ({ page: 4, text: 'Other ' + i })),
      { page: 8, text: 'Evidence for enzymes' }
    ]);
    return true;
  }, () => 'en');
  t.after(() => cloud.settings({ type: 'cloudClearKey' }));
  const requests: { chunks: { id: string; text: string }[] }[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return Response.json({
      task: 'paper_qa', result: { answer: 'Yes', evidence_ids: [requests.at(-1)!.chunks[2].id], insufficient_evidence: false }
    });
  });
  const prefix = 'common '.repeat(60);
  const ask = (selectedText: string, pageNumber = 7) => cloud.task({
    type: 'cloudPaperQA', pdfUri, requestId: String(messages.length), question: 'Why?',
    localContext: { selectedText, pageNumber, surroundingParagraphs: [
      ' Nearby ', ' ', 'Nearby', 'Selected paragraph', 'After', 'More', 'Beyond'
    ] }
  });
  await ask(prefix + 'enzymes');
  const chunks = requests[0].chunks;
  assert.equal(chunks.length, 12);
  assert.equal(new Set(chunks.map(c => c.text)).size, 12);
  assert.deepEqual(chunks.slice(0, 6).map(c => c.text), [
    'Selected passage: ' + prefix + 'enzymes',
    'Nearby', 'Selected paragraph', 'After', 'More', 'Evidence for enzymes'
  ]);
  const first = messages[0];
  assert.ok(first.type === 'cloudPaperQAResult');
  assert.deepEqual(first.result?.evidence, [{ id: chunks[2].id, page: 7, snippet: 'Selected paragraph' }]);
  await ask(prefix + 'enzymes');
  assert.equal(requests.length, 1);
  await ask(prefix + 'proteins');
  assert.equal(requests.length, 2);
  await ask(prefix + 'enzymes', 8);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].chunks[5], { id: 'p8-b0', text: 'Evidence for enzymes' });
  for (const { chunks } of requests) {
    for (const { id } of chunks) assert.match(id, /^p[1-9][0-9]{0,4}-b[0-9]{1,5}$/);
    assert.equal(new Set(chunks.map(c => c.id)).size, chunks.length);
    assert.ok(chunks.reduce((sum, c) => sum + c.text.length, 0) <= 12000);
  }
});

test('figure analysis trims and bounds captions and references before sending', async t => {
  const config = new ConfigService();
  await config.setCloudEnabled(true);
  await secretStore.set(SECRET_KEYS.CLOUD_KEY, key);
  const sessions = new DocumentSessionStore();
  const pdfUri = 'file:///figure.pdf';
  sessions.getOrCreate(pdfUri);
  sessions.setActivePdf(pdfUri);
  const cloud = new CloudCoordinator(config, sessions, () => {}, async () => false, () => 'en');
  t.after(() => cloud.settings({ type: 'cloudClearKey' }));
  const requests: { caption: string; refs: string[] }[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ task: 'figure_analyze', result: {
      kind: 'figure', summary: 'growth', x_axis: null, y_axis: null, findings: [], conclusion: 'steady', limitations: []
    } });
  });
  const analyze = (refs: string[]) => cloud.task({
    type: 'cloudFigureAnalyze', pdfUri, requestId: String(requests.length), forceRefresh: true,
    caption: '  ' + 'C'.repeat(2100), refs
  });
  const long = 'R'.repeat(1100);
  await analyze([' ', ' short ', ...Array<string>(6).fill(long), 'later']);
  await analyze(Array.from({ length: 10 }, (_, i) => ` ref ${i} `));
  assert.deepEqual(requests[0].refs, ['short', ...Array<string>(5).fill('R'.repeat(1000))]);
  assert.deepEqual(requests[1].refs, Array.from({ length: 8 }, (_, i) => `ref ${i}`));
  for (const { caption, refs } of requests) {
    assert.equal(caption, 'C'.repeat(1998));
    assert.ok(refs.length <= 8 && refs.every(ref => ref.length <= 1000));
    assert.ok(refs.reduce((sum, ref) => sum + ref.length, 0) <= 6000);
  }
});

test('cache-only figure analysis restores hits and silently misses offline without a key', async t => {
  const config = new ConfigService();
  await config.setCloudEnabled(false);
  await secretStore.delete(SECRET_KEYS.CLOUD_KEY);
  const sessions = new DocumentSessionStore();
  const pdfUri = 'file:///offline-figure.pdf';
  sessions.getOrCreate(pdfUri).fingerprint = 'paper';
  sessions.setActivePdf(pdfUri);
  const data = new Map<string, unknown>();
  const storage = {
    get: <T>(name: string) => data.get(name) as T | undefined,
    update: (name: string, value: unknown) => { data.set(name, value); }
  };
  const result = {
    kind: 'figure', summary: 'growth', x_axis: null, y_axis: null, findings: [], conclusion: 'steady', limitations: []
  };
  new CloudInsightsCache(storage).set(buildCloudCacheKey('paper', 'figure_analyze', 'en', '3|Growth'), result);
  const messages: ExtToPanelMessage[] = [];
  const cloud = new CloudCoordinator(config, sessions, msg => messages.push(msg), async () => false, () => 'en', storage);
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network call'); });
  const input = { type: 'cloudFigureAnalyze', pdfUri, caption: 'Growth', cacheOnly: true } as const;
  await cloud.task({ ...input, page: 3, requestId: 'hit' });
  await cloud.task({ ...input, page: 4, requestId: 'miss' });
  assert.deepEqual(messages, [
    { type: 'cloudFigureAnalyzeResult', pdfUri, requestId: 'hit', cached: true, result },
    { type: 'cloudFigureAnalyzeResult', pdfUri, requestId: 'miss', cached: false }
  ]);
  assert.equal(fetch.mock.callCount(), 0);
});
