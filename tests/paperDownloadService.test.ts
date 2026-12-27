import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  buildDownloadCandidates, downloadPaper, formatPaperFilename, getDefaultDownloadSources,
  isPdfMagicHeader, testSource
} from '../src/services/paperDownloadService';
import type { DownloadSourceConfig, TopicPaper } from '../src/types/models';

const paper: TopicPaper = {
  id: 'a', title: 'A & B', authors: ['Ada'], year: 2025, doi: '10.1234/ABC',
  arxivId: '2301.12345', pmcId: 'PMC123', openAccessPdfUrl: 'https://oa.example/pdf',
  sources: ['openalex'], retractionStatus: 'unknown'
};
const source: DownloadSourceConfig = {
  id: 'custom', kind: 'custom-template', enabled: true, name: 'Custom',
  urlTemplate: 'https://library.example/{doi}?title={title}&id={arxivId}'
};
const pdf = Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(2048)]);
async function setup(t: TestContext) {
  const downloadDir = await mkdtemp(join(tmpdir(), 'chunzen-download-'));
  t.after(() => rm(downloadDir, { recursive: true, force: true }));
  return { paper, downloadDir, filenameTemplate: 'paper.pdf' };
}

test('filename strips traversal, unsafe characters, reserved names and caps UTF-8 bytes', () => {
  const name = formatPaperFilename('../{year}_{firstAuthor}_{arxivId}_{doi}_{shortTitle}.pdf',
    { ...paper, title: 'a/..\\b\u0000' });
  assert.doesNotMatch(name, /\.\.|[/\\]/);
  assert.ok(!name.includes('\u0000'));
  assert.match(name, /2025_Ada_2301\.12345_10\.1234_abc_.*\.pdf$/);
  assert.equal(formatPaperFilename('CON.pdf', paper), '_CON.pdf');
  assert.ok(Buffer.byteLength(formatPaperFilename('论'.repeat(300), paper)) < 240);
  assert.equal(isPdfMagicHeader(pdf), true);
  assert.equal(isPdfMagicHeader(pdf.subarray(1)), false);
});

test('manifest defaults match resolver priority and templates encode fields on fixed hosts', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const defaults = getDefaultDownloadSources();
  assert.deepEqual(manifest.contributes.configuration.properties['chunzen.library.downloadSources'].default, defaults);
  const candidates = buildDownloadCandidates(paper, [
    ...defaults, { ...source, enabled: false }, { ...source, urlTemplate: 'https://{title}/' },
    { ...source, kind: 'ezproxy', urlTemplate: 'https://proxy.example/?url={url}&doi={doi}' }, source
  ]);
  assert.deepEqual(candidates.map(c => new URL(c.url).host), [
    'arxiv.org', 'oa.example', 'europepmc.org', 'proxy.example', 'library.example'
  ]);
  assert.match(candidates[2].url, /PMC123/);
  assert.equal(new URL(candidates[3].url).searchParams.get('url'), 'https://doi.org/10.1234/abc');
  assert.equal(new URL(candidates[4].url).searchParams.get('title'), 'A & B');
  assert.equal(buildDownloadCandidates({ title: 'Only title' }, [source]).length, 0);
});

test('custom headers stay sensitive for both probes and streaming downloads', async t => {
  const options = await setup(t);
  const headers = { 'X-Secret': 'value' };
  let sensitive = false;
  const probe = await testSource(source, headers, async (_, init) => {
    sensitive = init.method === 'HEAD' && init.sensitive && init.headers === headers;
    return { ok: true, status: 200 };
  });
  assert.ok(probe.ok && sensitive);
  const progress: number[] = [];
  const result = await downloadPaper({
    ...options, sources: [source], secretHeaders: { custom: headers },
    onProgress: bytes => progress.push(bytes),
    fetch: async (_, init) => {
      assert.equal(init.sensitive, true);
      assert.deepEqual(init.headers, headers);
      return { ok: true, headers: new Headers(), body: Readable.from([pdf.subarray(0, 2), pdf.subarray(2)]) };
    }
  });
  assert.ok(result.ok);
  assert.deepEqual(await readFile(result.localPath), pdf);
  assert.deepEqual(progress, [2, pdf.length]);
});

test('skip unavailable and short downloads, preserve existing and concurrent files', async t => {
  const options = await setup(t);
  await writeFile(join(options.downloadDir, 'paper.pdf'), 'original');
  const fetch = async (url: string) => {
    if (url.includes('arxiv.org')) return new Response(null, { status: 503 });
    if (url.includes('oa.example')) return new Response(pdf.subarray(0, 1024));
    return new Response(pdf);
  };
  const results = await Promise.all([1, 2].map(() => downloadPaper({ ...options, fetch })));
  assert.ok(results.every(result => result.ok));
  assert.deepEqual((await readdir(options.downloadDir)).sort(), ['paper.pdf', 'paper_2.pdf', 'paper_3.pdf']);
  assert.equal(await readFile(join(options.downloadDir, 'paper.pdf'), 'utf8'), 'original');
});

test('auth responses and disguised HTML stop immediately without leaving partial files', async t => {
  const options = await setup(t);
  for (const response of [new Response(null, { status: 401 }), new Response(null, { status: 403 }),
    new Response(pdf, { headers: { 'content-type': 'text/html' } }), new Response('<html>Login')]) {
    let calls = 0;
    const result = await downloadPaper({ ...options, fetch: async () => { calls++; return response; } });
    assert.deepEqual(result, { ok: false, reason: 'needs-auth', sourceName: 'arXiv', authUrl: 'https://arxiv.org/pdf/2301.12345.pdf' });
    assert.equal(calls, 1);
  }
  assert.deepEqual(await readdir(options.downloadDir), []);
});

test('aborting during transfer and interrupted streams clean their own partial file', async t => {
  const options = await setup(t);
  const controller = new AbortController();
  const result = await downloadPaper({ ...options, signal: controller.signal,
    onProgress: () => controller.abort(), fetch: async () => new Response(pdf) });
  assert.deepEqual(result, { ok: false, reason: 'aborted' });
  const failed = await downloadPaper({ ...options, fetch: async () => ({
    ok: true, headers: new Headers(),
    body: (async function* () { yield pdf; throw new Error('interrupted'); })()
  }) });
  assert.equal(failed.ok, false);
  assert.deepEqual(await readdir(options.downloadDir), []);
});

test('download source secrets notify listeners even when added after initialization', async () => {
  const { SecretStore, downloadSourceHeaderSecretKey } = await import('../src/services/secretStore');
  const store = new SecretStore();
  const key = downloadSourceHeaderSecretKey('institution');
  assert.equal(key, 'chunzen.secret.downloadSource.institution.headers');
  let emit: (e: { key: string }) => Promise<void>;
  await store.init({
    get: async name => name === key ? '{"X-Test":"example"}' : undefined,
    store: async () => {},
    delete: async () => {},
    onDidChange: listener => {
      emit = async e => { await listener(e); };
      return { dispose() {} };
    }
  });
  const changes: string[] = [];
  store.onDidChange(name => changes.push(name));
  await emit!({ key: 'other' });
  await emit!({ key });
  assert.deepEqual(changes, [key]);
  assert.equal(store.getCached(key), '{"X-Test":"example"}');
});
