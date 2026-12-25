/**
 * 真实论文 PDF（Elsevier Current Opinion in Genetics & Development — circRNAs in Cancer）
 * 第 1~3 页无头回归测试：验证空心图框识别、页眉 Logo 过滤、非首页 title/authors/Figure N
 * 误判修复以及图内文字不漏出。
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

describe('真实 Elsevier PDF 第 1~3 页图表与排版回归', { skip }, () => {
  let doc: any;
  let task: any;
  let getPageText: typeof import('../src/webviews/pdfViewer/pdfRenderer.ts').getPageText;
  let buildTextLayer: typeof import('../src/webviews/pdfViewer/textLayer.ts').buildTextLayer;
  let resolveFigureRegions: typeof import('../src/webviews/pdfViewer/figureRegions.ts').resolveFigureRegions;

  before(async () => {
    const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
    (globalThis as { pdfjsLib?: unknown }).pdfjsLib = pdfjs;
    ({ getPageText } = await import('../src/webviews/pdfViewer/pdfRenderer.ts'));
    ({ buildTextLayer } = await import('../src/webviews/pdfViewer/textLayer.ts'));
    ({ resolveFigureRegions } = await import('../src/webviews/pdfViewer/figureRegions.ts'));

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
  });

  test('第 3 页：识别完整 Figure 2 外框，保留 Figure 2 标题且图内文本不误判为 title / authors', async () => {
    const { rich, paragraphs, regions } = await runPage(3);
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
  });
});
