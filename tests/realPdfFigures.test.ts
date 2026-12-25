/**
 * 真实论文 PDF（Elsevier Current Opinion in Genetics & Development — circRNAs in Cancer）
 * 第 1~3、6 页无头回归测试：验证空心图框识别、页眉 Logo 过滤、非首页 title/authors/Figure N
 * 误判修复、图内文字不漏出、全宽图注分栏、第 3 页正文角色分类以及第 6 页 Table 1 区域检测。
 *
 * 当测试样本 PDF 不存在时整组跳过，避免 CI 无本地样本目录时误报。
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = join(import.meta.dirname, '..');
const PDF_REL =
  'pdf/.vscode/circRNAs in Cancer (Patop, Ines Lucia Kadener, Sebastian) (Z-Library) (1).pdf';
const PDF_PATH = [join(ROOT, PDF_REL), join(ROOT, '../..', PDF_REL)].find((p) => existsSync(p));
const skip = !PDF_PATH;

function makeFakeContainer(): HTMLElement {
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({
      textContent: '',
      innerHTML: '',
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      className: '',
      appendChild() {},
      setAttribute() {},
      addEventListener() {},
    }),
  };
  return { innerHTML: '', appendChild() {} } as unknown as HTMLElement;
}

describe('真实 Elsevier PDF 第 1~4、6 页图表与排版回归', { skip }, () => {
  let doc: any;
  let task: any;
  let getPageText: typeof import('../src/webviews/pdfViewer/pdfRenderer.ts').getPageText;
  let buildTextLayer: typeof import('../src/webviews/pdfViewer/textLayer.ts').buildTextLayer;
  let resolveFigureRegions: typeof import('../src/webviews/pdfViewer/figureRegions.ts').resolveFigureRegions;
  let resolveTableRegions: typeof import('../src/webviews/pdfViewer/tableRegions.ts').resolveTableRegions;
  let extractTableCitationHotspots: typeof import('../src/webviews/pdfViewer/tableRegions.ts').extractTableCitationHotspots;
  let markTableReplacedHorizontalRules: typeof import('../src/webviews/pdfViewer/tableRegions.ts').markTableReplacedHorizontalRules;
  let classifyParagraphs: typeof import('../src/webviews/sidePanel/textProcessing.ts').classifyParagraphs;
  let pdfjsLibRef: any;

  before(async () => {
    const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
    pdfjsLibRef = pdfjs;
    (globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjs;
    ({ getPageText } = await import('../src/webviews/pdfViewer/pdfRenderer.ts'));
    ({ buildTextLayer } = await import('../src/webviews/pdfViewer/textLayer.ts'));
    ({ resolveFigureRegions } = await import('../src/webviews/pdfViewer/figureRegions.ts'));
    ({ resolveTableRegions, extractTableCitationHotspots, markTableReplacedHorizontalRules } = await import('../src/webviews/pdfViewer/tableRegions.ts'));
    ({ classifyParagraphs } = await import('../src/webviews/sidePanel/textProcessing.ts'));

    const data = new Uint8Array(await readFile(PDF_PATH!));
    task = pdfjs.getDocument({ data, useSystemFonts: false, verbosity: 0 });
    doc = await task.promise;
  });

  after(async () => {
    if (task) await task.destroy();
  });

  async function runPage(pageNumber: number) {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const quiet = console.log;
    console.log = () => {};
    try {
      const rich = await getPageText(page, viewport);
      const { paragraphs } = buildTextLayer(makeFakeContainer(), rich, viewport, { pageNumber });
      const regions = resolveFigureRegions({
        pageWidth: viewport.width,
        pageHeight: viewport.height,
        imageRects: rich.imageRects,
        vectorRects: rich.vectorRects,
        figureFrames: rich.figureFrames,
        paragraphs,
      });
      return { viewport, rich, paragraphs, regions };
    } finally {
      console.log = quiet;
    }
  }

  test('第 1 页：不提取右上角出版商 Logo 为 figure，且左侧灰色 Metadata 栏不被当成 figureFrame', async () => {
    const { rich, regions } = await runPage(1);
    assert.equal(rich.figureFrames.length, 0);
    assert.equal(regions.length, 0);
  });

  test('第 2 页：识别完整 Figure 1 外框，保留 Figure 1 标题且图内文本不误判为 title / authors', async () => {
    const { rich, paragraphs, regions } = await runPage(2);
    assert.equal(rich.figureFrames.length, 1);
    assert.equal(regions.length, 1);

    const fig1 = regions[0];
    assert.ok(fig1.width >= 480, `Figure 1 width=${fig1.width} 应 >= 480`);
    assert.ok(fig1.height >= 135, `Figure 1 height=${fig1.height} 应 >= 135`);
    assert.ok(fig1.y >= 95 && fig1.y <= 115, `Figure 1 y=${fig1.y} 应在 95..115`);

    const fig1Title = paragraphs.find((p) => p.text.trim() === 'Figure 1');
    assert.ok(fig1Title, '应保留 Figure 1 标题段落');
    assert.equal(fig1Title!.blockType, 'figure-caption');
    assert.ok(!fig1Title!.skipped, 'Figure 1 标题不得被跳过');

    const panelLabels = paragraphs.find((p) => p.text.includes('(a)') && p.text.includes('(b)'));
    assert.ok(panelLabels, '应存在图内子图标记段落');
    assert.notEqual(panelLabels!.blockType, 'title');

    const journalCorner = paragraphs.find((p) =>
      p.text.includes('Current Opinion in Genetics & Development')
    );
    assert.ok(journalCorner, '应存在图角期刊名段落');
    assert.notEqual(journalCorner!.blockType, 'authors');

    const fig1Caption = paragraphs.find((p) =>
      p.text.includes('General mechanism of circRNA biogenesis')
    );
    assert.ok(fig1Caption, '应存在 Figure 1 全宽图注段落');
    assert.equal(fig1Caption!.section, 'full', '第 2 页全宽图注应输出 section="full" 而非 "left"');
  });

  test('第 3 页：识别完整 Figure 2 外框，保留 Figure 2 标题，且跳过图内文字后 4 段正文全判为 body', async () => {
    const { viewport, rich, paragraphs, regions } = await runPage(3);
    assert.equal(rich.figureFrames.length, 1);
    assert.equal(regions.length, 1);

    const fig2 = regions[0];
    assert.ok(fig2.width >= 480, `Figure 2 width=${fig2.width} 应 >= 480`);
    assert.ok(fig2.height >= 160, `Figure 2 height=${fig2.height} 应 >= 160`);
    assert.ok(fig2.y >= 95 && fig2.y <= 115, `Figure 2 y=${fig2.y} 应在 95..115`);

    const fig2Title = paragraphs.find((p) => p.text.trim() === 'Figure 2');
    assert.ok(fig2Title, '应保留 Figure 2 标题段落');
    assert.equal(fig2Title!.blockType, 'figure-caption');
    assert.ok(!fig2Title!.skipped, 'Figure 2 标题不得被跳过');

    const panelLabels = paragraphs.find((p) => p.text.includes('(a)') && p.text.includes('(b)'));
    assert.ok(panelLabels);
    assert.notEqual(panelLabels!.blockType, 'title');
    assert.notEqual(panelLabels!.blockType, 'authors');

    const functionLabel = paragraphs.find((p) => p.text.trim() === 'FUNCTION');
    assert.ok(functionLabel);
    assert.notEqual(functionLabel!.blockType, 'title');
    assert.notEqual(functionLabel!.blockType, 'authors');

    // 模拟 injectFigureImageSnapshots 跳过图内覆盖比例 >= 0.55 的标注文本
    const capRe = /^(?:fig(?:ure)?\.?|extended\s+data\s+fig(?:ure)?\.?|supplementary\s+fig(?:ure)?\.?|table|图|表)\s*[sS]?\d+/i;
    const pad = 4;
    const rect = {
      x: Math.max(0, fig2.x - pad),
      y: Math.max(0, fig2.y - pad),
      width: Math.min(viewport.width, fig2.x + fig2.width + pad) - Math.max(0, fig2.x - pad),
      height: Math.min(viewport.height, fig2.y + fig2.height + pad) - Math.max(0, fig2.y - pad),
    };
    for (const p of paragraphs) {
      if (p.lineMarker || p.blockType === 'figure-caption') continue;
      const clean = p.text.replace(/<[^>]+>/g, '').trim();
      if (!clean || capRe.test(clean)) continue;
      const x1 = Math.max(p.x, rect.x);
      const y1 = Math.max(p.y, rect.y);
      const x2 = Math.min(p.x + p.width, rect.x + rect.width);
      const y2 = Math.min(p.y + p.height, rect.y + rect.height);
      const overlap =
        x2 > x1 && y2 > y1
          ? ((x2 - x1) * (y2 - y1)) / Math.max(1, p.width * p.height)
          : 0;
      if (overlap >= 0.55) {
        p.skipped = true;
        p.skipReason = 'figure-image-replaced';
      }
    }

    const roles = classifyParagraphs(paragraphs);
    const bodyMarkers = [
      'miRNA-binding sites',
      'Another circRNA, circFOXO3',
      'associated with an increase',
      'Two studies suggest roles for circHIPK3',
    ];
    for (const marker of bodyMarkers) {
      const idx = paragraphs.findIndex((p) => p.text.includes(marker));
      assert.ok(idx >= 0, `应找到第 3 页正文段落: ${marker}`);
      assert.equal(roles[idx], 'body', `第 3 页正文段落 "${marker}" 应判为 body 而非 ${roles[idx]}`);
    }
  });

  test('第 4 页：段落首句零丢失、紧凑双栏词间空格完整还原、复合词连字符保留', async () => {
    const { paragraphs } = await runPage(4);

    const heading = paragraphs.find((p) => p.text.includes('Upregulation of the levels'));
    assert.ok(heading, '应找到 Upregulation 小节标题');
    assert.ok(heading!.text.includes('pro-proliferation'), `标题应保留 pro-proliferation 连字符: ${heading!.text}`);

    const p4 = paragraphs.find((p) => p.text.includes('A third potential way'));
    assert.ok(p4, '应找到第 4 页 p-4 段落');
    const p4Sents = (p4!.sentences ?? []).map((s) => s.text).join(' ');
    for (const expected of [
      'A third potential way',
      'Figure 2c',
      'Although less intuitive',
      'this type of mechanism has been proposed for a handful of',
      'pro-tumorigenic',
      'disproportionate',
    ]) {
      assert.ok(p4!.text.includes(expected), `p-4 text 应包含 "${expected}"`);
      assert.ok(p4Sents.includes(expected), `p-4 sentences 应包含 "${expected}"`);
    }
    assert.ok(!p4!.text.includes('Althoughless'), 'p-4 不应出现粘连词 Althoughless');
    assert.ok(!p4!.text.includes('thistypeofmechanism'), 'p-4 不应出现粘连词 thistypeofmechanism');
    assert.ok(!p4!.text.includes('protumorigenic'), 'p-4 不应丢失 pro-tumorigenic 连字符');

    const p5 = paragraphs.find((p) => p.text.includes('In addition, two different studies'));
    assert.ok(p5, '应找到第 4 页 p-5 段落');
    const p5Sents = (p5!.sentences ?? []).map((s) => s.text).join(' ');
    for (const expected of [
      'In addition, two different studies',
      'circMYLK and circTCF25 in',
      'In both cases',
    ]) {
      assert.ok(p5!.text.includes(expected), `p-5 text 应包含 "${expected}"`);
      assert.ok(p5Sents.includes(expected), `p-5 sentences 应包含 "${expected}"`);
    }
    assert.ok(!p5!.text.includes('circMYLKandcircTCF25in'), 'p-5 不应出现粘连词 circMYLKandcircTCF25in');

    const p9 = paragraphs.find((p) => p.text.includes('Technical problems') ? false : p.text.includes('overlooked'));
    assert.ok(p9, '应找到第 4 页 p-9 段落');
    assert.ok(
      p9!.text.includes('are usually overlooked and that are particularly relevant to'),
      `p-9 词间空格应完整还原: ${p9!.text}`
    );

    const p10 = paragraphs.find((p) => p.text.includes('qPCR'));
    assert.ok(p10, '应找到第 4 页 p-10 段落');
    assert.ok(
      p10!.text.includes('qPCR does not guarantee the existence of a circular RNA'),
      `p-10 词间空格应完整还原: ${p10!.text}`
    );

    // 整页所有非跳过段落：sentences 非空白字符覆盖率 >= 99%（零整句丢失）
    const activeParas = paragraphs.filter((p) => !p.skipped && !p.lineMarker);
    assert.ok(activeParas.length >= 8, `第 4 页有效段落数应 >= 8，实际=${activeParas.length}`);
    for (const p of activeParas) {
      const noWsText = p.text.replace(/\s+/g, '');
      const noWsSents = (p.sentences ?? []).map((s) => s.text).join('').replace(/\s+/g, '');
      assert.ok(
        noWsSents.length >= noWsText.length * 0.99,
        `段落 ${p.id} sentences 覆盖不足 (${noWsSents.length}/${noWsText.length}): ${p.text.slice(0, 80)}`
      );
    }
  });

  test('第 6 页：Table 1 不被误标为 reference，且表格区域检测命中整幅 Table 1 区域', async () => {
    const { viewport, rich, paragraphs } = await runPage(6);

    const table1Title = paragraphs.find((p) => p.text.trim() === 'Table 1');
    assert.ok(table1Title, '应保留 Table 1 标题段落');
    assert.notEqual(table1Title!.blockType, 'reference');

    const tableSubtitle = paragraphs.find((p) =>
      p.text.includes('Name and genome location of circRNAs')
    );
    assert.ok(tableSubtitle, '应找到 Table 1 副标题段落');
    assert.notEqual(tableSubtitle!.blockType, 'reference');

    const tableBodyParas = paragraphs.filter(
      (p) =>
        p.text.includes('CircRNA name given in paper') ||
        p.text.includes('Gene symbol') ||
        p.text.includes('Cdr1AS')
    );
    assert.ok(tableBodyParas.length >= 1, '应存在 Table 1 表体段落');
    for (const tp of tableBodyParas) {
      assert.notEqual(tp.blockType, 'reference', `Table 1 表体不得标为 reference: ${tp.text.slice(0, 40)}`);
    }

    const tableMatches = resolveTableRegions({
      pageWidth: viewport.width,
      pageHeight: viewport.height,
      paragraphs,
      horizontalRules: rich.horizontalRules,
      vectorRects: rich.vectorRects,
    });
    assert.equal(tableMatches.length, 1, '第 6 页应精确命中 1 个 Table 1 区域');

    const t1 = tableMatches[0];
    assert.ok(t1.rect.width >= 450, `Table 1 width=${t1.rect.width} 应 >= 450`);
    assert.ok(t1.rect.y <= 92 && t1.rect.y >= 75, `Table 1 y=${t1.rect.y} 应在 75..92`);
    assert.ok(
      t1.rect.y + t1.rect.height >= 285 && t1.rect.y + t1.rect.height <= 305,
      `Table 1 y2=${t1.rect.y + t1.rect.height} 应在 285..305`
    );

    const replacedTexts = t1.replaceParagraphIndices.map((idx) => paragraphs[idx].text);
    assert.ok(
      !replacedTexts.some((t) => t.trim() === 'Table 1'),
      'Table 1 标题应保留在替换列表之外以便翻译'
    );
    assert.ok(
      replacedTexts.some((t) => t.includes('Name and genome location')),
      'Table 1 副标题应由表格截图替代'
    );
    assert.ok(
      replacedTexts.some((t) => t.includes('CircRNA name given in paper')) &&
        replacedTexts.some((t) => t.includes('Gene symbol')),
      'Table 1 左右表体段落均应标记为待替换'
    );

    // 1) 第 6 页参考文献 8.~16. 的 sentences[0] 均应完整保留编号前缀
    for (let num = 8; num <= 16; num++) {
      const prefix = `${num}. `;
      const refPara = paragraphs.find((p) => !p.skipped && p.text.trim().startsWith(prefix));
      assert.ok(refPara, `第 6 页应找到以 "${prefix}" 开头的参考文献段落`);
      assert.ok(
        refPara!.sentences && refPara!.sentences.length >= 1,
        `参考文献 ${num}. 应至少有 1 个切分句子`
      );
      assert.ok(
        refPara!.sentences![0].text.trim().startsWith(prefix),
        `参考文献 ${num}. 的 sentences[0] 应保留编号前缀，实际="${refPara!.sentences![0].text}"`
      );
    }

    // 2) Table 1 内应提取出全部 13 个引用热点且归一化坐标在 [0..1] 内
    const viewportItems = rich.items
      .filter((it: any) => it.str)
      .map((it: any) => {
        const tx = pdfjsLibRef.Util.transform(viewport.transform, it.transform);
        return {
          str: it.str,
          x: tx[4],
          y: tx[5],
          width: it.width * viewport.scale,
          height: it.height * viewport.scale,
        };
      });
    const hotspots = extractTableCitationHotspots({
      tableRect: t1.rect,
      items: viewportItems,
    });
    assert.equal(hotspots.length, 13, `Table 1 应提取出 13 个引用热点，实际=${hotspots.length}`);
    const expectedKeys = ['38', '40', '41', '42', '29', '31', '34', '33', '35', '36', '37', '23', '1'];
    assert.deepEqual(
      hotspots.map((h) => h.key),
      expectedKeys,
      'Table 1 提取的引用主 key 列表应与表格行一致'
    );
    const splitLast = hotspots[hotspots.length - 1];
    assert.deepEqual(splitLast.keys, ['1', '13', '14'], '拆分的 [1,13,14] 应合并并解析出全部 3 个 key');
    for (const h of hotspots) {
      assert.ok(h.x >= 0 && h.x <= 1, `hotspot ${h.label} x=${h.x} 应在 [0..1]`);
      assert.ok(h.y >= 0 && h.y <= 1, `hotspot ${h.label} y=${h.y} 应在 [0..1]`);
      assert.ok(h.width > 0 && h.x + h.width <= 1, `hotspot ${h.label} width=${h.width} 应在 (0..1]`);
      assert.ok(h.height > 0 && h.y + h.height <= 1, `hotspot ${h.label} height=${h.height} 应在 (0..1]`);
    }

    // 3) 参考文献/表格主导页上，10pt 普通正文续行与致谢段落不得被误判为 bold
    const bodyContinuation = paragraphs.find((p) => p.text.includes('for early screening of certain types'));
    assert.ok(bodyContinuation, '应找到第 6 页左侧正文续行');
    assert.equal(bodyContinuation!.blockType, 'body', '小写开头正文续行不得判为 heading');
    assert.ok(!bodyContinuation!.bold, '正文续行不得被误判为 bold=true');

    const conflictBody = paragraphs.find((p) => p.text.trim() === 'There is no conflict of interest.');
    assert.ok(conflictBody, '应找到第 6 页 Conflict of interest 正文');
    assert.equal(conflictBody!.blockType, 'body');
    assert.ok(!conflictBody!.bold, 'Conflict of interest 正文不得被误判为 bold=true');

    const ackPara = paragraphs.find((p) => p.text.includes('We thank the EC (circTrain ITN Network)'));
    assert.ok(ackPara, '应找到第 6 页致谢段落');
    assert.equal(ackPara!.blockType, 'body');
    assert.ok(!ackPara!.bold, '致谢正文段落不得被误判为 bold=true');

    // 4) 真实章节标题保持识别为 heading（即使正文字体在全页占比 < 6%）
    for (const headingText of [
      'Conflict of interest statement',
      'Acknowledgements',
      'References and recommended reading',
    ]) {
      const heading = paragraphs.find((p) => p.text.trim() === headingText);
      assert.ok(heading, `应找到第 6 页标题: ${headingText}`);
      assert.equal(heading!.blockType, 'heading', `${headingText} 应判为 heading`);
      assert.ok(heading!.bold, `${headingText} 应识别为 bold`);
    }

    // 5) 表格范围内的 horizontal-rule 被替换为表格截图后标记跳过，页脚横线不受影响
    const ruleProbe = paragraphs
      .filter((p) => p.lineMarker === 'horizontal-rule')
      .map((p) => ({ ...p }));
    const markedRules = markTableReplacedHorizontalRules(ruleProbe, t1.rect);
    assert.equal(markedRules, 2, 'Table 1 顶部/底部两条横线应标记跳过');
    const insideRules = ruleProbe.filter((p) => p.skipReason === 'table-image-replaced');
    assert.equal(insideRules.length, 2);
    for (const rule of insideRules) {
      assert.equal(rule.skipped, true);
      assert.ok(
        rule.y >= t1.rect.y - 4 && rule.y <= t1.rect.y + t1.rect.height + 4,
        `被标记的横线 y=${rule.y} 应落在 Table 1 垂直范围内`
      );
    }
    const footerRule = ruleProbe.find((p) => p.y > t1.rect.y + t1.rect.height + 20);
    assert.ok(footerRule, '应保留页脚分割线');
    assert.notEqual(footerRule!.skipReason, 'table-image-replaced', '表格外页脚分割线不得被标记跳过');
  });

  test('第 1~5 页真实小节标题保持 heading，不因字体守卫误伤', async () => {
    const expected: Record<number, string[]> = {
      1: ['General features of circRNAs'],
      2: ['De novo generation of a cancer-promoting circRNA', 'Downregulation (dilution) of an anti-proliferation circRNA'],
      4: ['Upregulation of the levels of a pro-proliferation circRNA', 'Technical problems in circRNA research'],
      5: ['circRNA quantification', 'Manipulating circRNA levels', 'Future prospects'],
    };
    for (const [pageStr, headings] of Object.entries(expected)) {
      const { paragraphs } = await runPage(Number(pageStr));
      for (const headingText of headings) {
        const heading = paragraphs.find((p) => p.text.trim() === headingText);
        assert.ok(heading, `第 ${pageStr} 页应找到标题: ${headingText}`);
        assert.equal(heading!.blockType, 'heading', `第 ${pageStr} 页标题应判为 heading: ${headingText}`);
        assert.ok(heading!.bold, `第 ${pageStr} 页标题应识别为 bold: ${headingText}`);
      }
    }
  });
});

describe('extractTableCitationHotspots 规则单测', () => {
  test('支持单个、范围、跨 item 拆分引用合并，忽略非引用方括号并做 [0..1] 钳制', async () => {
    const { extractTableCitationHotspots } = await import('../src/webviews/pdfViewer/tableRegions.ts');
    const hotspots = extractTableCitationHotspots({
      tableRect: { x: 100, y: 100, width: 400, height: 200 },
      items: [
        { str: '[38]', x: 450, y: 130, width: 20, height: 8 },
        { str: '[23,26–28]', x: 450, y: 150, width: 40, height: 8 },
        { str: '[1,13', x: 450, y: 170, width: 16, height: 8 },
        { str: '\u000f\u000f', x: 466, y: 167, width: 6, height: 5 },
        { str: ',14]', x: 472, y: 170, width: 14, height: 8 },
        { str: '[CI 95%]', x: 200, y: 130, width: 30, height: 8 },
        { str: '[12.5]', x: 250, y: 130, width: 25, height: 8 },
        { str: '[99]', x: 490, y: 298, width: 20, height: 10 },
      ],
    });
    assert.equal(hotspots.length, 4);
    assert.deepEqual(hotspots.map((h) => h.key), ['38', '23', '1', '99']);
    assert.deepEqual(hotspots[1].keys, ['23', '26', '27', '28']);
    assert.deepEqual(hotspots[2].keys, ['1', '13', '14']);
    for (const h of hotspots) {
      assert.ok(h.x >= 0 && h.x <= 1 && h.width > 0 && h.x + h.width <= 1);
      assert.ok(h.y >= 0 && h.y <= 1 && h.height > 0 && h.y + h.height <= 1);
    }
  });
});

describe('resolveTableRegions 规则边界单测', () => {
  test('即使表体被合并为 1 个段落，Table N + 成对横线仍能识别表格区域并排除后续参考文献', async () => {
    const { resolveTableRegions } = await import('../src/webviews/pdfViewer/tableRegions.ts');
    const matches = resolveTableRegions({
      pageWidth: 600,
      pageHeight: 800,
      horizontalRules: [
        { id: 'r1', x1: 50, x2: 550, y: 100, thickness: 1 },
        { id: 'r2', x1: 50, x2: 550, y: 120, thickness: 1 },
        { id: 'r3', x1: 50, x2: 550, y: 260, thickness: 1 },
        { id: 'footer', x1: 50, x2: 550, y: 750, thickness: 1 },
      ],
      paragraphs: [
        { id: 'p0', x: 50, y: 88, width: 40, height: 10, text: 'Table 1', blockType: 'figure-caption' },
        { id: 'p1', x: 50, y: 106, width: 220, height: 10, text: 'Summary of candidates', blockType: 'body' },
        { id: 'p2', x: 50, y: 126, width: 490, height: 125, text: 'Name Alias Gene Position Ref row1 row2 row3', blockType: 'body' },
        { id: 'p3', x: 50, y: 310, width: 240, height: 30, text: '1. Memczak S et al.: Nature 2013.', blockType: 'reference' },
      ],
    });
    assert.equal(matches.length, 1);
    assert.ok(matches[0].rect.width >= 500);
    assert.ok(matches[0].rect.y <= 96);
    assert.ok(matches[0].rect.y + matches[0].rect.height >= 260 && matches[0].rect.y + matches[0].rect.height < 300);
    assert.deepEqual(matches[0].replaceParagraphIndices, [1, 2]);
  });
});
