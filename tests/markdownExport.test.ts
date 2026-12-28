import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExportFileName, compileHighlightsOnlyMarkdown, compilePaperMarkdown,
  toUntitledPath, type PaperExportInput
} from '../src/services/markdownExportService.ts';
import { resolveExportTranslation, type SessionPageText } from '../src/services/documentSessionStore.ts';
import { parseExportRange } from '../src/services/exportPageRange.ts';

const input: PaperExportInput = {
  paragraphs: Array.from({ length: 10 }, (_, i) => ({
    page: i < 5 ? 1 : 2, original: 'Source ' + i, translated: i < 3 ? '译文 ' + i : undefined
  })),
  includeOriginal: true, untranslatedPolicy: 'english'
};
const extras = {
  metadata: {
    title: 'A: "B"\n---', authors: ['A', 'B'], journal: 'Science', doi: '10.1234/example',
    year: 2025, pages: [1, 2], targetLanguage: 'zh-CN', exportedAt: '2026-12-26T00:00:00Z'
  },
  skim: { problem: '问题甲', method: '方法乙', results: '结果丙', limitations: '局限丁' },
  highlights: [
    { pageNumber: 2, color: 'none', text: 'context', note: 'first\nsecond' },
    { pageNumber: 1, color: 'yellow', text: 'key point' },
    { pageNumber: 1, color: 'none', text: '', note: '独立想法' }
  ],
  includeMetadataAndSkim: true, includeHighlights: true,
  includeGlossary: true, matchedGlossary: [{ source: 'Source', target: '来源' }]
} as const;

test('bilingual paragraphs, page headings and counts', () => {
  const out = compilePaperMarkdown(input);
  assert.match(out.markdown, /^## 第 1 页\n\nSource 0\n\n译文 0/);
  assert.match(out.markdown, /## 第 2 页/);
  assert.equal(out.totalParagraphCount, 10);
  assert.equal(out.exportedParagraphCount, 10);
  assert.equal(out.translatedParagraphCount, 3);
  assert.equal(out.isEmpty, false);
});

test('translation only preserves heading levels', () => {
  const out = compilePaperMarkdown({ ...input, includeOriginal: false,
    paragraphs: [{ page: 1, original: '### Introduction', translated: '引言' }] });
  assert.match(out.markdown, /### 引言/);
  assert.doesNotMatch(out.markdown, /Introduction/);
});

test('skip exports exactly 3 of 10, omitting empty pages', () => {
  const out = compilePaperMarkdown({ ...input, untranslatedPolicy: 'skip' });
  assert.equal(out.exportedParagraphCount, 3);
  assert.equal(out.totalParagraphCount, 10);
  assert.equal(out.markdown.match(/Source/g)?.length, 3);
  assert.doesNotMatch(out.markdown, /第 2 页|Source [3-9]/);
});

test('english retains only missing originals in translation mode', () => {
  const out = compilePaperMarkdown({ ...input, includeOriginal: false });
  assert.doesNotMatch(out.markdown, /Source 0/);
  assert.match(out.markdown, /Source 9/);
  assert.equal(out.exportedParagraphCount, 10);
});

test('empty skip cannot be masked by optional sections', () => {
  const out = compilePaperMarkdown({ ...input, ...extras, paragraphs: input.paragraphs.slice(3), untranslatedPolicy: 'skip' });
  assert.equal(out.isEmpty, true);
  assert.equal(out.markdown, '');
  assert.equal(out.exportedParagraphCount, 0);
});

test('YAML safely quotes metadata, includes all four skim fields and glossary', () => {
  const { markdown } = compilePaperMarkdown({ ...input, ...extras });
  assert.ok(markdown.startsWith('---\n'));
  for (const [key, value] of Object.entries(extras.metadata)) {
    assert.ok(markdown.includes(key + ': ' + JSON.stringify(value) + '\n'));
  }
  assert.match(markdown, /论文速览[\s\S]+问题甲[\s\S]+方法乙[\s\S]+结果丙[\s\S]+局限丁/);
  assert.match(markdown, /学术术语表[\s\S]+Source\*\*：来源/);
});

test('paper annotations include plain note context and multiline quotes', () => {
  const { markdown } = compilePaperMarkdown({ ...input, ...extras });
  assert.match(markdown, /==key point==/);
  assert.match(markdown, /> 想法：独立想法/);
  assert.match(markdown, /context\n\n> 想法：first\n> second/);
  assert.doesNotMatch(markdown, /==context==/);
  const plain = compilePaperMarkdown({ ...input, ...extras, includeHighlights: false, includeGlossary: false, includeMetadataAndSkim: false });
  assert.equal(plain.markdown, compilePaperMarkdown(input).markdown);
});

test('notes group pages in order, with independent notes and optional sections', () => {
  const out = compileHighlightsOnlyMarkdown(extras);
  assert.equal(out.count, 3);
  assert.equal(out.isEmpty, false);
  assert.match(out.markdown, /^---[\s\S]+论文速览[\s\S]+第 1 页[\s\S]+==key point==[\s\S]+独立想法[\s\S]+第 2 页[\s\S]+想法：first[\s\S]+学术术语表/);
  assert.equal(out.markdown.match(/第 1 页/g)?.length, 1);
});

test('notes without content are empty even with metadata', () => {
  assert.deepEqual(compileHighlightsOnlyMarkdown({ ...extras, highlights: [] }), { markdown: '', count: 0, isEmpty: true });
});

test('file names sanitize paths, normalize extensions and use fallback suffix', () => {
  assert.equal(buildExportFileName(' A/B:Test?.MD.md ', 'other', '-notes'), 'A_B_Test_.md');
  assert.equal(buildExportFileName(' ', 'Paper.pdf', '-notes'), 'Paper-notes.md');
  assert.equal(buildExportFileName('CON', 'Paper'), '_CON.md');
  assert.equal(buildExportFileName(undefined, ''), 'ChunZen.md');
});

test('untitled export paths keep one leading slash across duplicate names', () => {
  const name = buildExportFileName(undefined, 'Wang2024.pdf', '-export');
  assert.equal(toUntitledPath(name), '/Wang2024-export.md');
  assert.equal(toUntitledPath(name, 2), '/Wang2024-export (2).md');
  assert.equal(toUntitledPath('/' + name, 3), '/Wang2024-export (3).md');
});

test('strict ranges reject partial syntax, reversed, unsafe and out-of-bounds pages', () => {
  for (const value of ['', '0', '2x', '3-', '3-1', '1,', '1--2', '1-11', '99999999999999999']) {
    assert.equal(parseExportRange(value, 10), null);
  }
  assert.deepEqual(parseExportRange('1 - 3， 5', 5), [[1, 3], [5, 5]]);
});

const config = { targetLanguage: 'zh-CN', languageEpoch: 1 } as const;
const para = { id: 'p-1', page: 1, text: 'Source [12]' };
test('click and math cache keys restore protected citations', () => {
  for (const token of ['[[CZNUM_0]]', '[[CZCITATION_0]]']) {
    assert.equal(resolveExportTranslation(para, null, config, key =>
      key === 'Source ' + token ? '来源 ' + token : undefined), '来源 [12]');
  }
});

test('live translations require matching page, source, id and language snapshot', () => {
  const live: SessionPageText = { ...config, pageNumber: 1, paragraphs: [para],
    translations: [{ id: para.id, translatedText: '来源 [[CZNUM_0]]' }] };
  const miss = () => undefined;
  assert.equal(resolveExportTranslation(para, live, config, miss), '来源 [12]');
  for (const change of [{ page: 2 }, { text: 'Source [13]' }, { id: 'p-2' }]) {
    assert.equal(resolveExportTranslation({ ...para, ...change }, live, config, miss), '');
  }
  assert.equal(resolveExportTranslation(para, live, { ...config, languageEpoch: 2 }, miss), '');
});

test('display formulas stay local, untranslated and visible even when skipping untranslated prose', () => {
  const result = compilePaperMarkdown({ ...input, untranslatedPolicy: 'skip', includeOriginal: false, paragraphs: [
    { page: 2, original: '', formulaImage: 'data:image/png;base64,YQ==' },
    { page: 3, original: '', formulaImage: 'https://example.org/remote.png' }
  ] });
  assert.ok(result.markdown.includes('![公式](data:image/png;base64,YQ==)'));
  assert.ok(result.markdown.includes('公式见原文第 3 页'));
  assert.ok(!result.markdown.includes('remote.png'));
  assert.equal(result.translatedParagraphCount, 0);
});
