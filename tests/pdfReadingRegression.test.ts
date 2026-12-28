import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { runInNewContext } from 'node:vm';
import * as bibliography from '../src/webviews/pdfViewer/bibliography.ts';
import { extractPaperTriage, isReferencesHeading, isPostReferencesHeading } from '../src/services/paperTriageExtractor.ts';
import { findTriageCaption } from '../src/webviews/captionLinks.ts';
import { findCitationSlices } from '../src/webviews/pdfViewer/citationRanges.ts';
import { ReflowView } from '../src/webviews/pdfViewer/reflowView.ts';
import { mapHtmlToPlain } from '../src/webviews/sidePanel/textProcessing.ts';
import { openPdf } from './support/pageHarness.ts';
import { detectReflowFidelityIssues, isMathArtifact, isStandaloneFormula } from '../src/webviews/pdfViewer/textRules.ts';
import { resolveTableRegions } from '../src/webviews/pdfViewer/tableRegions.ts';
import { resolveFigureRegions } from '../src/webviews/pdfViewer/figureRegions.ts';
import { resolveFormulaRegions } from '../src/webviews/pdfViewer/formulaRegions.ts';
import { getPageText } from '../src/webviews/pdfViewer/pdfRenderer.ts';
import { buildTextLayer } from '../src/webviews/pdfViewer/textLayer.ts';

test('引文跨行缺空格，词内跨字形：原始偏移和作者键同时正确', () => {
  const parts = ['(Popper and', 'Uenfriend, 1970; Chap', 'man', 'and Eagles, 2007) see', 'Figure', '1a'];
  const text = '(Popper and Uenfriend, 1970; Chapman and Eagles, 2007) see Figure 1a';
  const hits = findCitationSlices(parts, text);
  assert.deepEqual(hits.map(list => list.map(h => h.key)), [
    ['popper-1970'], ['popper-1970', 'chapman-2007'], ['chapman-2007'],
    ['chapman-2007'], ['Figure 1a'], ['Figure 1a']
  ]);
  assert.equal(parts[1].slice(hits[1][1].start, hits[1][1].end), 'Chap');
});

test('精读叙述引文与 PDF 同键，复合年份不丢失，保留数学比较符', () => {
  const text = 'Wang et al. (2021) and Dobie et al. (2019) (Smith, 2019a, b, 2020). P < 0.01.';
  const html = Object.create(ReflowView.prototype).buildHighlightedHtml(text, 'p', []);
  const keys = [...html.matchAll(/data-citation-key="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(keys, ['wang-2021', 'dobie-2019', 'smith-2019a', 'smith-2019b', 'smith-2020']);
  assert.deepEqual(keys, findCitationSlices([text])[0].map(h => h.key));
  assert.match(html, /P &lt; 0.01/);
});

test('图注在句号后跨页，保留 P 值和分图，拒绝续接独立正文', () => {
  const caption = { pageNumber: 1, id: 'a', text: 'Figure 2. Data.', bbox: { x: .1, y: .9, width: .8, height: .05 } };
  const next = { pageNumber: 2, id: 'b', text: 'Other data. (B) P < 0.01. (C) Ca<sup>2+</sup> cells.',
    bbox: { x: .1, y: .08, width: .8, height: .12 } };
  const result = extractPaperTriage([caption, next]).captions[0];
  assert.deepEqual(result.continuationPages, [2]);
  assert.match(result.text, /P < 0.01. \(C\) Ca 2\+ cells/);
  assert.equal(mapHtmlToPlain(next.text).plainText, 'Other data. (B) P < 0.01. (C) Ca2+ cells.');
  for (const body of [{ ...next, text: 'Other data.' }, { ...next, bbox: { ...next.bbox, width: .36 } }]) {
    assert.equal(extractPaperTriage([caption, body]).captions[0].text, caption.text);
  }
});

test('无标题书目按连续编号定位，跨栏保留条目，隔离单位编号和页脚', () => {
  const item = (str: string, y: number) => ({ str, height: 10, transform: [10, 0, 0, 10, 65, y] });
  const lines = [item('[1] First', 700), item('[2] Second', 690), item('[3] Third', 680),
    item('[4] Fourth', 740), item('part two.', 729), item('1 Department', 610), item('2 Institute', 600)];
  assert.equal(bibliography.startsNumberedList(lines), true);
  assert.equal(bibliography.startsNumberedList([item('See [1] and [2]', 710), ...lines.slice(1)]), false);
  const entries = bibliography.bracketEntries(lines, 9, 1);
  assert.deepEqual(entries.map(e => e.key), ['1', '2', '3', '4']);
  assert.equal(entries.at(-1)?.text, '[4] Fourth part two.');
  assert.deepEqual(bibliography.bracketEntries([item('[5] Next', 700)], 10, 5).map(e => e.key), ['5']);
  const math = bibliography.bracketEntries([item('[C-Chu 1] Title', 720), item('[H 10] Another', 705),
    item('30 (1997), 49-82.', 690), item('39', 90)], 39);
  assert.deepEqual(math.map(e => e.key), ['C-Chu 1', 'H 10']);
  assert.equal(math[1].text, '[H 10] Another 30 (1997), 49-82.');
});

test('字母编号仅在本地书目存在时生成热点，PDF 与精读支持省略编号及章节定位', () => {
  const text = 'See [H 1,10], [C-Chu 1,2] and [D,§6]. Matrix [A].';
  const keys = ['H 1', 'H 10', 'C-Chu 1', 'C-Chu 2', 'D'];
  const letterKeys = new Set(keys);
  assert.deepEqual(findCitationSlices([text])[0], []);
  assert.deepEqual(findCitationSlices([text], text, letterKeys)[0].map(h => h.key), keys);
  const reflow = Object.assign(Object.create(ReflowView.prototype), { letterKeys });
  const html = reflow.buildHighlightedHtml(text, 'p', []);
  assert.deepEqual([...html.matchAll(/data-citation-key="([^"]+)"/g)].map(m => m[1]), keys);
});

test('参考文献支持全名和无点缩写，期刊与出版地不抢占下一条作者', () => {
  const keys = (text: string) => bibliography.authorDateEntries(text, 1).map(e => e.key);
  assert.deepEqual(keys('Samuel R. Bowman, Jane Doe, and John Doe. 2015. Title.'), ['bowman-2015']);
  assert.deepEqual(keys('Davis T (2006). Title. SIAM, Philadelphia, PA. Davis TA, et al. (2015). Title.'),
    ['davis-2006', 'davis-2015']);
  assert.deepEqual(keys('Lei, L., H. El Mourabit, J. Smith. 2022. Title.'), []);
});

test('中英文书目终止于附录标题，图表索引恢复，中文图注不吞正文', () => {
  for (const heading of ['References', '参考文献', '參考文獻']) {
    for (const appendix of ['A. Modularization examples', 'A Additional prompt data details', '附录']) {
      const texts = [heading, 'Table 4. In bibliography.', appendix, '圖一、模型架構', '新段落。', '表二、實驗結果'];
      const { captions } = extractPaperTriage(texts.map((text, i) => ({
        text, pageNumber: 1, id: String(i), blockType: i === 2 ? 'heading' : 'body'
      })));
      assert.deepEqual(captions.map(c => c.text), [texts[3], texts[5]]);
      assert.equal(findTriageCaption(captions, '图一')?.kind, 'figure');
      assert.equal(findTriageCaption(captions, '表二')?.kind, 'table');
      assert.equal(findTriageCaption(captions, '表十二'), undefined);
    }
  }
  assert.equal(isPostReferencesHeading('A. Smith and B. Doe', 'reference'), false);
});

const sbertPath = join(import.meta.dirname, '..', 'pdf', 'nlp-sbert.pdf');
test('SBERT 表格末列短横线保留，Table 6 标题不并入末行，图号句尾不重复建卡', {
  skip: !existsSync(sbertPath) && '缺少本地样本'
}, async () => {
  const doc = await openPdf(sbertPath);
  try {
    for (const n of [3, 7]) {
      const { paragraphs } = await doc.layoutPage(n, 1);
      const { captions } = extractPaperTriage(paragraphs.map(p => ({ ...p, pageNumber: n })));
      assert.deepEqual(captions.map(c => c.label), n === 3 ? ['Figure 1', 'Figure 2'] : ['Table 5', 'Table 6']);
      if (n === 7) {
        assert.match(captions[1].text, /^Table 6: SBERT/);
        assert.ok(paragraphs.some(p => p.blockType === 'table' && /80\.44\s+-$/.test(p.text)));
      }
    }
  } finally {
    await doc.close();
  }
});

test('复姓共同作者不截断首作者，过滤的补充材料标题仍终止书目', async () => {
  const src = readFileSync(new URL('../src/webviews/pdfViewer/index.ts', import.meta.url), 'utf8');
  const fn = src.match(/async function extractBibliography\([\s\S]*?\n}/)?.[0];
  assert.ok(fn);
  const paragraphs = [
    { text: 'References' },
    { text: 'Lei, L., H. El Mourabit, J. Smith. 2022. Title.' },
    { text: 'Lemoinne, S., H. El Mourabit, V. Doe. 2015. Title.' },
    { text: 'Supplemental material', skipped: true },
    { text: 'Figure S1. Other data.' }
  ];
  let result: Array<{ key: string; text: string }> = [];
  const code = ts.transpile(fn, { target: ts.ScriptTarget.ES2022 });
  const scan = runInNewContext(code + '\nextractBibliography', {
    bibliography, isReferencesHeading, isPostReferencesHeading,
    totalPages: 1, pdfDoc: { getPage: async () => ({ getViewport: () => ({}) }) },
    pageRichContentCache: new Map([[1, {}]]), document: { createElement() {} },
    buildTextLayer: () => ({ paragraphs }), extractStandaloneReferenceNumber: () => undefined,
    vscode: { postMessage: (msg: { bibliography: typeof result }) => { result = msg.bibliography; } }
  });
  await scan();
  assert.deepEqual(Array.from(result, r => r.key), ['lei-2022', 'lemoinne-2015']);
  assert.equal(result[1].text, paragraphs[2].text);
});

for (const [file, page] of [['test_1page.pdf', 1], ['jem_20232123.pdf', 2]] as const) {
  const path = join(import.meta.dirname, '..', 'pdf', file);
  test(file + ' 缩放不改变分段、原文、标题和 ID', { skip: !existsSync(path) && '缺少本地样本' }, async () => {
    const doc = await openPdf(path);
    try {
      const original = (await doc.layoutPage(page, 1)).paragraphs;
      for (const scale of [.75, 1.2, 1.35]) {
        const scaled = (await doc.layoutPage(page, scale)).paragraphs;
        assert.deepEqual(scaled.map(p => [p.id, p.text]), original.map(p => [p.id, p.text]));
        assert.equal(scaled[0].width, original[0].width * scale);
      }
      if (page === 2) {
        for (const prefix of ['scRNA-seq identified', 'Cd34-CreER labeled']) {
          const i = original.findIndex(p => p.text.startsWith(prefix));
          assert.equal(original[i]?.blockType, 'heading');
          assert.match(original[i + 1].text, /^We (aimed|performed)/);
        }
        const sox9Para = original.find(p => p.text.includes('Sox9'));
        assert.ok(sox9Para, '第 2 页应包含 Sox9 段落');
        assert.match(sox9Para.text, /\(Sox9<sup>\+<\/sup>\)\.$/);
      }
    } finally {
      await doc.close();
    }
  });
}

test('isMathArtifact 保留常规标点与统计符号，detectReflowFidelityIssues 识别乱码与未闭合括号', () => {
  assert.equal(isMathArtifact(').'), false);
  assert.equal(isMathArtifact('],'), false);
  assert.equal(isMathArtifact('—'), false);
  assert.equal(isMathArtifact('...'), false);
  assert.equal(isMathArtifact('±'), false);
  assert.equal(isMathArtifact('≤'), false);
  assert.equal(isMathArtifact('≥'), false);
  assert.equal(isMathArtifact('×'), false);
  assert.equal(isMathArtifact('\\alpha'), true);
  assert.equal(isMathArtifact('∑'), true);
  assert.equal(isMathArtifact('<='), true);

  const clean = detectReflowFidelityIssues([
    { text: 'First boundary paragraph without closing (paren' },
    { text: 'Complete middle paragraph (with balanced parens) and [1, 2].' },
    { text: 'Last boundary paragraph without opening paren).' }
  ]);
  assert.equal(clean.hasIssues, false);

  const broken = detectReflowFidelityIssues([
    { text: 'Normal lead paragraph.' },
    { text: 'Middle paragraph with missing closing (Sox9+ Among known markers.' },
    { text: 'Tail paragraph.' }
  ]);
  assert.equal(broken.hasIssues, true);
  assert.deepEqual(broken.reasons, ['unbalanced-brackets']);

  const garbled = detectReflowFidelityIssues([
    { text: 'Paragraph with missing glyph \uFFFD in formula.' }
  ]);
  assert.equal(garbled.hasIssues, true);
  assert.deepEqual(garbled.reasons, ['garbled']);
});

test('resolveTableRegions 不把含 preference 等子串的多行正文误判为表格截图', () => {
  const proseParas = [
    'lower performance on certain tasks without compromising labeler preference scores.',
    'Our models generalize to the preferences of held-out labelers that did not produce any training data.',
    'Public NLP datasets are not reflective of how our language models are used with human preference data.',
    'Overall, our results indicate that fine-tuning large language models using human preferences significantly improves behavior.',
  ].map((text, idx) => ({
    id: `p-${idx}`,
    x: 108,
    y: 80 + idx * 80,
    width: 396,
    height: 54,
    text,
    blockType: 'body',
  }));
  const matches = resolveTableRegions({ pageWidth: 612, pageHeight: 792, paragraphs: proseParas });
  assert.equal(matches.length, 0);
});

const instructGptPath = join(
  import.meta.dirname,
  '..',
  'pdf',
  'Training_language_models_to_follow_instructions_with_human_feedback.pdf'
);
test('InstructGPT 第 2~4 页：图注不吞正文、parskip 正常分段、± 不丢失且第 4 页不误截整页表格图', { skip: !existsSync(instructGptPath) && '缺少本地样本' }, async () => {
  const doc = await openPdf(instructGptPath);
  try {
    const p2 = (await doc.layoutPage(2, 1)).paragraphs.filter(p => !p.skipped && !p.lineMarker);
    const p2Fig = p2.find(p => p.text.startsWith('Figure 1:'));
    assert.equal(p2Fig?.blockType, 'figure-caption');
    assert.ok(p2Fig && p2Fig.text.length < 700, '第 2 页 Figure 1 图注不应吞并正文');
    const p2Body = p2.filter(p => p.blockType === 'body' && p.y > 320 && p.y < 690);
    assert.equal(p2Body.length, 4, '第 2 页 4 段 parskip 正文应独立分段');

    const p3 = (await doc.layoutPage(3, 1)).paragraphs.filter(p => !p.skipped && !p.lineMarker);
    assert.equal(p3.length, 6, '第 3 页应拆出 1 段 Figure 2 图注 + 5 段正文');
    assert.equal(p3[0].blockType, 'figure-caption');
    assert.ok(p3[0].text.startsWith('Figure 2:') && p3[0].text.length < 600);
    assert.ok(p3[2].text.includes('85 ± 3%') || p3[2].text.includes('85±3%'), '应保留 ± 符号');

    const p4All = (await doc.layoutPage(4, 1)).paragraphs;
    const p4 = p4All.filter(p => !p.skipped && !p.lineMarker);
    assert.equal(resolveTableRegions({ pageWidth: 612, pageHeight: 792, paragraphs: p4All }).length, 0, '第 4 页不应误触发表格截图');
    assert.equal(p4.filter(p => p.blockType === 'table').length, 0, '第 4 页含 ± 的正文行不应误判为 table');
    const nlpPara = p4.find(p => p.text.startsWith('Public NLP datasets'));
    assert.ok(nlpPara && /73\.4\s*±\s*2%/.test(nlpPara.text), '第 4 页应完整保留 73.4 ± 2% 在正文段落中');

    const p8All = (await doc.layoutPage(8, 1)).paragraphs;
    const p8SpeedUp = p8All.find(p => !p.skipped && p.text.startsWith('In order to speed up comparison collection'));
    assert.ok(p8SpeedUp && p8SpeedUp.text.includes('achieves much improved'), '第 8 页含行内组合数 \\binom{K}{2} 的正文不应被拆成多段');
    assert.equal(p8All.filter(p => p.blockType === 'heading' && p.text.trim().length <= 1).length, 0, '单字符数学符号 K/1/2 不应误判为标题');
    const p8Formula = p8All.find(p => p.blockType === 'formula' && p.text.includes('loss'));
    assert.ok(p8Formula && p8Formula.skipped, '第 8 页 loss(θ) 展示公式应标记为 formula 并跳过翻译');
    const p8Where = p8All.find(p => !p.skipped && p.text.startsWith('where r'));
    assert.ok(p8Where, '第 8 页公式下方 where 说明应独立为可翻译正文');
    const p8FormulaBoxes = resolveFormulaRegions({ pageWidth: 612, pageHeight: 792, paragraphs: p8All });
    assert.equal(p8FormulaBoxes.length, 1, '第 8 页应聚出 1 个 loss(θ) 高清公式截图框');

    const p9All = (await doc.layoutPage(9, 1)).paragraphs;
    const p9Visible = p9All.filter(p => !p.skipped && !p.lineMarker);
    assert.ok(p9Visible.some(p => p.text.startsWith('Reinforcement learning (RL).') && !p.text.includes('We also experiment')),
      '第 9 页 Reinforcement learning 段末带右引号不应与 We also experiment 粘连');
    assert.ok(p9Visible.some(p => p.text.startsWith('We also experiment') && p.text.endsWith('in RL training:')),
      '第 9 页 We also experiment 不应吞并公式第一行');
    assert.ok(p9Visible.some(p => p.text.startsWith('where π') && p.text.includes('learned RL policy') && p.text.includes('pretraining distribution')),
      '第 9 页 where π_φ^RL 说明段应完整无丢字');
    assert.ok(p9Visible.some(p => p.text.startsWith('Baselines.') && !p.text.includes('We additionally compare')),
      '第 9 页 Baselines 段末带上标脚注 6 不应与下一段粘连');
    const p9FormulaBoxes = resolveFormulaRegions({ pageWidth: 612, pageHeight: 792, paragraphs: p9All });
    assert.equal(p9FormulaBoxes.length, 1, '第 9 页多行 objective(φ) 公式应聚成 1 个高清公式截图框');
    assert.ok(p9FormulaBoxes[0].rect.y >= 410 && p9FormulaBoxes[0].rect.y + p9FormulaBoxes[0].rect.height <= 465,
      `第 9 页公式框下边界应严格止于 where 正文上方，实际 bottom=${p9FormulaBoxes[0].rect.y + p9FormulaBoxes[0].rect.height}`);
    assert.ok(p9FormulaBoxes[0].rect.x + p9FormulaBoxes[0].rect.width >= 500, '第 9 页公式框应包含右侧公式编号 (2)');

    const p10Visible = (await doc.layoutPage(10, 1)).paragraphs.filter(p => !p.skipped && !p.lineMarker);
    assert.equal(p10Visible.length, 11, '第 10 页应完整拆出 11 个段落与标题');
  } finally {
    await doc.close();
  }
});

test('isStandaloneFormula 精准识别独立公式并放行带行内变量的普通正文', () => {
  assert.equal(isStandaloneFormula('FPR = FP / (FP + TN)'), true);
  assert.equal(isStandaloneFormula('loss (θ) = − 1/K E<sub>(x,y)∼D</sub> [log(σ(r<sub>θ</sub>(x, y)))]'), true);
  assert.equal(isStandaloneFormula('(2)'), true);
  assert.equal(isStandaloneFormula('In this study, we set K = 9 and found P < 0.05 across 85 ± 3% of cases.'), false);
  assert.equal(isStandaloneFormula('Figure 2: A diagram illustrating loss = 0.5 in our method.'), false);
  assert.equal(isStandaloneFormula('2 Related work'), false);
});

const modelCardsPath = join(import.meta.dirname, '..', 'pdf', '1810.03993v2.pdf');
test('1810.03993v2 第 8 页：裁剪框屏蔽隐藏网格线、段落不被切碎且检出柱状图区域', { skip: !existsSync(modelCardsPath) && '缺少本地样本' }, async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  (globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjs;
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ textContent: '', dataset: {} as Record<string, string>, style: {} as Record<string, string> }),
  };
  const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(modelCardsPath)), useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(8);
    const vp = page.getViewport({ scale: 1 });
    const quiet = console.log;
    console.log = () => {};
    const rich = await getPageText(page, vp);
    const { paragraphs } = buildTextLayer({ innerHTML: '', appendChild() {} } as unknown as HTMLElement, rich, vp, { pageNumber: 8 });
    console.log = quiet;

    const phantomProseRules = paragraphs.filter(p => p.lineMarker === 'horizontal-rule' && p.y >= 200 && p.y <= 465);
    assert.equal(phantomProseRules.length, 0, '正文区 y=200..465 不应出现被裁剪掉的隐藏网格线');

    const pinnedAuc = paragraphs.find(p => !p.skipped && p.text.includes('Pinned AUC') && p.text.includes('distribution of other groups'));
    assert.ok(pinnedAuc, 'Pinned AUC 段落应完整合并而非被横线切碎');

    const figs = resolveFigureRegions({
      pageWidth: vp.width,
      pageHeight: vp.height,
      imageRects: rich.imageRects,
      vectorRects: rich.vectorRects,
      figureFrames: rich.figureFrames,
      paragraphs,
    });
    assert.equal(figs.length, 1, '应检出第 8 页底部 Quantitative Analyses 柱状图区域');
    assert.ok(figs[0].y >= 460 && figs[0].height >= 130 && figs[0].width >= 400);
  } finally {
    await task.destroy();
  }
});
