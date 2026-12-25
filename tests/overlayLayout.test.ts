import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isOverlayEligible,
  normalizeOverlayBBox,
  computeOverlayFontSize,
  computeOverlayBoxStyle,
  OVERLAY_MIN_FONT_CQW,
  OVERLAY_MAX_FONT_CQW,
} from '../src/webviews/sidePanel/overlayLayout.ts';
import {
  hasPageParagraphsChanged,
  mergePageTextWithPreservedTranslations,
} from '../src/services/documentSessionStore.ts';

const bbox = (over: Partial<{ x: number; y: number; width: number; height: number }> = {}) => ({
  x: 0.1,
  y: 0.1,
  width: 0.4,
  height: 0.08,
  ...over,
});

const bodyText = 'This is a sufficiently long body paragraph used for overlay eligibility checks.';

test('isOverlayEligible: 正常正文/标题/图注可覆层，authors/table 不覆层', () => {
  assert.equal(isOverlayEligible({ text: bodyText, blockType: 'body', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: 'Short title', blockType: 'title', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: 'Methods', blockType: 'heading', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: 'Fig. 1', blockType: 'figure-caption', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: bodyText, blockType: 'authors', bbox: bbox() }), false);
  assert.equal(isOverlayEligible({ text: bodyText, blockType: 'table', bbox: bbox() }), false);
});

test('isOverlayEligible: skipped、lineMarker 与无效 bbox 均拒绝', () => {
  assert.equal(isOverlayEligible({ text: bodyText, bbox: bbox(), skipped: true }), false);
  for (const lineMarker of ['horizontal-rule', 'table-image', 'figure-image']) {
    assert.equal(isOverlayEligible({ text: bodyText, bbox: bbox(), lineMarker }), false);
  }
  assert.equal(isOverlayEligible({ text: bodyText }), false);
  assert.equal(isOverlayEligible({ text: bodyText, bbox: bbox({ width: 0 }) }), false);
  assert.equal(isOverlayEligible({ text: bodyText, bbox: bbox({ height: 0 }) }), false);
  assert.equal(isOverlayEligible({ text: bodyText, bbox: bbox({ x: Number.NaN }) }), false);
  assert.equal(isOverlayEligible({ text: bodyText, bbox: bbox({ x: 1.2, width: 0.2 }) }), false);
  assert.equal(isOverlayEligible({ text: bodyText, bbox: bbox({ x: -0.5, width: 0.2 }) }), false);
});

test('isOverlayEligible: 非标题/图注短标签保护，Fig/Table/图/表编号例外', () => {
  assert.equal(isOverlayEligible({ text: '(a)', blockType: 'figure', bbox: bbox() }), false);
  assert.equal(isOverlayEligible({ text: 'CHROMOSOME TRANSLOCATION', blockType: 'body', bbox: bbox() }), false);
  assert.equal(isOverlayEligible({ text: 'Axis label', blockType: 'body', bbox: bbox() }), false);

  assert.equal(isOverlayEligible({ text: 'Fig. 1', blockType: 'body', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: 'Figure 2', blockType: 'body', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: 'Table S1', blockType: 'body', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: '图 1', blockType: 'body', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: '表 S2', blockType: 'body', bbox: bbox() }), true);
});

test('isOverlayEligible: 35 字符边界按去 HTML 标签后的纯文本计算', () => {
  const length34 = 'a'.repeat(34);
  const length35 = 'a'.repeat(35);
  assert.equal(isOverlayEligible({ text: length34, blockType: 'body', bbox: bbox() }), false);
  assert.equal(isOverlayEligible({ text: length35, blockType: 'body', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: `<i>${length34}</i>`, blockType: 'body', bbox: bbox() }), false);
  assert.equal(isOverlayEligible({ text: `<b>${length35}</b>`, blockType: 'body', bbox: bbox() }), true);
  assert.equal(isOverlayEligible({ text: '<span></span>', blockType: 'body', bbox: bbox() }), false);
});

test('normalizeOverlayBBox: 裁剪端点并拒绝零面积', () => {
  const clipped = normalizeOverlayBBox({ x: -0.2, y: -0.1, width: 0.4, height: 0.3 });
  assert.ok(clipped);
  assert.equal(clipped.x, 0);
  assert.equal(clipped.y, 0);
  assert.ok(Math.abs(clipped.width - 0.2) < 1e-9);
  assert.ok(Math.abs(clipped.height - 0.2) < 1e-9);
  const over = normalizeOverlayBBox({ x: 0.9, y: 0.9, width: 0.5, height: 0.5 });
  assert.ok(over);
  assert.equal(over.x, 0.9);
  assert.equal(over.y, 0.9);
  assert.ok(Math.abs(over.width - 0.1) < 1e-9);
  assert.ok(Math.abs(over.height - 0.1) < 1e-9);
  assert.equal(normalizeOverlayBBox({ x: 0.2, y: 0.2, width: 0, height: 0.1 }), null);
  assert.equal(normalizeOverlayBBox(undefined), null);
});

test('computeOverlayBoxStyle: 百分比定位、四边 bleed 与 0..100 裁剪', () => {
  const style = computeOverlayBoxStyle(bbox({ x: 0.1, y: 0.2, width: 0.3, height: 0.1 }), 0.012, '短译文', 'original', 1.4);
  assert.equal(style.left, '9.75%');
  assert.equal(style.top, '19.75%');
  assert.equal(style.width, '30.5%');
  assert.equal(style.height, '10.5%');
  assert.ok(Number.isFinite(style.fontSizeCqw));

  const edge = computeOverlayBoxStyle(bbox({ x: -0.2, y: -0.1, width: 0.4, height: 0.3 }), 0.012, '译文', 'orig', 1.4);
  assert.equal(edge.left, '0%');
  assert.equal(edge.top, '0%');
  assert.equal(edge.width, '20.25%');
  assert.equal(edge.height, '20.25%');

  const farEdge = computeOverlayBoxStyle(bbox({ x: 0.9, y: 0.9, width: 0.5, height: 0.5 }), 0.012, '译文', 'orig', 1.4);
  assert.equal(farEdge.left, '89.75%');
  assert.equal(farEdge.width, '10.25%');

  const invalid = computeOverlayBoxStyle(undefined, Number.NaN, '', '', Number.NaN);
  assert.equal(invalid.left, '0%');
  assert.equal(invalid.top, '0%');
  assert.equal(invalid.width, '0%');
  assert.equal(invalid.height, '0%');
  assert.ok(Number.isFinite(invalid.fontSizeCqw));
  assert.ok(invalid.fontSizeCqw >= OVERLAY_MIN_FONT_CQW && invalid.fontSizeCqw <= OVERLAY_MAX_FONT_CQW);
});

test('computeOverlayFontSize: 基础字号随 fontSizeRatio 换算并受上下限约束', () => {
  const normal = computeOverlayFontSize(bbox(), 0.012, '短', 'short', 1.4);
  assert.ok(Math.abs(normal.fontSizeCqw - 1.2) < 1e-6);
  assert.equal(normal.isDenseOverflow, false);
  assert.ok(normal.lineHeight > 1);

  const huge = computeOverlayFontSize(bbox(), 0.2, '短', 'short', 1.4);
  assert.equal(huge.fontSizeCqw, OVERLAY_MAX_FONT_CQW);

  const tiny = computeOverlayFontSize(bbox(), 0.0001, '短', 'short', 1.4);
  assert.equal(tiny.fontSizeCqw, OVERLAY_MIN_FONT_CQW);

  const missing = computeOverlayFontSize(bbox(), undefined, '短', 'short', undefined);
  assert.ok(Number.isFinite(missing.fontSizeCqw));
  assert.ok(missing.fontSizeCqw >= OVERLAY_MIN_FONT_CQW && missing.fontSizeCqw <= OVERLAY_MAX_FONT_CQW);
});

test('computeOverlayFontSize: 长译文在有限空间内缩小字号，极小框触发 isDenseOverflow', () => {
  const bboxModerate = bbox({ x: 0.1, y: 0.1, width: 0.4, height: 0.05 });
  const translated = '这是一段用于测试字号自适应计算的中文译文'.repeat(4);
  const shrunk = computeOverlayFontSize(bboxModerate, 0.02, translated, 'Original English text', 1.4);
  assert.equal(shrunk.isDenseOverflow, false);
  assert.ok(shrunk.fontSizeCqw < 2);
  assert.ok(shrunk.fontSizeCqw >= OVERLAY_MIN_FONT_CQW);

  const bboxTiny = bbox({ x: 0.1, y: 0.1, width: 0.2, height: 0.02 });
  const dense = computeOverlayFontSize(bboxTiny, 0.02, translated.repeat(10), 'Original', 1.4);
  assert.equal(dense.isDenseOverflow, true);
  assert.equal(dense.fontSizeCqw, OVERLAY_MIN_FONT_CQW);
});

test('computeOverlayFontSize: 占位符按可见内容估算而非 token 原始长度', () => {
  const bboxTiny = bbox({ x: 0.1, y: 0.1, width: 0.3, height: 0.03 });
  const placeholders = '[[CZNUM_1]]'.repeat(8);
  const result = computeOverlayFontSize(bboxTiny, 0.015, placeholders, 'Original', 1.4);
  assert.equal(result.isDenseOverflow, false);
  assert.ok(Math.abs(result.fontSizeCqw - 1.5) < 1e-6);
});

test('会话契约：底图/bbox 刷新不误判段落变化，合流保留页图与译文', () => {
  const prev = {
    pageNumber: 1,
    columnsCount: 2,
    targetLanguage: 'zh-CN' as const,
    languageEpoch: 1,
    pageImageDataUrl: 'data:image/jpeg;base64,AAAA',
    pageWidth: 800,
    pageHeight: 1100,
    paragraphs: [
      { id: 'p1', text: 'Hello world', bbox: { x: 0.1, y: 0.1, width: 0.4, height: 0.1 }, fontSizeRatio: 0.012 },
    ],
    translations: [{ id: 'p1', translatedText: '你好世界' }],
  };
  const next = {
    ...prev,
    pageImageDataUrl: 'data:image/jpeg;base64,BBBB',
    pageWidth: 900,
    pageHeight: 1200,
    paragraphs: [
      { id: 'p1', text: 'Hello world', bbox: { x: 0.12, y: 0.12, width: 0.42, height: 0.12 }, fontSizeRatio: 0.014 },
    ],
  };
  assert.equal(hasPageParagraphsChanged(prev, next), false);

  const merged = mergePageTextWithPreservedTranslations(prev, next);
  assert.equal(merged.pageImageDataUrl, 'data:image/jpeg;base64,BBBB');
  assert.equal(merged.pageWidth, 900);
  assert.equal(merged.pageHeight, 1200);
  assert.deepEqual(merged.paragraphs[0].bbox, { x: 0.12, y: 0.12, width: 0.42, height: 0.12 });
  assert.deepEqual(merged.translations, [{ id: 'p1', translatedText: '你好世界' }]);
});
