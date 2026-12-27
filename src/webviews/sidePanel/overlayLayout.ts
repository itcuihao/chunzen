// Pure overlay layout helpers for the "Original Layout" (page overlay) reading mode.
// No DOM / React / vscode dependencies so node:test can load this module directly.

export interface OverlayBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayParagraphLike {
  text: string;
  blockType?: string;
  skipped?: boolean;
  lineMarker?: string;
  bbox?: OverlayBBox;
}

export interface OverlayFontSizeResult {
  fontSizeCqw: number;
  lineHeight: number;
  isDenseOverflow: boolean;
}

export interface OverlayBoxStyle extends OverlayFontSizeResult {
  left: string;
  top: string;
  width: string;
  height: string;
}

export const OVERLAY_MIN_FONT_CQW = 1.1;
export const OVERLAY_MAX_FONT_CQW = 4.8;
export const OVERLAY_BLEED_PERCENT = 0.25;

const DEFAULT_FONT_RATIO = 0.014;
const DEFAULT_PAGE_ASPECT = 1.414;
const LINE_HEIGHT = 1.35;
const SHORT_LABEL_MIN_LENGTH = 35;
const FIGURE_LABEL_PATTERN = /^(?:fig(?:ure)?\.?|table|图|表)\s*[sS]?\d+/i;
const PLACEHOLDER_PATTERN = /\[\[CZ[A-Z]+_\d+\]\]/g;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clampUnit(value: number): number {
  return clamp(value, 0, 1);
}

/** Clamp a normalized bbox to the page; returns null when invalid or zero-area. */
export function normalizeOverlayBBox(bbox: OverlayBBox | null | undefined): OverlayBBox | null {
  if (!bbox || typeof bbox !== 'object') return null;
  const { x, y, width, height } = bbox;
  if (![x, y, width, height].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const x1 = clampUnit(x);
  const y1 = clampUnit(y);
  const x2 = clampUnit(x + width);
  const y2 = clampUnit(y + height);
  const w = x2 - x1;
  const h = y2 - y1;
  if (!(w > 0) || !(h > 0)) return null;
  return { x: x1, y: y1, width: w, height: h };
}

function stripHtml(text: string): string {
  return (text || '').replace(/<[^>]*>/g, '').trim();
}

/**
 * Whether a paragraph should receive a white translation overlay block.
 * Protects authors, tables, rules/images and short in-figure labels.
 */
export function isOverlayEligible(para: OverlayParagraphLike | null | undefined): boolean {
  if (!para) return false;
  if (!normalizeOverlayBBox(para.bbox)) return false;
  if (para.skipped) return false;
  if (para.lineMarker) return false;

  const blockType = (para.blockType || '').toLowerCase();
  if (blockType === 'authors' || blockType === 'table' || blockType === 'formula') return false;

  const plain = stripHtml(para.text);
  if (!plain) return false;

  if (blockType === 'title' || blockType === 'heading' || blockType === 'figure-caption') {
    return true;
  }

  if (plain.length < SHORT_LABEL_MIN_LENGTH && !FIGURE_LABEL_PATTERN.test(plain)) {
    return false;
  }
  return true;
}

function visibleEstimateText(text: string): string {
  return (text || '')
    .replace(/<[^>]*>/g, '')
    .replace(PLACEHOLDER_PATTERN, 'XXXX')
    .replace(/\s+/g, ' ')
    .trim();
}

function isFullWidthCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x2fffd)
  );
}

/** Approximate rendered width in em units (CJK = 1em, Latin ~0.55em). */
function estimateWidthUnits(text: string): number {
  const visible = visibleEstimateText(text);
  if (!visible) return 0;
  let units = 0;
  for (const ch of visible) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isFullWidthCodePoint(cp)) {
      units += 1;
    } else if (ch === ' ') {
      units += 0.28;
    } else {
      units += 0.55;
    }
  }
  return units;
}

/**
 * Estimate an adaptive font size (cqw) for a translated paragraph inside a normalized bbox.
 * The fifth argument is pageHeight / pageWidth; defaults to a portrait paper aspect ratio.
 */
export function computeOverlayFontSize(
  bbox: OverlayBBox | null | undefined,
  fontSizeRatio: number | undefined,
  translatedText: string | undefined,
  origText: string | undefined,
  pageAspect?: number
): OverlayFontSizeResult {
  const box = normalizeOverlayBBox(bbox) ?? { x: 0, y: 0, width: 0.5, height: 0.05 };
  const aspect = typeof pageAspect === 'number' && Number.isFinite(pageAspect) && pageAspect > 0
    ? pageAspect
    : DEFAULT_PAGE_ASPECT;
  const safeRatio =
    typeof fontSizeRatio === 'number' && Number.isFinite(fontSizeRatio) && fontSizeRatio > 0
      ? fontSizeRatio
      : DEFAULT_FONT_RATIO;
  const baseCqw = clamp(safeRatio * 100, OVERLAY_MIN_FONT_CQW, OVERLAY_MAX_FONT_CQW);

  const textForEstimate = (translatedText && translatedText.trim())
    ? translatedText
    : (origText || '');
  const units = estimateWidthUnits(textForEstimate);
  if (units <= 0) {
    return { fontSizeCqw: round2(baseCqw), lineHeight: LINE_HEIGHT, isDenseOverflow: false };
  }

  const boxWidthCqw = box.width * 100;
  const boxHeightCqw = box.height * aspect * 100;
  if (!(boxWidthCqw > 0) || !(boxHeightCqw > 0)) {
    return { fontSizeCqw: OVERLAY_MIN_FONT_CQW, lineHeight: LINE_HEIGHT, isDenseOverflow: true };
  }

  const fits = (fontCqw: number): boolean => {
    if (!(fontCqw > 0)) return false;
    const unitsPerLine = boxWidthCqw / fontCqw;
    if (!(unitsPerLine > 0)) return false;
    const lines = Math.ceil(units / unitsPerLine);
    const neededHeight = lines * fontCqw * LINE_HEIGHT;
    return neededHeight <= boxHeightCqw * 0.96 + 1e-6;
  };

  if (fits(baseCqw)) {
    return { fontSizeCqw: round2(baseCqw), lineHeight: LINE_HEIGHT, isDenseOverflow: false };
  }
  if (!fits(OVERLAY_MIN_FONT_CQW)) {
    return { fontSizeCqw: OVERLAY_MIN_FONT_CQW, lineHeight: LINE_HEIGHT, isDenseOverflow: true };
  }

  let lo = OVERLAY_MIN_FONT_CQW;
  let hi = baseCqw;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  const fontSize = clamp(Math.floor(lo * 100) / 100, OVERLAY_MIN_FONT_CQW, OVERLAY_MAX_FONT_CQW);
  return { fontSizeCqw: fontSize, lineHeight: LINE_HEIGHT, isDenseOverflow: false };
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return OVERLAY_MIN_FONT_CQW;
  return Math.round(value * 100) / 100;
}

function formatPercent(value: number): string {
  const clamped = clamp(value, 0, 100);
  const rounded = Math.round(clamped * 1000) / 1000;
  return `${rounded}%`;
}

/**
 * Convert a normalized bbox into percentage CSS positioning with a tiny bleed
 * around all four edges, plus adaptive cqw font sizing.
 */
export function computeOverlayBoxStyle(
  bbox: OverlayBBox | null | undefined,
  fontSizeRatio: number | undefined,
  translatedText: string | undefined,
  origText: string | undefined,
  pageAspect?: number
): OverlayBoxStyle {
  const box = normalizeOverlayBBox(bbox);
  const font = computeOverlayFontSize(box, fontSizeRatio, translatedText, origText, pageAspect);
  if (!box) {
    return { left: '0%', top: '0%', width: '0%', height: '0%', ...font };
  }
  const leftEdge = clamp(box.x * 100 - OVERLAY_BLEED_PERCENT, 0, 100);
  const topEdge = clamp(box.y * 100 - OVERLAY_BLEED_PERCENT, 0, 100);
  const rightEdge = clamp((box.x + box.width) * 100 + OVERLAY_BLEED_PERCENT, 0, 100);
  const bottomEdge = clamp((box.y + box.height) * 100 + OVERLAY_BLEED_PERCENT, 0, 100);
  return {
    left: formatPercent(leftEdge),
    top: formatPercent(topEdge),
    width: formatPercent(Math.max(0, rightEdge - leftEdge)),
    height: formatPercent(Math.max(0, bottomEdge - topEdge)),
    ...font
  };
}
