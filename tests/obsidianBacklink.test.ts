import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPaperBacklinkUrl, parsePaperBacklinkQuery } from '../src/services/obsidianBacklinkService.ts';
import { compilePaperMarkdown, compileHighlightsOnlyMarkdown } from '../src/services/markdownExportService.ts';

const pdfUri = 'file:///papers/%E6%96%87%20%26%2B%23.pdf';
test('backlinks round trip encoded and VS Code decoded queries', () => {
  const input = { pdfUri, pageNumber: 12, paragraphId: 'p &+中文)' };
  const url = buildPaperBacklinkUrl(input);
  assert.ok(url.startsWith('vscode://HaoC.chunzen/open?uri=file%3A'));
  const query = url.split('?')[1];
  assert.deepEqual(parsePaperBacklinkQuery(query), input);
  assert.deepEqual(parsePaperBacklinkQuery(decodeURIComponent(query)), input);
  for (const uri of ['untitled:paper.pdf', 'https://example.org/p.pdf']) {
    assert.equal(parsePaperBacklinkQuery(buildPaperBacklinkUrl({ ...input, pdfUri: uri }).split('?')[1]), null);
  }
});

test('reject unsafe URI, traversal, ambiguous and invalid page', () => {
  for (const uri of ['', 'javascript:foo', 'http://x', 'file://evil/a.pdf', 'file:////evil/a.pdf',
    'file:///../a.pdf', 'file:///%2e%2e/a.pdf', 'file:///%252e%252e/a.pdf', 'file:///x%5c..%5ca.pdf',
    'file:///a%00.pdf', 'file:///a.txt', 'file:///a.pdf?token=x']) {
    assert.throws(() => buildPaperBacklinkUrl({ pdfUri: uri, pageNumber: 1 }));
    assert.equal(parsePaperBacklinkQuery(new URLSearchParams({ uri, page: '1' }).toString()), null);
  }
  for (const page of ['0', '1.2', '-1', '1e2', '9007199254740992', '1&page=2']) {
    assert.equal(parsePaperBacklinkQuery('uri=file%3A%2F%2F%2Fa.pdf&page=' + page), null);
  }
});

test('both Markdown exports link page and annotation only when enabled locally', () => {
  const extras = { pdfUri, includeBacklinks: true, includeHighlights: true,
    highlights: [{ pageNumber: 2, paragraphId: 'two', text: 'text', color: 'yellow', note: 'note' }] } as const;
  for (const result of [compileHighlightsOnlyMarkdown(extras), compilePaperMarkdown({ ...extras,
    paragraphs: [{ page: 2, original: 'test' }], includeOriginal: true, untranslatedPolicy: 'english' })]) {
    assert.match(result.markdown, /^## 第 2 页 \[↩ 第 2 页\]/);
    assert.equal(result.markdown.match(/vscode:/g)?.length, 2);
    assert.match(result.markdown, /note .*&para=two\)/);
  }
  for (const change of [{ includeBacklinks: false }, { pdfUri: 'https://x/a.pdf' }]) {
    assert.doesNotMatch(compileHighlightsOnlyMarkdown({ ...extras, ...change }).markdown, /vscode:/);
  }
});

test('backlinks honor custom editor uriScheme and reject invalid schemes', () => {
  const url = buildPaperBacklinkUrl({ pdfUri, pageNumber: 3, scheme: 'Cursor' });
  assert.ok(url.startsWith('cursor://HaoC.chunzen/open?uri=file%3A'));
  const md = compileHighlightsOnlyMarkdown({
    pdfUri,
    includeBacklinks: true,
    backlinkScheme: 'vscodium',
    highlights: [{ pageNumber: 3, paragraphId: 'p3', text: 'note text', color: 'yellow' }]
  }).markdown;
  assert.equal(md.match(/vscodium:\/\/HaoC\.chunzen\/open\?/g)?.length, 2);
  assert.throws(() => buildPaperBacklinkUrl({ pdfUri, pageNumber: 3, scheme: 'bad scheme!' }));
});
