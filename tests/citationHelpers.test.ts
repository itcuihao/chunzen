import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReferenceEntries,
  dedupeCitationWorks,
  escapeBibTeX,
  findDuplicateLocalKeys,
  generateBibTeX,
  indexLocalBibliography,
  isSafeHttpsPdfUrl,
  matchLocalEntriesToWorks,
  mergeLocalBibliographyWithWorks,
  rebuildAbstractFromInvertedIndex,
  sanitizeHttpsPdfUrl,
  safeDoiUrl,
  sortCitationEntries,
  sortCitationWorks,
  MAX_ABSTRACT_POSITIONS,
  MAX_ABSTRACT_TOKENS
} from '../src/services/citationHelpers.ts';
import type { CitationWork, LocalBibliographyEntry } from '../src/types/models.ts';

function work(overrides: Partial<CitationWork> = {}): CitationWork {
  return {
    id: 'https://openalex.org/W1',
    source: 'openalex',
    title: 'A Study of Something Important in Academic Literature',
    year: 2020,
    authors: ['Ada Lovelace', 'Alan Turing', 'Grace Hopper', 'Katherine Johnson'],
    venue: 'Journal of Tests',
    citedByCount: 12,
    ...overrides
  };
}

test('rebuildAbstractFromInvertedIndex 安全重建摘要', () => {
  assert.equal(
    rebuildAbstractFromInvertedIndex({ world: [1], hello: [0], again: [2] }),
    'hello world again'
  );
  assert.equal(rebuildAbstractFromInvertedIndex({}), undefined);
  assert.equal(rebuildAbstractFromInvertedIndex(null), undefined);
  assert.equal(rebuildAbstractFromInvertedIndex([]), undefined);
  assert.equal(rebuildAbstractFromInvertedIndex({ a: 'not-array' }), undefined);
  assert.equal(rebuildAbstractFromInvertedIndex({ a: [-1] }), undefined);
  assert.equal(rebuildAbstractFromInvertedIndex({ a: [1.5] }), undefined);
  assert.equal(rebuildAbstractFromInvertedIndex({ a: [Infinity] }), undefined);
  assert.equal(rebuildAbstractFromInvertedIndex({ a: [Number.NaN] }), undefined);
  // 上限保护
  const tooManyPositions: Record<string, number[]> = { word: [] };
  for (let i = 0; i <= MAX_ABSTRACT_POSITIONS; i++) tooManyPositions.word.push(i);
  assert.equal(rebuildAbstractFromInvertedIndex(tooManyPositions), undefined);
  const tooManyWords: Record<string, number[]> = {};
  for (let i = 0; i <= MAX_ABSTRACT_TOKENS; i++) tooManyWords[`w${i}`] = [i];
  assert.equal(rebuildAbstractFromInvertedIndex(tooManyWords), undefined);
});

test('escapeBibTeX 与 generateBibTeX 转义特殊字符并输出字段', () => {
  assert.equal(escapeBibTeX('A & B % $ # _ { } ~ ^ \\'), 'A \\& B \\% \\$ \\# \\_ \\{ \\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}');
  const bib = generateBibTeX(work({
    title: 'A & B: 100% Study',
    authors: ['Ada Lovelace', 'Alan Turing'],
    doi: '10.1000/test_1',
    pdfUrl: 'https://example.org/paper.pdf'
  }));
  assert.match(bib, /^@article\{/);
  assert.match(bib, /author = \{Lovelace, Ada and Turing, Alan\}/);
  assert.match(bib, /title = \{A \\& B: 100\\% Study\}/);
  assert.match(bib, /journal = \{Journal of Tests\}/);
  assert.match(bib, /year = \{2020\}/);
  assert.match(bib, /doi = \{10\.1000\/test_1\}/);
  assert.match(bib, /url = \{https:\/\/example\.org\/paper\.pdf\}/);
  const conf = generateBibTeX(work({ venue: 'Proceedings of CVPR', title: 'Vision Study' }));
  assert.match(conf, /^@inproceedings\{/);
  assert.match(conf, /booktitle = \{Proceedings of CVPR\}/);
  const misc = generateBibTeX(work({ venue: undefined, title: 'Only Title' }));
  assert.match(misc, /^@misc\{/);
});

test('sanitizeHttpsPdfUrl 只接受公开 HTTPS 地址', () => {
  assert.equal(sanitizeHttpsPdfUrl('https://example.org/paper.pdf'), 'https://example.org/paper.pdf');
  assert.equal(sanitizeHttpsPdfUrl('https://arxiv.org/pdf/2301.12345'), 'https://arxiv.org/pdf/2301.12345');
  assert.equal(isSafeHttpsPdfUrl('https://example.org/paper.pdf'), true);
  assert.equal(sanitizeHttpsPdfUrl('http://example.org/paper.pdf'), undefined);
  assert.equal(sanitizeHttpsPdfUrl('javascript:alert(1)'), undefined);
  assert.equal(sanitizeHttpsPdfUrl('https://user:pass@example.org/paper.pdf'), undefined);
  assert.equal(sanitizeHttpsPdfUrl('https://localhost/paper.pdf'), undefined);
  assert.equal(sanitizeHttpsPdfUrl('https://127.0.0.1/paper.pdf'), undefined);
  assert.equal(sanitizeHttpsPdfUrl('https://192.168.1.10/paper.pdf'), undefined);
  assert.equal(sanitizeHttpsPdfUrl('https://[::ffff:127.0.0.1]/paper.pdf'), undefined);
  assert.equal(sanitizeHttpsPdfUrl('https://example.org/a b.pdf'), undefined);
  assert.equal(sanitizeHttpsPdfUrl('not a url'), undefined);
});

test('safeDoiUrl 生成经校验的 https://doi.org 备选链接', () => {
  assert.equal(safeDoiUrl('10.1000/abc'), 'https://doi.org/10.1000/abc');
  assert.equal(safeDoiUrl('https://doi.org/10.1000/abc'), 'https://doi.org/10.1000/abc');
  assert.equal(safeDoiUrl('doi:10.1000/abc'), 'https://doi.org/10.1000/abc');
  assert.equal(safeDoiUrl(''), undefined);
  assert.equal(safeDoiUrl('not-a-doi'), undefined);
  assert.equal(safeDoiUrl('10.1000/'), undefined);
  assert.equal(safeDoiUrl(undefined), undefined);
});

test('排序与去重稳定且缺失值置后', () => {
  const works = [
    work({ id: 'w1', year: 2020, citedByCount: 5 }),
    work({ id: 'w2', year: 2022, citedByCount: 100 }),
    work({ id: 'w3', year: undefined, citedByCount: undefined }),
    work({ id: 'w4', year: 2021, citedByCount: 20 })
  ];
  assert.deepEqual(sortCitationWorks(works, 'year', 'desc').map(w => w.id), ['w2', 'w4', 'w1', 'w3']);
  assert.deepEqual(sortCitationWorks(works, 'year', 'asc').map(w => w.id), ['w1', 'w4', 'w2', 'w3']);
  assert.deepEqual(sortCitationWorks(works, 'citedBy', 'desc').map(w => w.id), ['w2', 'w4', 'w1', 'w3']);

  const deduped = dedupeCitationWorks([
    work({ id: 'w1', doi: '10.1/a' }),
    work({ id: 'w1', doi: '10.1/a' }),
    work({ id: 'w2', doi: '10.1/a' }),
    work({ id: 'w3', title: 'Unique Other Title Here', year: 2023 })
  ]);
  assert.deepEqual(deduped.map(w => w.id), ['w1', 'w3']);

  const entries = [
    { key: 'a', work: work({ year: 2019, citedByCount: 1 }) },
    { key: 'b', local: { key: 'b', text: 'Local 2024', pageNumber: 3 } }
  ];
  assert.deepEqual(sortCitationEntries(entries, 'year', 'desc').map(e => e.key), ['b', 'a']);
});

test('本地参考文献与线上作品匹配：DOI 精确匹配且不按数组顺序映射', () => {
  const local = indexLocalBibliography([
    { key: '12', text: 'Smith, J. (2020). A Study of Something Important in Academic Literature. doi:10.1000/abc.', pageNumber: 7 },
    { key: '13', text: 'Doe, A. (2021). Unrelated Local Work. Some Journal.', pageNumber: 7 }
  ]);
  // 故意把线上作品顺序打乱：第 1 个线上作品对应本地 key 13 的标题，不应按顺序映射到 key 12
  const works = [
    work({ id: 'w-other', title: 'Completely Different Work', year: 1999, doi: '10.9999/other' }),
    work({ id: 'w-doe', title: 'Unrelated Local Work', year: 2021, authors: ['Alice Doe'], doi: '10.1000/doe' }),
    work({ id: 'w-smith', title: 'A Study of Something Important in Academic Literature', year: 2020, authors: ['John Smith'], doi: '10.1000/abc' })
  ];
  const matches = matchLocalEntriesToWorks(local, works);
  const byKey = new Map(matches.map(m => [m.key, m]));
  assert.equal(byKey.get('12')?.work.id, 'w-smith');
  assert.equal(byKey.get('12')?.method, 'doi');
  assert.equal(byKey.get('13')?.work.id, 'w-doe');
  assert.notEqual(byKey.get('13')?.method, 'doi');

  const entries = buildReferenceEntries(local, works);
  assert.equal(entries[0].key, '12');
  assert.equal(entries[0].local?.pageNumber, 7);
  assert.equal(entries[0].work?.id, 'w-smith');
  assert.equal(entries[1].key, '13');
  assert.equal(entries[1].work?.id, 'w-doe');
  // 未被本地匹配的线上作品追加在后，不抢占本地 key
  assert.equal(entries[2].key, '10.9999/other');
  assert.equal(entries[2].work?.id, 'w-other');
});

test('唯一高置信匹配才合并，歧义时保持本地原文', () => {
  const local: LocalBibliographyEntry[] = [
    { key: 'ambiguous-2020', text: 'Author, X. (2020). Ambiguous Entry Without Title Match.', pageNumber: 2, index: 0 },
    { key: 'unique-2021', text: 'Only Author, 2021. Unique Author Year Entry.', pageNumber: 2, index: 1 }
  ];
  const works = [
    work({ id: 'a1', title: 'First Work', year: 2020, authors: ['X. Ambiguous'] }),
    work({ id: 'a2', title: 'Second Work', year: 2020, authors: ['X. Ambiguous'] }),
    work({ id: 'u1', title: 'Unique Author Year Entry', year: 2021, authors: ['Only Author'] })
  ];
  const merged = mergeLocalBibliographyWithWorks(local, works);
  assert.equal(merged[0].work, undefined);
  assert.equal(merged[1].work?.id, 'u1');
});

test('重复本地 key 保留原始数组并提示重复，不静默覆盖', () => {
  const entries = indexLocalBibliography([
    { key: '5', text: 'First duplicate entry', pageNumber: 4 },
    { key: '5', text: 'Second duplicate entry', pageNumber: 5 }
  ]);
  assert.deepEqual(findDuplicateLocalKeys(entries), ['5']);
  const built = buildReferenceEntries(entries, []);
  assert.equal(built.length, 2);
  assert.equal(built[0].local?.text, 'First duplicate entry');
  assert.equal(built[1].local?.text, 'Second duplicate entry');
  assert.equal(built[1].local?.pageNumber, 5);
});
