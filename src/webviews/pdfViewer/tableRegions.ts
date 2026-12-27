// Pure table-region resolver: detects academic table crop boxes from Table N
// captions, horizontal rules (e.g. 3-line booktabs tables), vector background
// rectangles and table-like paragraph clusters. No DOM / vscode deps so it
// can be unit-tested under node:test.
import type { HorizontalRule, ImageRect } from './pdfRenderer';
import { parseCitationKeys } from '../../utils/academicHelper';

export interface TableCitationHotspot {
  key: string;
  keys: string[];
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TableViewportTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExtractTableCitationHotspotsInput {
  tableRect: ImageRect;
  items: readonly TableViewportTextItem[];
}

export interface TableRegionParagraph {
  id?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  skipped?: boolean;
  blockType?: string;
  lineMarker?: string;
  section?: string;
  fontSize?: number;
}

export interface ResolveTableRegionsInput {
  pageWidth: number;
  pageHeight: number;
  paragraphs: readonly TableRegionParagraph[];
  horizontalRules?: readonly HorizontalRule[];
  vectorRects?: readonly ImageRect[];
  existingImageRects?: readonly ImageRect[];
}

export interface TableRegionMatch {
  rect: ImageRect;
  coveredParagraphIndices: number[];
  replaceParagraphIndices: number[];
  insertIndex: number;
  fontSize: number;
}

export interface TableRuleMarkerParagraph {
  y: number;
  height?: number;
  lineMarker?: string;
  skipped?: boolean;
  skipReason?: string;
}

/**
 * Mark horizontal-rule line markers whose vertical position falls inside a
 * replaced table crop as collapsible table-image noise. Rules outside the
 * table (footer/chapter separators) are left untouched.
 */
export function markTableReplacedHorizontalRules<T extends TableRuleMarkerParagraph>(
  paragraphs: readonly T[],
  tableRect: ImageRect,
  tolerance = 4
): number {
  const top = tableRect.y - tolerance;
  const bottom = tableRect.y + tableRect.height + tolerance;
  let marked = 0;
  for (const p of paragraphs) {
    if (p.lineMarker !== 'horizontal-rule') continue;
    if (p.y < top || p.y > bottom) continue;
    p.skipped = true;
    p.skipReason = 'table-image-replaced';
    marked++;
  }
  return marked;
}

const TABLE_CAPTION_RE = /^(?:table|表)\s*[sS]?\d+(?:[A-Za-z])?(?:\s*[.:|—–-]|\s*$)/i;
const TABLE_ANCHOR_PREFIX_RE = /^(?:table|表)\s*[sS]?\d+(?:[A-Za-z])?\b/i;
const TABLE_PROSE_MENTION_RE =
  /^(?:table|表)\s*[sS]?\d+[A-Za-z]?\s+(?:shows?|demonstrates?|illustrates?|summarizes?|lists?|presents?|compares?|gives?|provides?|is|are|was|were|can|may|indicates?|contains?)\b/i;
const FIGURE_ANCHOR_RE =
  /^(?:fig(?:ure)?\.?|extended\s+data\s+fig(?:ure)?\.?|supplementary\s+fig(?:ure)?\.?|图)\s*[sS]?\d+/i;
const REF_ENTRY_RE = /^(?:\[\d{1,4}\]|\d{1,4}\.\s+[A-Z])/;

function stripTags(text: string): string {
  return (text || '').replace(/<[^>]+>/g, '').trim();
}

function rectOverlapRatio(inner: ImageRect, outer: ImageRect): number {
  const x1 = Math.max(inner.x, outer.x);
  const y1 = Math.max(inner.y, outer.y);
  const x2 = Math.min(inner.x + inner.width, outer.x + outer.width);
  const y2 = Math.min(inner.y + inner.height, outer.y + outer.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  const innerArea = Math.max(1, inner.width * inner.height);
  return ((x2 - x1) * (y2 - y1)) / innerArea;
}

function overlapsExisting(rect: ImageRect, existing: readonly ImageRect[]): boolean {
  return existing.some(
    img => rectOverlapRatio(rect, img) >= 0.4 || rectOverlapRatio(img, rect) >= 0.4
  );
}

function isTableAnchorParagraph(p: TableRegionParagraph): boolean {
  if (p.skipped || p.lineMarker) return false;
  const clean = stripTags(p.text);
  if (!clean) return false;
  if (TABLE_CAPTION_RE.test(clean)) return true;
  if (!TABLE_ANCHOR_PREFIX_RE.test(clean)) return false;
  if (TABLE_PROSE_MENTION_RE.test(clean)) return false;
  return p.blockType === 'figure-caption' || p.blockType === 'heading' || p.blockType === 'table' || clean.length <= 160;
}

function isTableCaptionKeepParagraph(p: TableRegionParagraph): boolean {
  const clean = stripTags(p.text);
  return TABLE_CAPTION_RE.test(clean);
}

function isInsideOrOverlapping(p: TableRegionParagraph, box: ImageRect): boolean {
  const pRect: ImageRect = { x: p.x, y: p.y, width: Math.max(1, p.width), height: Math.max(1, p.height) };
  if (rectOverlapRatio(pRect, box) >= 0.45) return true;
  const cx = p.x + p.width / 2;
  const cy = p.y + p.height / 2;
  return (
    cx >= box.x - 4 &&
    cx <= box.x + box.width + 4 &&
    cy >= box.y - 2 &&
    cy <= box.y + box.height + 2
  );
}

function horizontalOverlap(aX1: number, aX2: number, bX1: number, bX2: number, tol: number): boolean {
  return aX1 <= bX2 + tol && bX1 <= aX2 + tol;
}

function isNonTableSectionBoundary(p: TableRegionParagraph, anchorIdx: number, idx: number): boolean {
  if (idx === anchorIdx) return false;
  if (p.skipped || p.lineMarker) return false;
  if (p.blockType === 'reference') return true;
  const clean = stripTags(p.text);
  if (!clean) return false;
  if (REF_ENTRY_RE.test(clean)) return true;
  if (FIGURE_ANCHOR_RE.test(clean) || isTableAnchorParagraph(p)) return true;
  if (p.blockType === 'heading' && /^(?:references|bibliography|acknowledg(?:e)?ments?|conflict\s+of\s+interest|discussion|conclusion|methods|results)\b/i.test(clean)) {
    return true;
  }
  return false;
}

function findRuleBoundedTableRegions(
  input: ResolveTableRegionsInput,
  occupiedRects: ImageRect[]
): TableRegionMatch[] {
  const { pageWidth, pageHeight, paragraphs } = input;
  const rules = [...(input.horizontalRules || [])]
    .filter(r => Number.isFinite(r.y) && Number.isFinite(r.x1) && Number.isFinite(r.x2) && r.x2 - r.x1 >= pageWidth * 0.25)
    .sort((a, b) => a.y - b.y);
  const vectorRects = input.vectorRects || [];
  const matches: TableRegionMatch[] = [];

  for (let anchorIdx = 0; anchorIdx < paragraphs.length; anchorIdx++) {
    const anchor = paragraphs[anchorIdx];
    if (!isTableAnchorParagraph(anchor)) continue;
    if (anchor.y > pageHeight * 0.85) continue;

    // Optional outer shaded/stroked vector box enclosing the Table N anchor
    const matchingVectorRect = vectorRects.find(vr => {
      if (vr.width < pageWidth * 0.35 || vr.height < pageHeight * 0.05 || vr.height > pageHeight * 0.78) {
        return false;
      }
      const enclosesAnchor =
        vr.x <= anchor.x + 8 &&
        vr.x + vr.width >= anchor.x + anchor.width - 8 &&
        vr.y <= anchor.y + 8 &&
        vr.y + vr.height >= anchor.y + anchor.height - 8;
      if (!enclosesAnchor) return false;
      return !overlapsExisting(vr, occupiedRects);
    });

    const maxRuleY = Math.min(pageHeight * 0.89, anchor.y + pageHeight * 0.72);
    const minRuleY = anchor.y - 24;
    const hTol = pageWidth * 0.08;

    const candidateRules = rules.filter(r => {
      if (r.y < minRuleY || r.y > maxRuleY) return false;
      if (matchingVectorRect) {
        if (r.y < matchingVectorRect.y - 8 || r.y > matchingVectorRect.y + matchingVectorRect.height + 8) {
          return false;
        }
        return horizontalOverlap(r.x1, r.x2, matchingVectorRect.x, matchingVectorRect.x + matchingVectorRect.width, hTol);
      }
      return horizontalOverlap(r.x1, r.x2, anchor.x, anchor.x + anchor.width, hTol);
    });

    if (candidateRules.length === 0) continue;

    // Pick first rule near/below anchor as the table's top/header rule, then keep
    // subsequent rules sharing its horizontal span until a non-table boundary.
    const firstRule = candidateRules[0];
    if (firstRule.y > anchor.y + anchor.height + 60) continue;

    const tableRules: HorizontalRule[] = [firstRule];
    for (let rIdx = 1; rIdx < candidateRules.length; rIdx++) {
      const r = candidateRules[rIdx];
      const sameSpan =
        Math.abs(r.x1 - firstRule.x1) <= pageWidth * 0.08 &&
        Math.abs(r.x2 - firstRule.x2) <= pageWidth * 0.08;
      if (!sameSpan) continue;

      const prevRule = tableRules[tableRules.length - 1];
      const hasBoundaryBetween = paragraphs.some(
        (p, idx) =>
          p.y > prevRule.y + 2 &&
          p.y < r.y - 2 &&
          horizontalOverlap(p.x, p.x + p.width, firstRule.x1, firstRule.x2, hTol) &&
          isNonTableSectionBoundary(p, anchorIdx, idx)
      );
      if (hasBoundaryBetween) break;

      tableRules.push(r);
    }

    const rFirst = tableRules[0];
    const rLast = tableRules[tableRules.length - 1];
    const hasRuleSpan = tableRules.length >= 2 && rLast.y - rFirst.y >= Math.max(24, pageHeight * 0.03);
    if (!hasRuleSpan && !matchingVectorRect) continue;

    let x1 = Math.min(...tableRules.map(r => r.x1)) - 4;
    let x2 = Math.max(...tableRules.map(r => r.x2)) + 4;
    const includeAnchorInCrop =
      Boolean(matchingVectorRect) ||
      (rFirst.y >= anchor.y - 4 && rFirst.y <= anchor.y + anchor.height + 16);
    let y1 = includeAnchorInCrop ? Math.min(anchor.y - 4, rFirst.y - 4) : rFirst.y - 4;
    let y2 = rLast.y + 8;

    if (matchingVectorRect) {
      x1 = Math.min(x1, matchingVectorRect.x);
      x2 = Math.max(x2, matchingVectorRect.x + matchingVectorRect.width);
      y1 = Math.min(y1, matchingVectorRect.y);
      y2 = Math.max(y2, matchingVectorRect.y + matchingVectorRect.height);
    }

    x1 = Math.max(0, x1);
    y1 = Math.max(0, y1);
    x2 = Math.min(pageWidth, x2);
    y2 = Math.min(pageHeight, y2);

    const rect: ImageRect = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    if (rect.width < pageWidth * 0.35 || rect.height < Math.max(40, pageHeight * 0.05)) continue;
    if (overlapsExisting(rect, occupiedRects)) continue;

    const coveredParagraphIndices: number[] = [];
    const replaceParagraphIndices: number[] = [];

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      if (p.skipped || p.lineMarker || !p.text.trim()) continue;
      if (isNonTableSectionBoundary(p, anchorIdx, i)) continue;
      if (!isInsideOrOverlapping(p, rect) && i !== anchorIdx) continue;
      coveredParagraphIndices.push(i);
      if (i !== anchorIdx && !isTableCaptionKeepParagraph(p)) {
        replaceParagraphIndices.push(i);
      }
    }

    if (replaceParagraphIndices.length === 0) continue;

    const insertIndex = replaceParagraphIndices[0];
    const firstBodyPara = paragraphs[replaceParagraphIndices[0]];
    occupiedRects.push(rect);
    matches.push({
      rect,
      coveredParagraphIndices,
      replaceParagraphIndices,
      insertIndex,
      fontSize: Math.max(10, firstBodyPara?.fontSize || anchor.fontSize || 12),
    });
  }

  return matches;
}

function findClusterFallbackTableRegions(
  input: ResolveTableRegionsInput,
  occupiedRects: ImageRect[]
): TableRegionMatch[] {
  const { pageWidth, pageHeight, paragraphs } = input;
  const rules = input.horizontalRules || [];

  const picked: number[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (p.skipped || p.lineMarker || !p.text.trim()) continue;
    if (p.y > pageHeight * 0.72) continue;
    const cleanText = stripTags(p.text);
    const lower = cleanText.toLowerCase();
    // Never treat multi-line prose body paragraphs as fallback table rows.
    const isProseBody =
      p.blockType === 'body' &&
      !/^table\s*\d*/i.test(cleanText) &&
      (cleanText.length >= 160 || (p.height >= 36 && /[.!?。！？]/.test(cleanText)));
    if (isProseBody) continue;

    const headerCue =
      /^table\s*\d*/i.test(cleanText) ||
      p.blockType === 'table' ||
      lower.includes('name and genome location') ||
      lower.includes('alias in circbase') ||
      lower.includes('gene symbol') ||
      (/\breferences?\b/i.test(cleanText) && cleanText.length < 120);
    const rowCue =
      /\[[0-9,\-–]+\]/.test(cleanText) ||
      /\bchr(?:\d+|[xy]|m)\b/i.test(cleanText) ||
      /\bcirc[a-z0-9_-]{2,}/i.test(cleanText);
    const wideEnough = p.width >= pageWidth * 0.42;
    if ((headerCue || rowCue) && wideEnough) picked.push(i);
  }
  if (picked.length === 0) return [];

  // 按视觉 Y 坐标升序排序，避免双栏阅读顺序中左栏底 -> 右栏顶出现 yGap < 0 误合并
  picked.sort((a, b) => paragraphs[a].y - paragraphs[b].y);

  const clusters: number[][] = [];
  let current: number[] = [picked[0]];
  for (let k = 1; k < picked.length; k++) {
    const prev = paragraphs[picked[k - 1]];
    const cur = paragraphs[picked[k]];
    const yGap = cur.y - prev.y;
    if (yGap >= -prev.height && yGap <= Math.max(40, prev.height * 4.0)) {
      current.push(picked[k]);
    } else {
      clusters.push(current);
      current = [picked[k]];
    }
  }
  clusters.push(current);

  const matches: TableRegionMatch[] = [];
  for (const indices of clusters) {
    if (indices.length < 4) continue;
    const targetParas = indices.map(i => paragraphs[i]).filter(p => !p.skipped);
    if (targetParas.length < 4) continue;

    let x1 = Math.max(0, Math.min(...targetParas.map(p => p.x)) - 12);
    let y1 = Math.max(0, Math.min(...targetParas.map(p => p.y)) - 14);
    let x2 = Math.min(pageWidth, Math.max(...targetParas.map(p => p.x + p.width)) + 12);
    let y2 = Math.min(pageHeight, Math.max(...targetParas.map(p => p.y + p.height)) + 14);

    for (const rule of rules) {
      const ruleOverlapsX = rule.x2 >= x1 && rule.x1 <= x2;
      if (!ruleOverlapsX) continue;
      if (rule.y <= y1 + 14 && rule.y >= y1 - 24) {
        y1 = Math.max(0, Math.min(y1, rule.y - 4));
        x1 = Math.max(0, Math.min(x1, rule.x1 - 4));
        x2 = Math.min(pageWidth, Math.max(x2, rule.x2 + 4));
      }
      if (rule.y >= y2 - 14 && rule.y <= y2 + 24) {
        y2 = Math.min(pageHeight, Math.max(y2, rule.y + 4));
        x1 = Math.max(0, Math.min(x1, rule.x1 - 4));
        x2 = Math.min(pageWidth, Math.max(x2, rule.x2 + 4));
      }
    }

    const rect: ImageRect = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    if (rect.width < pageWidth * 0.42 || rect.height < pageHeight * 0.06) continue;
    if (overlapsExisting(rect, occupiedRects)) continue;

    const replaceParagraphIndices = indices.filter(idx => !isTableCaptionKeepParagraph(paragraphs[idx]));
    if (replaceParagraphIndices.length === 0) continue;

    occupiedRects.push(rect);
    matches.push({
      rect,
      coveredParagraphIndices: indices,
      replaceParagraphIndices,
      insertIndex: replaceParagraphIndices[0],
      fontSize: Math.max(10, targetParas[0]?.fontSize || 12),
    });
  }

  return matches;
}

export function resolveTableRegions(input: ResolveTableRegionsInput): TableRegionMatch[] {
  if (input.pageWidth <= 0 || input.pageHeight <= 0 || !input.paragraphs.length) return [];
  const occupiedRects: ImageRect[] = [...(input.existingImageRects || [])];
  const ruleMatches = findRuleBoundedTableRegions(input, occupiedRects);
  const clusterMatches = findClusterFallbackTableRegions(input, occupiedRects);
  return [...ruleMatches, ...clusterMatches].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
}

// ── Table Citation Hotspot Extraction ──

// eslint-disable-next-line no-control-regex
const CONTROL_AND_PUA_RE = /[\x00-\x1F\x7F\uE000-\uF8FF]/g;
const NUMERIC_CITATION_INNER_RE = /^[0-9⁰¹²³⁴⁵⁶⁷⁸⁹\s,⁻\-–—]+$/;
const HAS_DIGIT_RE = /[0-9⁰¹²³⁴⁵⁶⁷⁸⁹]/;
const BRACKET_CITATION_RE = /\[([^[\]]{1,80})\]/g;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function itemVisualBox(it: TableViewportTextItem): { top: number; bottom: number; height: number } {
  const h = Number.isFinite(it.height) && it.height > 0 ? it.height : 0;
  const top = it.y - h * 0.92;
  const height = Math.max(h * 1.15, 8);
  return { top, bottom: top + height, height };
}

export function extractTableCitationHotspots(
  input: ExtractTableCitationHotspotsInput
): TableCitationHotspot[] {
  const { tableRect, items } = input;
  if (
    !tableRect ||
    !Number.isFinite(tableRect.width) ||
    !Number.isFinite(tableRect.height) ||
    tableRect.width <= 0 ||
    tableRect.height <= 0 ||
    !items.length
  ) {
    return [];
  }

  const xMin = tableRect.x - 4;
  const xMax = tableRect.x + tableRect.width + 4;
  const yMin = tableRect.y - 2;
  const yMax = tableRect.y + tableRect.height + 2;

  const inside: TableViewportTextItem[] = [];
  for (const it of items) {
    if (!it.str || !Number.isFinite(it.x) || !Number.isFinite(it.y)) continue;
    const w = Number.isFinite(it.width) && it.width > 0 ? it.width : 0;
    const cx = it.x + w / 2;
    const { top } = itemVisualBox(it);
    if (cx >= xMin && cx <= xMax && it.y >= yMin && top <= yMax) {
      inside.push({
        str: it.str,
        x: it.x,
        y: it.y,
        width: w,
        height: Number.isFinite(it.height) && it.height > 0 ? it.height : 0,
      });
    }
  }
  if (inside.length === 0) return [];

  // Cluster items into visual lines by viewport baseline Y
  inside.sort((a, b) => a.y - b.y || a.x - b.x);
  interface VisualLine {
    baseY: number;
    maxHeight: number;
    items: TableViewportTextItem[];
  }
  const lines: VisualLine[] = [];
  for (const it of inside) {
    const tol = Math.max(4, Math.min(6, Math.max(it.height, 7) * 0.6));
    let matched: VisualLine | undefined;
    let bestDist = Infinity;
    for (const line of lines) {
      const lineTol = Math.max(tol, Math.min(6, line.maxHeight * 0.6));
      const d = Math.abs(it.y - line.baseY);
      if (d <= lineTol && d < bestDist) {
        bestDist = d;
        matched = line;
      }
    }
    if (matched) {
      matched.items.push(it);
      if (it.height > matched.maxHeight) matched.maxHeight = it.height;
    } else {
      lines.push({ baseY: it.y, maxHeight: Math.max(it.height, 7), items: [it] });
    }
  }

  const hotspots: TableCitationHotspot[] = [];

  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    const maxGap = Math.max(14, line.maxHeight * 2);

    // Split line into contiguous horizontal chunks so separate table columns never merge
    const chunks: TableViewportTextItem[][] = [];
    for (const it of line.items) {
      const prevChunk = chunks[chunks.length - 1];
      if (!prevChunk) {
        chunks.push([it]);
        continue;
      }
      const prevItem = prevChunk[prevChunk.length - 1];
      const gap = it.x - (prevItem.x + prevItem.width);
      if (gap <= maxGap) {
        prevChunk.push(it);
      } else {
        chunks.push([it]);
      }
    }

    for (const chunk of chunks) {
      interface ChunkSpan {
        item: TableViewportTextItem;
        clean: string;
        start: number;
        end: number;
      }
      const spans: ChunkSpan[] = [];
      let chunkText = '';
      for (const it of chunk) {
        const clean = it.str.replace(CONTROL_AND_PUA_RE, '');
        const start = chunkText.length;
        chunkText += clean;
        const end = chunkText.length;
        spans.push({ item: it, clean, start, end });
      }
      if (!chunkText.includes('[')) continue;

      BRACKET_CITATION_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = BRACKET_CITATION_RE.exec(chunkText)) !== null) {
        const inner = m[1].trim();
        if (!inner || !NUMERIC_CITATION_INNER_RE.test(inner) || !HAS_DIGIT_RE.test(inner)) {
          continue;
        }
        const keys = parseCitationKeys(inner).filter(k => {
          const n = parseInt(k, 10);
          return n >= 1 && n <= 9999;
        });
        if (keys.length === 0) continue;

        const mStart = m.index;
        const mEnd = m.index + m[0].length;
        let boxX1 = Infinity;
        let boxX2 = -Infinity;
        let boxTop = Infinity;
        let boxBottom = -Infinity;

        for (const sp of spans) {
          const isZeroWidthInside = sp.start === sp.end && sp.start > mStart && sp.start < mEnd;
          const overlaps = sp.end > mStart && sp.start < mEnd;
          if (!overlaps && !isZeroWidthInside) continue;

          const { top, bottom } = itemVisualBox(sp.item);
          boxTop = Math.min(boxTop, top);
          boxBottom = Math.max(boxBottom, bottom);

          if (isZeroWidthInside || sp.clean.length === 0 || (sp.start >= mStart && sp.end <= mEnd)) {
            boxX1 = Math.min(boxX1, sp.item.x);
            boxX2 = Math.max(boxX2, sp.item.x + sp.item.width);
          } else {
            const len = sp.clean.length;
            const localStart = Math.max(0, mStart - sp.start) / len;
            const localEnd = Math.min(len, mEnd - sp.start) / len;
            boxX1 = Math.min(boxX1, sp.item.x + sp.item.width * localStart);
            boxX2 = Math.max(boxX2, sp.item.x + sp.item.width * localEnd);
          }
        }

        if (!Number.isFinite(boxX1) || !Number.isFinite(boxTop) || boxX2 <= boxX1 || boxBottom <= boxTop) {
          continue;
        }

        const nx1 = clamp01((boxX1 - tableRect.x) / tableRect.width);
        const ny1 = clamp01((boxTop - tableRect.y) / tableRect.height);
        const nx2 = clamp01((boxX2 - tableRect.x) / tableRect.width);
        const ny2 = clamp01((boxBottom - tableRect.y) / tableRect.height);
        const nw = nx2 - nx1;
        const nh = ny2 - ny1;
        if (nw <= 0 || nh <= 0) continue;

        hotspots.push({
          key: keys[0],
          keys,
          label: `[${inner}]`,
          x: nx1,
          y: ny1,
          width: nw,
          height: nh,
        });
      }
    }
  }

  return hotspots;
}
