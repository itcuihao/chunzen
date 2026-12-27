import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAiHandoffPrompt } from '../src/services/aiHandoffService.ts';

test('structured research context includes only allowed fields', () => {
  const data = { title: 'My Paper', doi: '10.1000/test', pdfPath: '/papers/a b.pdf', apiKey: 'secret-value',
    pageNumber: 3, skimSummary: 'Short summary', selectedText: 'Passage',
    highlights: [{ pageNumber: 4, text: 'Result', note: 'Review', pdfUri: 'file:///private.pdf' }] };
  const prompt = buildAiHandoffPrompt(data);
  for (const field of ['## Paper', data.title, data.doi, data.pdfPath, 'Page: 3', 'Short summary', 'Passage', 'Page 4: Result', 'Note: Review']) {
    assert.ok(prompt.includes(field));
  }
  assert.doesNotMatch(prompt, /secret-value|apiKey|private.pdf/);
});

test('exclude unsafe paths and redact common inline credentials', () => {
  for (const pdfPath of ['../secret.pdf', '/tmp/../secret.pdf', 'https://host/secret.pdf', '/a\nsecret.pdf']) {
    assert.doesNotMatch(buildAiHandoffPrompt({ pdfPath, highlights: [], selectedText: 'Bearer token123 sk-123456789 api_key=xyz' }),
      /secret.pdf|token123|123456789|xyz/);
  }
});
