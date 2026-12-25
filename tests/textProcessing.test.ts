import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  protectMathAndCitations,
  restoreMathAndCitations,
  restoreMathAndCitationsFallback,
  mapHtmlToPlain,
  mergeSplitDoi,
  mergeSplitUrl,
  preprocessLinks,
  protectTextWithPlaceholders,
  splitTableCells,
  classifyParagraphs,
  resolveHighlightSegmentText,
  splitTextByHighlightLayers
} from '../src/webviews/sidePanel/textProcessing.ts';

test('protectMathAndCitations: 公式与引用被替换为占位符，可无损还原', () => {
  const text = 'Energy $E=mc^2$ is shown in [1-3] and $$x+y$$ as noted¹.';
  const { protectedText, maths, citations } = protectMathAndCitations(text);
  assert.ok(!protectedText.includes('$'));
  assert.ok(!protectedText.includes('[1-3]'));
  assert.equal(maths.length, 2);
  assert.equal(citations.length, 2);
  assert.equal(restoreMathAndCitations(protectedText, maths, citations), text);
});

test('restoreMathAndCitations: 译文中缺失/越界的占位符保持原样', () => {
  assert.equal(restoreMathAndCitations('a [[CZCITATION_5]] b', [], []), 'a [[CZCITATION_5]] b');
});

test('restoreMathAndCitationsFallback: 译文只保留占位符时依据原文还原', () => {
  const original = 'See [2] and $a$.';
  const { protectedText } = protectMathAndCitations(original);
  assert.equal(restoreMathAndCitationsFallback(protectedText, original), original);
});

test('mapHtmlToPlain: 去标签并建立索引映射', () => {
  const html = 'a<i>b</i>c';
  const { plainText, mapIdx } = mapHtmlToPlain(html);
  assert.equal(plainText, 'abc');
  assert.equal(html[mapIdx[1]], 'b');
  assert.equal(mapIdx[plainText.length], html.length);
});

test('mergeSplitDoi: 仅在连接符处合并被换行拆开的 DOI', () => {
  assert.equal(mergeSplitDoi('doi 10.1038/s41586- 020-2649-2 end'), 'doi 10.1038/s41586-020-2649-2 end');
  assert.equal(mergeSplitDoi('see 10.1038/abc and more'), 'see 10.1038/abc and more');
});

test('mergeSplitUrl: 合并被空白拆开的 URL，不吞并普通后续单词', () => {
  assert.equal(mergeSplitUrl('https://example.com/a/ b/c'), 'https://example.com/a/b/c');
  assert.equal(mergeSplitUrl('https://example.com then words'), 'https://example.com then words');
});

test('preprocessLinks: 空串安全', () => {
  assert.equal(preprocessLinks(''), '');
});

test('protectTextWithPlaceholders: 数字引用、图表引用、DOI 各自编号', () => {
  const out = protectTextWithPlaceholders('As in [1], Figure 2 and Table 3 (doi:10.1038/abc123).');
  assert.ok(out.includes('[[CZNUM_0]]'));
  assert.ok(out.includes('[[CZFIG_0]]'));
  assert.ok(out.includes('[[CZFIG_1]]'));
  assert.ok(out.includes('[[CZDOI_0]]'));
  assert.ok(!out.includes('[1]'));
});

test('protectTextWithPlaceholders: 作者-年份引用', () => {
  const out = protectTextWithPlaceholders('Smith et al. (2019) showed this (Jones, 2020).');
  assert.ok(out.includes('[[CZNAR_0]]'));
  assert.ok(out.includes('[[CZPAR_0]]'));
});

test('protectTextWithPlaceholders: 空串与无引用文本', () => {
  assert.equal(protectTextWithPlaceholders(''), '');
  assert.equal(protectTextWithPlaceholders('plain text only'), 'plain text only');
});

test('splitTableCells: tab 优先，其次多空格，否则整体一格', () => {
  assert.deepEqual(splitTableCells('a\tb\tc'), ['a', 'b', 'c']);
  assert.deepEqual(splitTableCells('a   b    c'), ['a', 'b', 'c']);
  assert.deepEqual(splitTableCells('single cell'), ['single cell']);
  assert.deepEqual(splitTableCells('   '), []);
});

test('classifyParagraphs: 有字号时 blockType 优先于字号推断', () => {
  assert.deepEqual(
    classifyParagraphs([
      { text: 'T', blockType: 'title', fontSize: 10 },
      { text: 'H', blockType: 'heading', fontSize: 10 },
      { text: 'Fig', blockType: 'figure-caption', fontSize: 10 },
      { text: 'r', blockType: 'reference', fontSize: 10 }
    ]),
    ['title', 'heading', 'small', 'small']
  );
});

test('classifyParagraphs: 整页都没有字号信息时全部按正文处理（含带 blockType 的段落）', () => {
  assert.deepEqual(classifyParagraphs([{ text: 'a' }, { text: 'b', blockType: 'title' }]), ['body', 'body']);
});

test('classifyParagraphs: 按字号与标题关键词回退判断', () => {
  const roles = classifyParagraphs([
    { text: 'Body text paragraph one that is long enough.', fontSize: 10 },
    { text: 'Body text paragraph two that is long enough.', fontSize: 10 },
    { text: 'Body text paragraph three that is long enough.', fontSize: 10 },
    { text: 'A Very Large Title', fontSize: 16 },
    { text: 'Short Heading', fontSize: 12 },
    { text: 'Introduction', fontSize: 10 },
    { text: 'tiny footnote', fontSize: 8 }
  ]);
  assert.deepEqual(roles, ['body', 'body', 'body', 'title', 'heading', 'heading', 'small']);
});

test('classifyParagraphs: 含大量 skipped 4pt 图内标注与 lineMarker 时，10pt 正文仍判为 body', () => {
  const roles = classifyParagraphs([
    { text: 'Figure 2', blockType: 'figure-caption', fontSize: 7.5 },
    { text: 'ONCO miRNA', fontSize: 4, skipped: true },
    { text: 'FUNCTION', fontSize: 4, skipped: true },
    { text: '1\t2\t3', fontSize: 4, skipped: true },
    { text: 'CHROMOSOME TRANSLOCATION', fontSize: 4, skipped: true },
    { text: 'circRNA dilution', fontSize: 4, skipped: true },
    { text: 'Normal cell', fontSize: 4, skipped: true },
    { text: 'Current Opinion in Genetics & Development', fontSize: 6, skipped: true },
    { text: '', fontSize: 1, skipped: true, lineMarker: 'horizontal-rule' },
    { text: '', fontSize: 1, skipped: true, lineMarker: 'horizontal-rule' },
    { text: 'Cancer and circRNAs. De novo generation of a cancer-promoting circRNA.', fontSize: 7.5, blockType: 'body' },
    { text: 'miRNA-binding sites, suggesting that it might work as a sponge, transporter, and/or regulator in cancer cells across multiple tissue types.', fontSize: 10, blockType: 'body' },
    { text: 'Another circRNA, circFOXO3, has also been linked to cell proliferation [29]. Interestingly, ectopic expression suppresses progression.', fontSize: 10, blockType: 'body' },
    { text: 'associated with an increase in cell proliferation [29]. By overexpressing circFOXO3 and performing knockdowns, several pathways were clarified.', fontSize: 10, blockType: 'body' },
    { text: 'Two studies suggest roles for circHIPK3 in cell proliferation and cancer [31]. Zheng et al. demonstrated robust phenotypic effects.', fontSize: 10, blockType: 'body' }
  ]);
  assert.equal(roles[0], 'small');
  assert.equal(roles[10], 'small');
  assert.deepEqual(roles.slice(11), ['body', 'body', 'body', 'body']);
});

test('classifyParagraphs: 长正文与多句散文即使字号倍率 >= 1.5 也绝不判为 title，短标题仍保留为 title', () => {
  const longProse =
    'Circular RNAs are covalently closed noncoding RNAs formed by back-splicing events that have been increasingly recognized as important regulators of gene expression and tumor progression across diverse human cancers.';
  const multiSentenceProse =
    'First sentence describes the experimental setup. Second sentence summarizes the primary outcome.';
  const bodySample =
    'Regular body paragraph with sufficient length to establish the dominant page font size baseline for classification.';
  const roles = classifyParagraphs([
    { text: bodySample, fontSize: 10, blockType: 'body' },
    { text: bodySample, fontSize: 10, blockType: 'body' },
    { text: bodySample, fontSize: 10, blockType: 'body' },
    { text: bodySample, fontSize: 10, blockType: 'body' },
    { text: 'Short Paper Title', fontSize: 16, blockType: 'unknown' },
    { text: longProse, fontSize: 16, blockType: 'body' },
    { text: multiSentenceProse, fontSize: 16, blockType: 'body' }
  ]);
  assert.equal(roles[4], 'title');
  assert.equal(roles[5], 'body');
  assert.equal(roles[6], 'body');
});

test('resolveHighlightSegmentText: 支持单句、跨多句整段与跨句首尾片段匹配', () => {
  const s1 = 'Hepatic fibroblasts comprise a distinct population.';
  const s2 = 'However, their physiology is poorly understood.';
  const s3 = 'By single-cell RNA sequencing, we identified Cd34+ and Dpt.';
  const fullSelection = `${s1}  ${s2}\n${s3}`;

  // 单句内匹配（含空白归一化）
  assert.equal(resolveHighlightSegmentText(s2, 'physiology   is poorly'), 'physiology is poorly');

  // 跨多句整段选择：每一句都能正确整句命中
  assert.equal(resolveHighlightSegmentText(s1, fullSelection), s1);
  assert.equal(resolveHighlightSegmentText(s2, fullSelection), s2);
  assert.equal(resolveHighlightSegmentText(s3, fullSelection), s3);

  // 跨两句半截选择：起始句命中尾部、结束句命中头部
  const partialSelection = 'distinct population. However, their physiology';
  assert.equal(resolveHighlightSegmentText(s1, partialSelection), 'distinct population.');
  assert.equal(resolveHighlightSegmentText(s2, partialSelection), 'However, their physiology');
  assert.equal(resolveHighlightSegmentText(s3, partialSelection), null);
});

test('splitTextByHighlightLayers: 整段纯划线与局部词想法重叠时，局部词想法优先独立渲染', () => {
  const sent = 'Both periductal and periportal-venous fibroblasts contribute to liver fibrosis.';
  const slices = splitTextByHighlightLayers(sent, [
    { id: 'hl-para', matchText: sent, hasNote: false },
    { id: 'hl-term', matchText: 'periportal-venous', hasNote: true }
  ]);
  assert.deepEqual(
    slices.map((s) => ({ text: s.text, id: s.highlightId })),
    [
      { text: 'Both periductal and ', id: 'hl-para' },
      { text: 'periportal-venous', id: 'hl-term' },
      { text: ' fibroblasts contribute to liver fibrosis.', id: 'hl-para' }
    ]
  );
});

test('splitTextByHighlightLayers: 跨 <i> 成对标签切分时自动补齐闭合与重开标签，不裸露原始 HTML', () => {
  const sent = 'This is <i>in vivo</i> study.';
  const slices = splitTextByHighlightLayers(sent, [
    { id: 'hl-in', matchText: 'in', hasNote: false }
  ]);
  assert.deepEqual(
    slices.map((s) => ({ text: s.text, id: s.highlightId })),
    [
      { text: 'This is <i></i>', id: null },
      { text: '<i>in</i>', id: 'hl-in' },
      { text: '<i> vivo</i> study.', id: null }
    ]
  );
});

test('splitTextByHighlightLayers: 同优先级同长度重叠时较新的图层胜出', () => {
  const sent = 'Exact overlap sample.';
  const slices = splitTextByHighlightLayers(sent, [
    { id: 'hl-old', matchText: 'overlap', hasNote: true },
    { id: 'hl-new', matchText: 'overlap', hasNote: true }
  ]);
  assert.deepEqual(
    slices.map((s) => ({ text: s.text, id: s.highlightId })),
    [
      { text: 'Exact ', id: null },
      { text: 'overlap', id: 'hl-new' },
      { text: ' sample.', id: null }
    ]
  );
});
