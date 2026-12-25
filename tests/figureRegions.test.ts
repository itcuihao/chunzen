/**
 * 图表区域解析纯逻辑测试：覆盖带外框混合图、无外框多子图拼图、纯矢量图、
 * 单张整图位图，以及整页边框 / 正文提示框 / 三线表等防误裁边界。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { resolveFigureRegions } = await import('../src/webviews/pdfViewer/figureRegions.ts');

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
});
