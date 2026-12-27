import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLocalOllama } from '../src/services/ollamaService.ts';

test('restrict origins before fetch and hide secrets', async () => {
  let called = false;
  for (const baseUrl of ['http://localhost.evil', 'http://127.1', 'http://localhost@evil', 'http://secret@localhost',
    'file:///a', 'http://localhost/?token=secret', 'http://192.168.1.2']) {
    const result = await detectLocalOllama({ baseUrl, fetch: async () => { called = true; throw new Error(); } });
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  }
  assert.equal(called, false);
});

test('loopback tags request filters model names and blocks redirects', async () => {
  for (const baseUrl of [undefined, 'http://localhost:11434/', 'http://[::1]:11434']) {
    const root = baseUrl?.replace(/\/$/, '') ?? 'http://127.0.0.1:11434';
    const result = await detectLocalOllama({ baseUrl, fetch: async (url, init) => {
      assert.equal(url, root + '/api/tags');
      assert.equal(init?.method, 'GET');
      assert.equal(init?.redirect, 'error');
      return Response.json({ models: [{ name: 'qwen2.5:7b' }, null, {}, { name: 'qwen2.5:7b' }, { name: 'llama3.2' }] });
    } });
    assert.deepEqual(result, { ok: true, models: ['qwen2.5:7b', 'llama3.2'], baseUrl: root, openaiBaseUrl: root + '/v1' });
  }
});

test('timeout includes hanging body and errors are sanitized', { timeout: 1000 }, async () => {
  const result = await detectLocalOllama({ timeoutMs: 10, fetch: async () => new Response(new ReadableStream()) });
  assert.equal(result.ok, false);
  const failed = await detectLocalOllama({ fetch: async () => { throw new Error('secret'); } });
  assert.doesNotMatch(JSON.stringify(failed), /secret/);
});
