import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HighlightService } from '../src/services/highlightService.ts';
import { buildSidecarPath, mergeHighlights, parseSidecar, serializeSidecar } from '../src/services/sidecarService.ts';
import { pingZoteroLocal, saveItemToZotero } from '../src/services/zoteroBridgeService.ts';

const h = { id: 'a', pageNumber: 1, paragraphId: 'p', color: 'green', createdAt: 2,
  text: 'Quote', note: 'Keep', pdfUri: 'file:///papers/a.pdf' } as const;
const data = { version: 1 as const, pdfName: 'a.pdf', pdfFingerprint: 'abc', updatedAt: 11, highlights: [h] };

test('sidecar stays under PDF directory', () => {
  assert.equal(buildSidecarPath('/papers/a.pdf', 'abc'), '/papers/.chunzen/abc.json');
  assert.match(buildSidecarPath('/papers/a.pdf'), /^\/papers\/\.chunzen\/[a-f0-9]+\.json$/);
  assert.throws(() => buildSidecarPath('/papers/../a.pdf'));
  assert.throws(() => buildSidecarPath('/papers/a.pdf', '../escape'));
});

test('strict sidecar schema and round trip', () => {
  assert.deepEqual(parseSidecar(serializeSidecar(data)), data);
  for (const bad of [{ version: 2 }, { key: 'secret' }, { updatedAt: -1 }, { triage: {} }, { pdfName: '../a.pdf' },
    ...[{ pdfFingerprint: 'other' }, { pageNumber: 0 }, { note: 1 }, { color: 'red' }, { id: '' }].map(change => ({ highlights: [{ ...h, ...change }] }))]) {
    assert.throws(() => parseSidecar(JSON.stringify({ ...data, ...bad })));
  }
});

test('merge newer record without losing notes or duplicating ids', () => {
  const newer = { ...h, text: 'Update', createdAt: 3, note: ' ' };
  assert.deepEqual(mergeHighlights([h], [newer, newer]), [{ ...newer, note: 'Keep' }]);
  assert.deepEqual(mergeHighlights([newer], [h]), [{ ...newer, note: 'Keep' }]);
});

test('merge independent edits in either direction and preserve an explicit note clear', () => {
  const service = new HighlightService({ globalState: { get: () => [h], update: async () => {} } });
  service.updateNote(h.id, 'New', h.pdfUri);
  const edited = service.getAll()[0];
  assert.deepEqual(mergeHighlights([h], [edited]), [edited]);
  const colored = { ...h, color: 'blue', colorUpdatedAt: 100 };
  const merged = mergeHighlights([edited], [colored]);
  assert.deepEqual(merged, mergeHighlights([colored], [edited]));
  assert.equal(merged[0].note, 'New');
  assert.equal(merged[0].color, 'blue');
  service.updateNote(h.id, '', h.pdfUri);
  const cleared = parseSidecar(serializeSidecar({ ...data, highlights: service.getAll() })).highlights;
  assert.equal(mergeHighlights(merged, cleared)[0].note, '');
  assert.equal(mergeHighlights(cleared, merged)[0].note, '');
});

test('Zotero uses fixed local connector endpoints and sends metadata only', async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const options = { baseUrl: 'https://evil', fetch: async (url: string, init?: RequestInit) => {
    calls.push([url, init]);
    return new Response('ok', { status: 201 });
  } };
  assert.equal((await pingZoteroLocal(options)).ok, true);
  const result = await saveItemToZotero({ ...options, title: ' Test ', authors: ['A B'], journal: 'J',
    year: 2025, doi: '10.1111/test', abstract: 'Summary', url: 'https://example.org/p?token=secret' });
  assert.deepEqual(result, { ok: true, status: 201 });
  assert.deepEqual(calls.map(([url, init]) => [url, init?.method, init?.redirect]), [
    ['http://127.0.0.1:23119/connector/ping', 'GET', 'error'],
    ['http://127.0.0.1:23119/connector/saveItems', 'POST', 'error']
  ]);
  const body = String(calls[1][1]?.body);
  assert.doesNotMatch(body, /secret|evil/);
  const item = JSON.parse(body).items[0];
  assert.equal(item.title, 'Test');
  assert.equal(item.DOI, '10.1111/test');
  assert.equal(item.creators[0].lastName, 'A B');
  assert.equal(item.date, '2025');
  assert.deepEqual(item.attachments, []);
});

test('Zotero timeouts and HTTP errors never echo body', { timeout: 1000 }, async () => {
  assert.equal((await pingZoteroLocal({ timeoutMs: 10, fetch: async () => new Response(new ReadableStream()) })).ok, false);
  const failure = await saveItemToZotero({ title: 'Title', fetch: async () => new Response('secret', { status: 403 }) });
  assert.equal(failure.status, 403);
  assert.equal(failure.ok, false);
  assert.doesNotMatch(JSON.stringify(failure), /secret/);
});

test('sidecar import scopes duplicate IDs, rebinds moved PDFs and reports failed writes', async t => {
  const other = { ...h, pdfFingerprint: 'other' };
  let stored = [other, { ...h, pdfFingerprint: 'abc' }];
  let fail = false;
  const service = new HighlightService({ globalState: {
    get: () => stored,
    update: async (_key, value) => {
      if (fail) throw new Error('storage unavailable');
      stored = value;
    }
  } });
  const uri = 'file:///moved/a.pdf';
  await service.importForPdf(uri, 'abc', [{ ...h, createdAt: 10, note: '', text: 'Updated' }]);
  assert.deepEqual(stored, [other, { ...h, pdfFingerprint: 'abc', pdfUri: uri, createdAt: 10, text: 'Updated' }]);
  fail = true;
  t.mock.method(console, 'warn', () => {});
  await assert.rejects(service.importForPdf(uri, 'abc', [{ ...h, id: 'new' }]));
  assert.deepEqual(service.getAll(), stored);
});
