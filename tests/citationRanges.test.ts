import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCitationRanges, findCitationSlices } from '../src/webviews/pdfViewer/citationRanges.ts';

test('each author-year item has its own exact, non-overlapping range', () => {
  const text = '(Dranoff et al., 2002; Fausther et al., 2015; Iwaisako et al., 2014; Katsumata et al., 2017; Lemoinne et al., 2015; Li et al., 2007; Lua et al., 2016)';
  const ranges = findCitationRanges(text);
  assert.deepEqual(ranges.map(r => r.key), [
    'dranoff-2002', 'fausther-2015', 'iwaisako-2014', 'katsumata-2017',
    'lemoinne-2015', 'li-2007', 'lua-2016'
  ]);
  assert.deepEqual(ranges.map(r => text.slice(r.start, r.end)), text.slice(1, -1).split('; '));
  assert.ok(ranges.every((r, i) => i === 0 || r.start >= ranges[i - 1].end));
});

test('only visible numbers in lists and ranges are interactive', () => {
  const text = 'See [1, 2, 3], [1–3] and [12].';
  assert.deepEqual(findCitationRanges(text), [
    { start: 5, end: 6, key: '1' },
    { start: 8, end: 9, key: '2' },
    { start: 11, end: 12, key: '3' },
    { start: 16, end: 17, key: '1' },
    { start: 18, end: 19, key: '3' },
    { start: 26, end: 28, key: '12' }
  ]);
});

test('split PDF runs keep both halves of Dranoff and the next citation separate', () => {
  const parts = ['See (Dranoff', 'et al., 2002； Li et al., 2007) here.'];
  const slices = findCitationSlices(parts);
  assert.deepEqual(slices.map((hits, i) => hits.map(r => [parts[i].slice(r.start, r.end), r.key])), [
    [['Dranoff', 'dranoff-2002']],
    [['et al., 2002', 'dranoff-2002'], ['Li et al., 2007', 'li-2007']]
  ]);
});

test('narrative and soft line breaks preserve the source offsets', () => {
  const text = 'Wang et al. (2021) cited (Dranoff\net al., 2002; Faus\u00ad\nther et al., 2015).';
  assert.deepEqual(findCitationRanges(text).map(r => [text.slice(r.start, r.end), r.key]), [
    ['Wang et al. (2021)', 'wang-2021'],
    ['Dranoff\net al., 2002', 'dranoff-2002'],
    ['Faus\u00ad\nther et al., 2015', 'fausther-2015']
  ]);
});

test('图表链接跨 PDF 字形片段保留完整查询，与数字引用互不覆盖', () => {
  const slices = findCitationSlices(['See Fig.', ' 2b and Table 1 [3].']);
  assert.deepEqual(slices, [
    [{ start: 4, end: 8, key: 'Fig. 2b', caption: true }],
    [
      { start: 0, end: 3, key: 'Fig. 2b', caption: true },
      { start: 8, end: 15, key: 'Table 1', caption: true },
      { start: 17, end: 18, key: '3' }
    ]
  ]);
});
