/**
 * 图表区域解析纯逻辑测试：覆盖带外框混合图、无外框多子图拼图、纯矢量图、
 * 单张整图位图，以及整页边框 / 正文提示框 / 三线表等防误裁边界。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
if (!(globalThis as { pdfjsLib?: unknown }).pdfjsLib) {
  (globalThis as { pdfjsLib?: unknown }).pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
}

const { resolveFigureRegions } = await import('../src/webviews/pdfViewer/figureRegions.ts');
const { deriveHollowRectFrameBox, extractPageGeometry } = await import('../src/webviews/pdfViewer/pdfRenderer.ts');

const PAGE_W = 612;
const PAGE_H = 792;

const LONG_BODY =
  'This is a regular body paragraph with enough narrative prose to be treated as running text rather than a label, axis tick, or figure caption.';

function bodyPara(x: number, y: number, width: number, height: number, text = LONG_BODY) {
  return { x, y, width, height, text, blockType: 'body' };
}

function captionPara(x: number, y: number, width: number, height: number, text: string) {
  return { x, y, width, height, text, blockType: 'figure-caption' };
}

describe('resolveFigureRegions', () => {
  test('带外框混合图：吸附完整外框，不退回局部小位图', () => {
    const frame = { x: 50, y: 120, width: 500, height: 320 };
    const imageRects = [{ x: 220, y: 180, width: 110, height: 120 }];
    const vectorRects = [
      { x: 60, y: 140, width: 120, height: 100 },
      { x: 200, y: 150, width: 130, height: 30 },
      { x: 400, y: 180, width: 120, height: 100 },
      { x: 80, y: 300, width: 100, height: 60 },
    ];
    const paragraphs = [
      captionPara(50, 90, 80, 16, 'Figure 1'),
      { x: 62, y: 144, width: 18, height: 14, text: '(a)', blockType: 'body' },
      { x: 222, y: 184, width: 18, height: 14, text: '(b)', blockType: 'body' },
      { x: 402, y: 184, width: 18, height: 14, text: '(c)', blockType: 'body' },
      { x: 470, y: 410, width: 70, height: 12, text: 'Current Opinion in Genetics & Development', blockType: 'header' },
      captionPara(
        50,
        450,
        500,
        40,
        'Figure 1. Overview of the regulatory landscape across panels (a), (b) and (c).'
      ),
      bodyPara(50, 520, 500, 120),
    ];

    const regions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects,
      vectorRects,
      figureFrames: [frame],
      paragraphs,
    });

    assert.equal(regions.length, 1);
    assert.deepEqual(regions[0], frame);
  });

  test('无外框多子图拼图：3 个间距 30px 的子图合并为 1 个完整图框', () => {
    const imageRects = [
      { x: 50, y: 100, width: 150, height: 150 },
      { x: 230, y: 100, width: 150, height: 150 },
      { x: 410, y: 100, width: 150, height: 150 },
    ];
    const vectorRects = [
      { x: 60, y: 110, width: 40, height: 16 },
      { x: 240, y: 110, width: 40, height: 16 },
      { x: 420, y: 110, width: 40, height: 16 },
    ];
    const paragraphs = [
      bodyPara(50, 400, 500, 120),
      captionPara(50, 290, 500, 30, 'Figure 3. Three-panel comparison across conditions.'),
    ];

    const regions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects,
      vectorRects,
      figureFrames: [],
      paragraphs,
    });

    assert.equal(regions.length, 1);
    assert.deepEqual(regions[0], { x: 50, y: 100, width: 510, height: 150 });
  });

  test('纯矢量图：无位图时基于矢量簇与 Figure 图注锚点识别完整区域', () => {
    const vectorRects = [
      { x: 60, y: 120, width: 80, height: 50 },
      { x: 160, y: 120, width: 80, height: 50 },
      { x: 260, y: 120, width: 80, height: 50 },
      { x: 360, y: 120, width: 80, height: 50 },
      { x: 60, y: 180, width: 80, height: 50 },
      { x: 160, y: 180, width: 80, height: 50 },
      { x: 260, y: 180, width: 80, height: 50 },
      { x: 360, y: 180, width: 80, height: 50 },
    ];
    const paragraphs = [
      captionPara(60, 300, 380, 20, 'Figure 2. Vector plot of expression levels across samples.'),
      bodyPara(60, 380, 480, 120),
    ];

    const regions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects: [],
      vectorRects,
      figureFrames: [],
      paragraphs,
    });

    assert.equal(regions.length, 1);
    assert.deepEqual(regions[0], { x: 60, y: 120, width: 380, height: 110 });
  });

  test('单张整图位图：原样精准输出', () => {
    const image = { x: 100, y: 150, width: 300, height: 220 };
    const paragraphs = [
      captionPara(100, 390, 300, 24, 'Figure 4. Single raster figure.'),
      bodyPara(100, 460, 420, 120),
    ];

    const regions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects: [image],
      vectorRects: [],
      figureFrames: [],
      paragraphs,
    });

    assert.equal(regions.length, 1);
    assert.deepEqual(regions[0], image);
  });

  test('防误裁：整页装饰边框不得识别为 Figure', () => {
    const regions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects: [],
      vectorRects: [
        { x: 8, y: 8, width: 30, height: 30 },
        { x: 574, y: 754, width: 30, height: 30 },
      ],
      figureFrames: [{ x: 5, y: 5, width: 602, height: 782 }],
      paragraphs: [bodyPara(60, 120, 480, 120)],
    });

    assert.deepEqual(regions, []);
  });

  test('防误裁：包含常规长正文段落的提示框不得识别为 Figure', () => {
    const frame = { x: 50, y: 100, width: 400, height: 200 };
    const body = bodyPara(60, 110, 380, 180);
    const vectorRects = [
      { x: 60, y: 110, width: 40, height: 40 },
      { x: 110, y: 110, width: 40, height: 40 },
      { x: 160, y: 110, width: 40, height: 40 },
      { x: 60, y: 200, width: 40, height: 40 },
      { x: 110, y: 200, width: 40, height: 40 },
      { x: 160, y: 200, width: 40, height: 40 },
    ];
    const paragraphs = [
      captionPara(50, 60, 80, 16, 'Figure 3'),
      body,
      bodyPara(50, 420, 500, 120),
    ];

    const regions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects: [],
      vectorRects,
      figureFrames: [frame],
      paragraphs,
    });

    assert.deepEqual(regions, []);
  });

  test('图内无句号的分散标签合并为多行段落时不误判为正文', () => {
    const frame = { x: 63, y: 104, width: 492, height: 169 };
    const paragraphs = [
      captionPara(60, 88, 80, 16, 'Figure 2'),
      {
        x: 81,
        y: 125,
        width: 436,
        height: 48.5,
        text: 'ONCO miRNA PRO-ONCOGENIC circRNA with circRNA with DEREGULATION FUNCTION 11 2 3 4 ANTI-ONCO oncogenic protein degradation pathway',
        blockType: 'body',
      },
      bodyPara(60, 393, 240, 200),
    ];

    const regions = resolveFigureRegions({
      pageWidth: 612,
      pageHeight: 793,
      imageRects: [],
      vectorRects: [{ x: 70, y: 115, width: 120, height: 100 }],
      figureFrames: [frame],
      paragraphs,
    });

    assert.deepEqual(regions, [frame]);
  });

  test('防误裁：无 Figure 锚点且紧邻 Table 1 的矢量框不得识别为 Figure', () => {
    const frame = { x: 50, y: 120, width: 400, height: 180 };
    const vectorRects = [
      { x: 60, y: 130, width: 60, height: 30 },
      { x: 140, y: 130, width: 60, height: 30 },
      { x: 220, y: 130, width: 60, height: 30 },
      { x: 60, y: 190, width: 60, height: 30 },
      { x: 140, y: 190, width: 60, height: 30 },
      { x: 220, y: 190, width: 60, height: 30 },
    ];
    const paragraphs = [
      {
        x: 50,
        y: 80,
        width: 300,
        height: 18,
        text: 'Table 1. Demographic characteristics of the study cohort.',
        blockType: 'table',
      },
      bodyPara(50, 360, 500, 120),
    ];

    const regions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects: [],
      vectorRects,
      figureFrames: [frame],
      paragraphs,
    });

    assert.deepEqual(regions, []);
  });

  test('空心填充边框（双矩形 fill 路径）识别为 figureFrames，单实心底色框不被误判', async () => {
    // 1) Pure helper: hollow concentric frame (outer 56.1..548.6 x 104.2..246.1, inner inset 0.5px, with 0.3px corner joins)
    const hollowLines = [
      // inner rectangle
      { x1: 56.6, y1: 104.7, x2: 548.1, y2: 104.7 },
      { x1: 548.1, y1: 104.7, x2: 548.1, y2: 245.6 },
      { x1: 548.1, y1: 245.6, x2: 56.6, y2: 245.6 },
      { x1: 56.6, y1: 245.6, x2: 56.6, y2: 104.7 },
      // tiny sub-0.5px join segments
      { x1: 548.1, y1: 245.6, x2: 548.4, y2: 245.6 },
      { x1: 548.4, y1: 245.6, x2: 548.6, y2: 245.8 },
      // outer rectangle
      { x1: 56.1, y1: 104.2, x2: 548.6, y2: 104.2 },
      { x1: 548.6, y1: 104.2, x2: 548.6, y2: 246.1 },
      { x1: 548.6, y1: 246.1, x2: 56.1, y2: 246.1 },
      { x1: 56.1, y1: 246.1, x2: 56.1, y2: 104.2 },
    ];
    const hollowBox = deriveHollowRectFrameBox(hollowLines);
    assert.ok(hollowBox, '应识别空心双矩形框');
    assert.ok(Math.abs((hollowBox!.maxX - hollowBox!.minX) - 492.5) < 0.2);
    assert.ok(Math.abs((hollowBox!.maxY - hollowBox!.minY) - 141.9) < 0.2);

    // Single solid rect lines must not be recognized as hollow frame
    const solidLines = [
      { x1: 60.9, y1: 380.5, x2: 301.2, y2: 380.5 },
      { x1: 301.2, y1: 380.5, x2: 301.2, y2: 510.7 },
      { x1: 301.2, y1: 510.7, x2: 60.9, y2: 510.7 },
      { x1: 60.9, y1: 510.7, x2: 60.9, y2: 380.5 },
    ];
    assert.equal(deriveHollowRectFrameBox(solidLines), null);

    // 2) End-to-end extractPageGeometry with fill OPS
    const OPS = (globalThis as { pdfjsLib: { OPS: Record<string, number> } }).pdfjsLib.OPS;
    const hollowOps = [
      OPS.moveTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.lineTo,
      OPS.moveTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.lineTo,
    ];
    // Viewport transform flips y: pdfY = 792 - screenY
    const hollowData = [
      56.6, 792 - 104.7, 548.1, 792 - 104.7, 548.1, 792 - 245.6, 56.6, 792 - 245.6, 56.6, 792 - 104.7,
      56.1, 792 - 104.2, 548.6, 792 - 104.2, 548.6, 792 - 246.1, 56.1, 792 - 246.1, 56.1, 792 - 104.2,
    ];
    const fakePage = {
      getViewport({ scale }: { scale: number }) {
        return { width: PAGE_W * scale, height: PAGE_H * scale, scale, transform: [scale, 0, 0, -scale, 0, PAGE_H * scale] };
      },
      async getTextContent() { return { items: [] }; },
      async getOperatorList() {
        return {
          fnArray: [
            OPS.constructPath, OPS.fill,
            OPS.constructPath, OPS.fill,
          ],
          argsArray: [
            // Hollow double-rect fill frame
            [hollowOps, hollowData, [56.1, 548.6, 792 - 246.1, 792 - 104.2]],
            // Solid single-rect fill metadata box
            [[OPS.rectangle], [60.9, 792 - 510.7, 240.3, 130.3], [60.9, 301.2, 792 - 510.7, 792 - 380.5]],
          ],
        };
      },
    };
    const geom = await extractPageGeometry(fakePage);
    assert.equal(geom.figureFrames.length, 1);
    assert.ok(Math.abs(geom.figureFrames[0].width - 492.5) < 1);
    assert.ok(Math.abs(geom.figureFrames[0].height - 141.9) < 1);
  });

  test('脏 vectorRect（覆盖正文）不得通过 mergeAllowed 吞并相邻干净 imageRect', () => {
    const cleanImage = { x: 220, y: 110, width: 140, height: 110 };
    const dirtyVector = { x: 60, y: 205, width: 490, height: 320 };
    const paragraphs = [
      captionPara(60, 90, 80, 16, 'Figure 1'),
      bodyPara(60, 260, 490, 140),
    ];

    const regions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects: [cleanImage],
      vectorRects: [dirtyVector],
      figureFrames: [],
      paragraphs,
    });

    assert.equal(regions.length, 1);
    assert.deepEqual(regions[0], cleanImage);
  });

  test('第 1 页顶部窄页眉 Logo 过滤，且顶部正常大幅插图不被误杀', () => {
    const headerLogos = [
      { x: 453.5, y: 24.7, width: 104.6, height: 43.9 },
      { x: 501.4, y: 90.2, width: 25.8, height: 25.8 },
    ];
    const page1Paragraphs = [
      { x: 60.9, y: 96.1, width: 298.4, height: 32.8, text: 'circRNAs in Cancer', blockType: 'title' },
      bodyPara(60.9, 151.0, 240, 140),
    ];

    const logoOnlyRegions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects: headerLogos,
      vectorRects: [],
      figureFrames: [],
      paragraphs: page1Paragraphs,
    });
    assert.deepEqual(logoOnlyRegions, []);

    const largeTopFigure = { x: 60, y: 45, width: 320, height: 140 };
    const topFigureRegions = resolveFigureRegions({
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      imageRects: [...headerLogos, largeTopFigure],
      vectorRects: [],
      figureFrames: [],
      paragraphs: page1Paragraphs,
    });
    assert.equal(topFigureRegions.length, 1);
    assert.deepEqual(topFigureRegions[0], largeTopFigure);
  });
});
