// Text layer: extracts text items, detects columns, filters math, dehyphenates, renders span overlay

import { normalizeText, splitIntoSentences, isMathArtifact, isStandaloneFormula, isReferenceStart, extractStandaloneReferenceNumber, computeParagraphMetrics, shouldPreserveHyphen } from './textRules';
import type { TextItem, PdfViewport, RichTextContent, ParagraphBoundary, HorizontalRule } from './pdfRenderer';
import type { TableCitationHotspot } from './tableRegions';
import { getLayoutProfileParams, type LayoutProfileParams, type ResolvedLayoutProfileId } from './layoutProfiles';

import { pdfjs } from './pdfjsRuntime';
import { mapHtmlToPlain } from '../sidePanel/textProcessing';

// 模块级变量：当前页正文字体与生效排版 Profile（由 buildTextLayer 每次渲染时更新）
let _bodyFont = '';
let _bodyFontSize = 0;
let _fontCharCountMap = new Map<string, number>();
let _fontSizeStats: Array<{ fontName: string; size: number; chars: number }> = [];
let _boldFontCache = new Map<string, boolean>();
let _totalFontChars = 0;
let _activeLayoutProfile: LayoutProfileParams = getLayoutProfileParams('biomed-2col');

function isRotated(transform: number[]): boolean {
  if (!transform || transform.length < 4) return false;
  const scaleX = Math.abs(transform[0]);
  const skewY = Math.abs(transform[1]);
  const skewX = Math.abs(transform[2]);
  const scaleY = Math.abs(transform[3]);
  if (skewY > scaleX * 1.5 && skewX > scaleY * 1.5) {
    return true;
  }
  return false;
}

export interface Sentence {
  id: string;
  text: string;
  spans: HTMLSpanElement[];
}

export interface Paragraph {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  section: 'header' | 'left' | 'right' | 'footer' | 'full';
  columnIndex?: number;
  sentences?: Array<{ id: string; text: string }>;
  bold?: boolean;
  blockType?: BlockType;
  skipped?: boolean;
  skipReason?: ParagraphSkipReason;
  lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image' | 'formula-image';
  ruleX1?: number;
  ruleX2?: number;
  imageDataUrl?: string;
  imageAlt?: string;
  citationHotspots?: TableCitationHotspot[];
}

export type ParagraphSkipReason =
  | 'empty'
  | 'sidebar-column'
  | 'header-or-authors'
  | 'edge-metadata'
  | 'top-metadata'
  | 'watermark-fragment'
  | 'right-http-noise'
  | 'affiliation-footnote'
  | 'repeated-noise'
  | 'table-image-replaced'
  | 'figure-image-replaced'
  | 'formula'
  | 'formula-image-replaced';

export interface LayoutHints {
  columnsCount?: number;
  gutters?: number[];
  sidebarGutterX?: number;
}

interface ColLayoutItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontName: string;
  spaceBefore?: boolean;
}

interface LineSegment {
  items: ColLayoutItem[];
  x: number;
  y: number;
  width: number;
  height: number;
  columnIndex: number; // -1: Full-width, 0: Left, 1: Right
  str: string;
  section: 'header' | 'left' | 'right' | 'footer' | 'full';
  flowBand?: number;
}

export type BlockType =
  | 'header'
  | 'title'
  | 'authors'
  | 'heading'
  | 'body'
  | 'table'
  | 'figure'
  | 'figure-caption'
  | 'formula'
  | 'reference'
  | 'unknown';

interface StructuralBlock {
  type: BlockType;
  segments: LineSegment[];
}

interface LogicalParagraph {
  id: string;
  text: string;
  items: ColLayoutItem[];
  section: 'header' | 'left' | 'right' | 'footer' | 'full';
  columnIndex?: number;
  blockType?: BlockType;
  skipped?: boolean;
}

interface SentenceItem {
  text: string;
  items: ColLayoutItem[];
}

interface RightEdgeNoiseZone {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

// ── Main entry ──

export function buildTextLayer(
  container: HTMLElement,
  richContent: RichTextContent | TextItem[],
  viewport: PdfViewport,
  options?: {
    layoutHints?: LayoutHints;
    outputScale?: number;
    pageNumber?: number;
    commonObjs?: any;
    layoutProfile?: ResolvedLayoutProfileId;
  }
): {
  sentences: Map<string, Sentence>;
  spanToSentence: Map<HTMLSpanElement, string>;
  paragraphs: Paragraph[];
  columnsCount: number;
} {
  container.innerHTML = '';
  _activeLayoutProfile = getLayoutProfileParams(options?.layoutProfile ?? 'biomed-2col');

  let styles: Record<string, any> = {};
  let commonObjs: any = null;
  if (richContent && !Array.isArray(richContent)) {
    styles = richContent.styles || {};
    commonObjs = richContent.commonObjs;
  }
  if (options && options.commonObjs) {
    commonObjs = options.commonObjs;
  }

  let items: TextItem[];
  let paragraphBoundaries: ParagraphBoundary[] = [];
  let hasStructure = false;
  let horizontalRules: HorizontalRule[] = [];

  if (Array.isArray(richContent)) {
    items = richContent;
  } else {
    items = richContent.items;
    paragraphBoundaries = richContent.paragraphBoundaries;
    hasStructure = richContent.hasStructure;
    horizontalRules = richContent.horizontalRules || [];
  }

  // Pre-normalize all text items in-place to restore symbols (bullets, roman/circled/full-width numerals)
  for (const item of items) {
    if (item.str) {
      item.str = normalizeText(item.str);
    }
  }

  // 1. Transform to layout coordinates and filter math/headers
  const headerY = viewport.height * 0.02;
  const footerY = viewport.height * 0.98;
  const allItems: ColLayoutItem[] = [];

  // ── 字体频率分析：先统计每个 fontName 出现的字符数 ──
  // PDF.js 使用混淆名（g_d0_f1 等），不含 bold 关键词
  // 策略：字符数最多的字体 = 正文字体，其余字体 = 非正文（可能是标题/粗体）
  const fontCharCount = new Map<string, number>();
  const fontSizeAgg = new Map<string, { fontName: string; size: number; chars: number }>();
  for (const item of items) {
    if (!item.str || !item.str.trim() || !item.fontName) continue;
    if (isRotated(item.transform)) continue;
    const tx = pdfjs().Util.transform(viewport.transform, item.transform);
    if (!tx || isNaN(tx[4]) || isNaN(tx[5])) continue;
    if (tx[5] < headerY || tx[5] > footerY) continue;
    fontCharCount.set(
      item.fontName,
      (fontCharCount.get(item.fontName) || 0) + item.str.length
    );
    const scaledH = item.height * viewport.scale;
    if (Number.isFinite(scaledH) && scaledH > 0) {
      const roundedSize = Math.round(scaledH * 10) / 10;
      const key = `${item.fontName}\u0000${roundedSize}`;
      const prev = fontSizeAgg.get(key);
      if (prev) {
        prev.chars += item.str.length;
      } else {
        fontSizeAgg.set(key, { fontName: item.fontName, size: roundedSize, chars: item.str.length });
      }
    }
  }

  // 找出正文字体（字符数最多的）
  let bodyFont = '';
  let bodyFontCount = 0;
  for (const [name, count] of fontCharCount) {
    if (count > bodyFontCount) {
      bodyFontCount = count;
      bodyFont = name;
    }
  }
  // 将正文字体暴露给辅助函数
  _bodyFont = bodyFont;
  _fontCharCountMap = new Map(fontCharCount);
  _fontSizeStats = [...fontSizeAgg.values()];
  _boldFontCache = new Map();
  _totalFontChars = [...fontCharCount.values()].reduce((s, n) => s + n, 0);
  let bodyFontSize = 0;
  let bodyFontSizeCount = 0;
  for (const st of _fontSizeStats) {
    if (st.fontName === bodyFont && st.chars > bodyFontSizeCount) {
      bodyFontSizeCount = st.chars;
      bodyFontSize = st.size;
    }
  }
  _bodyFontSize = bodyFontSize;

  console.log('[ChunZen] Font frequency:', [...fontCharCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8));
  console.log('[ChunZen] Body font (most frequent):', bodyFont);

  // Debug: collect unique font names
  const fontNames = new Set<string>();
  const rightEdgeNoiseZones = detectRightEdgeNoiseZones(items, viewport);
  const LINE_THRESHOLD = Math.max(4, 4.2 * viewport.scale); // px scaled with viewport
  let pendingSpace: { x: number; y: number } | null = null;

  for (const item of items) {
    if (!item.str) {
      if (item.hasEOL) pendingSpace = null;
      continue;
    }
    if (isRotated(item.transform)) {
      pendingSpace = null;
      continue;
    }
    const tx = pdfjs().Util.transform(viewport.transform, item.transform);
    if (!tx || isNaN(tx[4]) || isNaN(tx[5])) {
      pendingSpace = null;
      continue;
    }

    // Filter out items that are strictly off-screen to prevent pageWidth/midX contamination
    if (tx[4] < 0 || tx[4] > viewport.width) {
      pendingSpace = null;
      continue;
    }

    // Skip header/footer region (only if extreme outer margins)
    if (tx[5] < headerY || tx[5] > footerY) {
      pendingSpace = null;
      continue;
    }

    // Preserve explicit PDF.js whitespace token signal for the next non-empty token on the same visual line
    if (!item.str.trim()) {
      if (/^\s+$/.test(item.str) && !item.hasEOL) {
        pendingSpace = { x: tx[4], y: tx[5] };
      } else {
        pendingSpace = null;
      }
      continue;
    }

    // Filter math symbols and LaTeX commands
    if (isMathArtifact(item.str)) {
      pendingSpace = null;
      continue;
    }

    const scaledH = item.height * viewport.scale;
    // Filter affiliation superscript number clusters (e.g. "29 30", "1,2,3")
    // Heuristic: pure digit/comma/space string with small font height
    if ((options?.pageNumber === 1) && isAffiliationClutter(item.str, scaledH)) {
      pendingSpace = null;
      continue;
    }

    const w = item.width * viewport.scale;
    if (isRightEdgeWatermarkToken(item.str, tx[4], tx[5], w, scaledH, viewport.width, rightEdgeNoiseZones)) {
      pendingSpace = null;
      continue;
    }

    const hasPendingSpaceSameLine =
      pendingSpace !== null &&
      Math.abs(tx[5] - pendingSpace.y) <= LINE_THRESHOLD &&
      tx[4] >= pendingSpace.x - 0.5 &&
      tx[4] - pendingSpace.x < viewport.width * 0.25;
    const spaceBefore = hasPendingSpaceSameLine || /^\s/.test(item.str);

    allItems.push({
      str: item.str.trim(),
      x: tx[4],
      y: tx[5],
      width: w,
      height: scaledH,
      fontName: item.fontName || '',
      ...(spaceBefore ? { spaceBefore: true } : {})
    });
    fontNames.add(item.fontName || '');

    if (/\s$/.test(item.str) && !item.hasEOL) {
      pendingSpace = { x: tx[4] + w, y: tx[5] };
    } else {
      pendingSpace = null;
    }
  }

  if (allItems.length === 0) {
    return { sentences: new Map(), spanToSentence: new Map(), paragraphs: [], columnsCount: 1 };
  }

  // Sort items strictly by Y then X (must be transitive so lines with both
  // superscripts and subscripts like π_φ^RL never scramble under V8 TimSort).
  allItems.sort((a, b) => (a.y - b.y) || (a.x - b.x));

  // 2. Group items into raw horizontal lines
  const rawLines: ColLayoutItem[][] = [];
  let currentLine: ColLayoutItem[] = [];
  let currentY: number | null = null;
  let currentAnchorH = 0;

  for (const item of allItems) {
    if (currentY === null || Math.abs(item.y - currentY) <= LINE_THRESHOLD) {
      currentLine.push(item);
      if (currentY === null) {
        currentY = item.y;
        currentAnchorH = item.height;
      } else if (item.height > currentAnchorH * 1.15) {
        // Snap line anchor to the main baseline glyph when a superscript started the line
        currentY = item.y;
        currentAnchorH = item.height;
      } else if (item.height >= currentAnchorH * 0.85) {
        currentY = (currentY + item.y) / 2;
      }
    } else {
      if (currentLine.length) rawLines.push(currentLine.sort((a, b) => a.x - b.x));
      currentLine = [item];
      currentY = item.y;
      currentAnchorH = item.height;
    }
  }
  if (currentLine.length) rawLines.push(currentLine.sort((a, b) => a.x - b.x));

  // Inside detected figure frames, small diagram labels (much smaller than body
  // text) often have ~1.2x font-height line pitch with baseline jitter. Re-group
  // only those tiny labels by tight baseline and horizontal adjacency so stacked
  // callouts do not fuse into one multi-line prose paragraph.
  const figureFrames = !Array.isArray(richContent) ? (richContent.figureFrames || []) : [];
  const smallLabelH = bodyFontSize * 0.7;
  if (figureFrames.length > 0 && smallLabelH > 0) {
    const reGrouped: ColLayoutItem[][] = [];
    for (const line of rawLines) {
      const meanY = line.reduce((s, it) => s + it.y, 0) / line.length;
      const inFrame = figureFrames.some(f => meanY >= f.y && meanY <= f.y + f.height);
      const small = inFrame ? line.filter(it => it.height <= smallLabelH).sort((a, b) => (a.y - b.y) || (a.x - b.x)) : [];
      if (small.length === 0) {
        reGrouped.push(line);
        continue;
      }
      const larger = line.filter(it => it.height > smallLabelH);
      if (larger.length > 0) reGrouped.push(larger.sort((a, b) => a.x - b.x));
      let curGroup: ColLayoutItem[] | null = null;
      for (const item of small) {
        const prev = curGroup?.[curGroup.length - 1];
        const gap = prev ? item.x - (prev.x + prev.width) : Infinity;
        if (curGroup && prev && Math.abs(item.y - prev.y) <= 0.8 && gap >= -1 && gap < 16) {
          curGroup.push(item);
        } else {
          curGroup = [item];
          reGrouped.push(curGroup);
        }
      }
    }
    reGrouped.sort((a, b) => (a[0].y - b[0].y) || (a[0].x - b[0].x));
    rawLines.splice(0, rawLines.length, ...reGrouped);
  }

  // 2a. Absorb floating superscript/subscript-only lines (e.g. "+" in Cd34+, superscript citations "1,2")
  // into their host text line so they never split paragraphs into fragments.
  const absorbedLines: ColLayoutItem[][] = [];
  const consumedLineIndices = new Set<number>();
  for (let i = 0; i < rawLines.length; i++) {
    if (consumedLineIndices.has(i)) continue;
    const line = rawLines[i];
    const lineMaxH = Math.max(...line.map(it => it.height));
    const lineAvgY = line.reduce((s, it) => s + it.y, 0) / line.length;
    const lineText = line.map(it => it.str).join('').trim();
    const isShortScriptCandidate =
      line.length <= 4 &&
      lineText.length <= 16 &&
      !/[.!?。！？]$/.test(lineText);

    if (isShortScriptCandidate) {
      // Prefer next line (superscript sits above baseline -> smaller y) or prev line (subscript sits below)
      const tryAttach = (target: ColLayoutItem[] | undefined): boolean => {
        if (!target || target.length === 0) return false;
        const targetMaxH = Math.max(...target.map(it => it.height));
        if (lineMaxH > targetMaxH * 0.85) return false;
        const targetAvgY = target.reduce((s, it) => s + it.y, 0) / target.length;
        const dy = Math.abs(targetAvgY - lineAvgY);
        if (dy > Math.max(targetMaxH * 0.78, 5 * viewport.scale)) return false;
        const targetMinX = Math.min(...target.map(it => it.x));
        const targetMaxX = Math.max(...target.map(it => it.x + it.width));
        const pad = Math.max(8 * viewport.scale, targetMaxH);
        const allHorizontallyNear = line.every(it => it.x >= targetMinX - pad && it.x <= targetMaxX + pad);
        if (!allHorizontallyNear) return false;
        target.push(...line);
        target.sort((a, b) => a.x - b.x);
        return true;
      };

      const nextLine = i + 1 < rawLines.length ? rawLines[i + 1] : undefined;
      if (nextLine && lineAvgY < nextLine[0].y && tryAttach(nextLine)) {
        consumedLineIndices.add(i);
        continue;
      }
      const prevLine = absorbedLines.length > 0 ? absorbedLines[absorbedLines.length - 1] : undefined;
      if (prevLine && lineAvgY > prevLine[0].y && tryAttach(prevLine)) {
        consumedLineIndices.add(i);
        continue;
      }
    }
    absorbedLines.push(line);
  }

  // 2b. Filter out running headers and footers using content analysis
  const filteredRawLines: ColLayoutItem[][] = [];
  for (const line of absorbedLines) {
    if (line.length === 0) continue;
    const lineStr = line.map(it => it.str).join(' ').trim();
    const lineY = line[0].y;
    if (isRunningHeaderFooter(lineStr, lineY, viewport.height)) {
      continue;
    }
    filteredRawLines.push(line);
  }

  // 3. Find page horizontal bounds from body text lines
  const bodyItems = filteredRawLines.flat();
  if (bodyItems.length === 0) {
    return { sentences: new Map(), spanToSentence: new Map(), paragraphs: [], columnsCount: 1 };
  }
  const xs = bodyItems.map(it => it.x);
  const minX = Math.min(...xs);
  // Use viewport.width for page width/center to avoid stamp contamination
  const pageWidth = viewport.width - 2 * minX;
  const midX = viewport.width / 2;

  // Detect start of body (Abstract or Introduction)
  let firstBodyY = 0;
  for (const line of filteredRawLines) {
    const lineStr = line.map(it => it.str).join(' ').trim();
    if (/\b(abstract|introduction)\b/i.test(lineStr)) {
      firstBodyY = line[0].y;
      break;
    }
  }
  if (firstBodyY === 0) {
    firstBodyY = inferFirstBodyY(filteredRawLines, viewport.height, options?.pageNumber);
  }

  // 4. Split lines into segments & count splits (Two-pass analysis for hybrid layouts)
  let splitCount = 0;
  const splitLineYs: number[] = [];
  const GUTTER_MIN_WIDTH = 10; // px
  const centerRange = pageWidth * 0.2; // gutter midpoint must be within 20% of page center

  // Pass 1: Find split count and Y-coordinates of physically split lines
  for (const line of filteredRawLines) {
    if (line.length === 0) continue;
    if (line[0].y < firstBodyY - 5) continue;
    let hasSplit = false;
    for (let j = 0; j < line.length - 1; j++) {
      const item1 = line[j];
      const item2 = line[j + 1];
      const rightSide1 = item1.x + item1.width;
      const leftSide2 = item2.x;
      const gapWidth = leftSide2 - rightSide1;
      const gapMid = (rightSide1 + leftSide2) / 2;

      if (gapWidth > GUTTER_MIN_WIDTH && Math.abs(gapMid - midX) < centerRange) {
        hasSplit = true;
        break;
      }
    }
    if (hasSplit) {
      splitCount++;
      splitLineYs.push(line[0].y);
    }
  }

  // 5. Layout classification
  const splitRatio = filteredRawLines.length > 0 ? splitCount / filteredRawLines.length : 0;
  const isDoubleColumn = splitCount >= 3 || splitRatio > 0.08;

  // Group split lines into continuous DoubleColumnZones (require >= 2 split lines
  // so a single display equation with a center gap never creates a fake 2-column zone).
  const doubleColumnZones: Array<{ minY: number; maxY: number }> = [];
  if (isDoubleColumn && splitLineYs.length > 0) {
    splitLineYs.sort((a, b) => a - b);
    let currentZone = { minY: splitLineYs[0], maxY: splitLineYs[0], count: 1 };
    for (let i = 1; i < splitLineYs.length; i++) {
      const y = splitLineYs[i];
      if (y - currentZone.maxY < 150) {
        currentZone.maxY = y;
        currentZone.count++;
      } else {
        if (currentZone.count >= 2) {
          doubleColumnZones.push({ minY: currentZone.minY, maxY: currentZone.maxY });
        }
        currentZone = { minY: y, maxY: y, count: 1 };
      }
    }
    if (currentZone.count >= 2) {
      doubleColumnZones.push({ minY: currentZone.minY, maxY: currentZone.maxY });
    }
  }

  // Expand double-column zones slightly (by 30px padding) to capture column start/end boundaries
  const expandedZones = doubleColumnZones.map(zone => ({
    minY: zone.minY - 30,
    maxY: zone.maxY + 30
  }));

  // 5b. Sidebar detection
  // Pattern A (right): left column = wide main text, right column = narrow sidebar (e.g. Sections TOC box).
  // Pattern B (left): left column = narrow metadata sidebar (e.g. PLOS ONE / eLife / PeerJ), right column = wide main text.
  // This can appear in both single-column and double-column pages.
  let hasSidebar = false;
  let sidebarSide: 'none' | 'right' | 'left' = 'none';
  let sidebarGutterX = 0;
  {
    // Find items that cluster on the right side (x-center > 60% of page) and are narrow.
    const bodyRawLines = filteredRawLines.filter(line => line[0].y >= firstBodyY - 5);
    const flatItems = bodyRawLines.flat();
    const narrowRight = flatItems.filter(it => {
      const center = it.x + it.width / 2;
      return center > minX + pageWidth * 0.55 && it.width < pageWidth * 0.45;
    });
    const narrowLeft = flatItems.filter(it => {
      const center = it.x + it.width / 2;
      return center < minX + pageWidth * 0.55 && it.width < pageWidth * 0.7;
    });
    const hasSidebarHeading = bodyRawLines
      .some(line => /^(sections?|contents?)$/i.test(composeLineText(line)));

    // In strong dual-column pages, sparse right-column lines can look like a sidebar.
    // Only allow sidebar inference there when we have explicit sidebar heading cues.
    const sidebarEnabledByProfile = _activeLayoutProfile.enableSidebarDetection || hasSidebarHeading;
    const sidebarAllowedInDualColumn = _activeLayoutProfile.columnMode !== 'single' && sidebarEnabledByProfile && (!isDoubleColumn || hasSidebarHeading || splitRatio < 0.35);

    if (sidebarAllowedInDualColumn && narrowRight.length >= 3 && narrowLeft.length > narrowRight.length) {
      // Find the gap between left and right clusters.
      const leftMaxX = Math.max(...narrowLeft.map(it => it.x + it.width));
      const rightMinX = Math.min(...narrowRight.map(it => it.x));
      if (rightMinX - leftMaxX > GUTTER_MIN_WIDTH && (hasSidebarHeading || narrowRight.length <= narrowLeft.length * 0.55)) {
        hasSidebar = true;
        sidebarSide = 'right';
        sidebarGutterX = (leftMaxX + rightMinX) / 2;
        console.log('[ChunZen] Sidebar detected (right), gutterX:', sidebarGutterX, 'isDoubleColumn=', isDoubleColumn);
      }
    }

    // Symmetric left-rail metadata sidebar detection (PLOS ONE, eLife, PeerJ, etc.)
    // Scan [20%, 42%] of content width for the widest vertical gutter with ~0 crossing items.
    if (!hasSidebar && !isDoubleColumn && _activeLayoutProfile.columnMode !== 'single' && flatItems.length >= 12) {
      const scanItems = flatItems.filter(it => it.y < viewport.height * 0.92);
      const scanStart = Math.floor(minX + pageWidth * 0.20);
      const scanEnd = Math.ceil(minX + pageWidth * 0.42);
      const maxCrossingAllowed = Math.max(0, Math.floor(scanItems.length * 0.015));
      let bestRunStart = -1;
      let bestRunEnd = -1;
      let curRunStart = -1;
      for (let gx = scanStart; gx <= scanEnd; gx += 2) {
        let crossing = 0;
        for (const it of scanItems) {
          if (it.x < gx && it.x + it.width > gx) {
            crossing++;
            if (crossing > maxCrossingAllowed) break;
          }
        }
        if (crossing <= maxCrossingAllowed) {
          if (curRunStart < 0) curRunStart = gx;
          if (gx - curRunStart > bestRunEnd - bestRunStart) {
            bestRunStart = curRunStart;
            bestRunEnd = gx;
          }
        } else {
          curRunStart = -1;
        }
      }

      if (bestRunStart >= 0 && bestRunEnd - bestRunStart >= GUTTER_MIN_WIDTH) {
        const candidateGutter = (bestRunStart + bestRunEnd) / 2;
        const leftRailItems = scanItems.filter(it => it.x + it.width <= candidateGutter + 1);
        const rightMainItems = scanItems.filter(it => it.x >= candidateGutter - 1);
        const leftChars = leftRailItems.reduce((sum, it) => sum + it.str.trim().length, 0);
        const rightChars = rightMainItems.reduce((sum, it) => sum + it.str.trim().length, 0);
        if (leftRailItems.length >= 4 && rightMainItems.length >= 6 && rightChars > leftChars) {
          const leftLineYs: number[] = [];
          const rightLineYs: number[] = [];
          let maxRightLineWidth = 0;
          for (const line of bodyRawLines) {
            if (line[0].y >= viewport.height * 0.92) continue;
            const lItems = line.filter(it => it.x + it.width <= candidateGutter + 1);
            const rItems = line.filter(it => it.x >= candidateGutter - 1);
            if (lItems.length > 0) leftLineYs.push(line[0].y);
            if (rItems.length > 0) {
              rightLineYs.push(line[0].y);
              const rW = (rItems[rItems.length - 1].x + rItems[rItems.length - 1].width) - rItems[0].x;
              if (rW > maxRightLineWidth) maxRightLineWidth = rW;
            }
          }
          const overlappingLeftLines = leftLineYs.filter(ly => rightLineYs.some(ry => Math.abs(ly - ry) < 24)).length;
          if (
            leftLineYs.length >= 4 &&
            rightLineYs.length >= 8 &&
            maxRightLineWidth >= pageWidth * 0.45 &&
            overlappingLeftLines >= 3
          ) {
            hasSidebar = true;
            sidebarSide = 'left';
            sidebarGutterX = candidateGutter;
            console.log('[ChunZen] Sidebar detected (left), gutterX:', sidebarGutterX);
          }
        }
      }
    }
  }
  const effectiveIsDoubleColumn = _activeLayoutProfile.columnMode === 'single' ? false : isDoubleColumn;
  let effectiveGutters = hasSidebar
    ? [sidebarGutterX]
    : (effectiveIsDoubleColumn ? [midX] : []);
  let detectedColumnsCount = (hasSidebar || effectiveIsDoubleColumn) ? 2 : 1;
  const baselineHasSidebar = hasSidebar;
  const baselineSidebarSide = sidebarSide;
  const baselineSidebarGutterX = sidebarGutterX;
  const baselineEffectiveGutters = [...effectiveGutters];
  const baselineDetectedColumnsCount = detectedColumnsCount;
  let modelHintsApplied = false;

  const hints = options?.layoutHints;
  if (hints) {
    modelHintsApplied = true;
    if (typeof hints.sidebarGutterX === 'number' && Number.isFinite(hints.sidebarGutterX)) {
      hasSidebar = true;
      sidebarSide = hints.sidebarGutterX < minX + pageWidth * 0.42 ? 'left' : 'right';
      sidebarGutterX = hints.sidebarGutterX;
      effectiveGutters = [sidebarGutterX];
      detectedColumnsCount = Math.max(detectedColumnsCount, 2);
    }
    if (Array.isArray(hints.gutters) && hints.gutters.length > 0) {
      const normalized = hints.gutters
        .filter((g) => Number.isFinite(g))
        .map((g) => Number(g))
        .sort((a, b) => a - b);
      if (normalized.length > 0) {
        effectiveGutters = normalized;
        detectedColumnsCount = Math.max(detectedColumnsCount, Math.min(2, normalized.length + 1));
      }
    }
    if (typeof hints.columnsCount === 'number' && Number.isFinite(hints.columnsCount)) {
      detectedColumnsCount = Math.max(1, Math.min(2, Math.round(hints.columnsCount)));
    }
  }
  // Low-confidence fallback: if model hints don't have enough geometric support,
  // revert to baseline pdf.js rule detection.
  if (modelHintsApplied && effectiveGutters.length > 0) {
    const bestSupport = effectiveGutters.reduce((best, g) => {
      return Math.max(best, computeGutterSupport(filteredRawLines, g, GUTTER_MIN_WIDTH));
    }, 0);
    const minSupport = Math.max(3, Math.floor(filteredRawLines.length * 0.06));
    const columnEvidence = effectiveGutters.length === 0
      ? 0
      : computeColumnEvidenceByLines(filteredRawLines, effectiveGutters[0], pageWidth);
    if (bestSupport < minSupport || columnEvidence < 0.18) {
      hasSidebar = baselineHasSidebar;
      sidebarSide = baselineSidebarSide;
      sidebarGutterX = baselineSidebarGutterX;
      effectiveGutters = [...baselineEffectiveGutters];
      detectedColumnsCount = baselineDetectedColumnsCount;
    }
  }
    // Guard rail: current production parser only supports reliable single/double-column reconstruction.
  // If model returns multiple gutters, keep the strongest one to avoid pseudo-3-column fragmentation.
  if (!hasSidebar && effectiveGutters.length > 1) {
    const scored = effectiveGutters.map((g) => ({
      gutter: g,
      score: computeGutterSupport(filteredRawLines, g, GUTTER_MIN_WIDTH)
    }));
    scored.sort((a, b) => b.score - a.score);
    effectiveGutters = scored.length > 0 ? [scored[0].gutter] : [];
  }

  // Pass 2: Split lines into segments & assign column indices
  const segments: LineSegment[] = [];
  for (const line of filteredRawLines) {
    if (line.length === 0) continue;
    const lineLeft = line[0].x;
    const lineRight = line[line.length - 1].x + line[line.length - 1].width;
    const rawLineWidth = lineRight - lineLeft;
    const lineY = line[0].y;

    const splitIndices = new Set<number>();
    
    const inLineDoubleColumnZone =
      !effectiveIsDoubleColumn ||
      expandedZones.length === 0 ||
      expandedZones.some(zone => lineY >= zone.minY && lineY <= zone.maxY);

    // Only allow splits and column assignments below body separator (firstBodyY - 5),
    // or below the top running header for asymmetric left-rail layouts (PLOS ONE / eLife).
    const splitStartY = sidebarSide === 'left' ? Math.min(firstBodyY - 5, viewport.height * 0.12) : firstBodyY - 5;
    if (lineY >= splitStartY && effectiveGutters.length > 0 && inLineDoubleColumnZone && (!hasSidebar || sidebarSide === 'left' || rawLineWidth < pageWidth * 0.72)) {
      // Prefer splitting around detected gutters so same-Y multi-column content doesn't get merged.
      for (let j = 0; j < line.length - 1; j++) {
        const item1 = line[j];
        const item2 = line[j + 1];
        const rightSide1 = item1.x + item1.width;
        const leftSide2 = item2.x;
        const gapWidth = leftSide2 - rightSide1;
        for (const gutterX of effectiveGutters) {
          const crossesGutter =
            rightSide1 <= gutterX + 3 &&
            leftSide2 >= gutterX - 3;
          if (crossesGutter && gapWidth > Math.max(GUTTER_MIN_WIDTH, item2.height * 0.6)) {
            splitIndices.add(j);
          }
        }
      }
    }

    if (lineY >= firstBodyY - 5 && splitIndices.size === 0 && effectiveIsDoubleColumn && inLineDoubleColumnZone) {
      for (let j = 0; j < line.length - 1; j++) {
        const item1 = line[j];
        const item2 = line[j + 1];
        const rightSide1 = item1.x + item1.width;
        const leftSide2 = item2.x;
        const gapWidth = leftSide2 - rightSide1;
        const gapMid = (rightSide1 + leftSide2) / 2;

        if (gapWidth > GUTTER_MIN_WIDTH && Math.abs(gapMid - midX) < centerRange) {
          splitIndices.add(j);
          break;
        }
      }
    }

    if (splitIndices.size > 0) {
      const sortedSplitIndices = [...splitIndices].sort((a, b) => a - b);
      let start = 0;
      for (const splitIndex of sortedSplitIndices) {
        const part = line.slice(start, splitIndex + 1);
        if (part.length > 0) {
          const partSeg = createSegment(part, lineY >= splitStartY ? estimateColumnIndex(part, effectiveGutters, pageWidth) : 0, styles, commonObjs);
          segments.push(partSeg);
        }
        start = splitIndex + 1;
      }
      const tail = line.slice(start);
      if (tail.length > 0) {
        const tailSeg = createSegment(tail, lineY >= splitStartY ? estimateColumnIndex(tail, effectiveGutters, pageWidth) : 0, styles, commonObjs);
        segments.push(tailSeg);
      }
    } else {
      // Determine single line column index
      const first = line[0];
      const last = line[line.length - 1];
      const lineRight = last.x + last.width;
      const lineLeft = first.x;
      const lineWidth = lineRight - lineLeft;
      const lineCenter = (lineLeft + lineRight) / 2;

      let colIndex = -1;
      if (lineY >= splitStartY) {
        if (hasSidebar) {
          if (sidebarSide === 'left') {
            if (lineRight <= sidebarGutterX + 5 && lineWidth < pageWidth * 0.42) {
              colIndex = 0; // Sidebar (left)
            } else if (lineLeft >= sidebarGutterX - 5) {
              colIndex = 1; // Main text (right)
            }
          } else {
            // Sidebar layout (right): assign by x-position relative to detected gutter.
            // Only assign to col 1 if the line is to the right of the gutter and narrow.
            if (lineLeft >= sidebarGutterX - 5 && lineWidth < pageWidth * 0.45) {
              colIndex = 1; // Sidebar (right)
            } else if (lineRight <= sidebarGutterX + 5 || lineWidth >= pageWidth * 0.65) {
              colIndex = 0; // Main text (left) or full-width
            }
          }
          // lineWidth between 0.45 and 0.65 of pageWidth stays colIndex = -1 (full-width)
        } else if (effectiveIsDoubleColumn) {
          // In a dual-column layout, restrict column 0/1 to lines inside a DoubleColumnZone.
          const inDoubleColumnZone = expandedZones.some(zone => lineY >= zone.minY && lineY <= zone.maxY);
          const prevSeg = segments.length > 0 ? segments[segments.length - 1] : undefined;
          const isTrailingFullWidthLine =
            !inDoubleColumnZone &&
            !!prevSeg &&
            prevSeg.columnIndex === -1 &&
            lineY - prevSeg.y <= Math.max(prevSeg.height, first.height) * 1.85 &&
            Math.abs(lineLeft - prevSeg.x) <= Math.max(first.height * 2, 16);

          if (inDoubleColumnZone && lineWidth < pageWidth * 0.55) {
            colIndex = lineCenter < midX ? 0 : 1;
          } else if (!isTrailingFullWidthLine) {
            // Fallback: if not inside double column zone and not continuing a full-width paragraph,
            // a line confined to one side of the center gutter is treated as a column line.
            if (lineRight <= midX - 5) {
              colIndex = 0;
            } else if (lineLeft >= midX + 5) {
              colIndex = 1;
            }
          }
        } else if (effectiveGutters.length > 0 && lineWidth < pageWidth * 0.82) {
          colIndex = estimateColumnIndex(line, effectiveGutters, pageWidth);
        }
      }
      segments.push(createSegment(line, colIndex, styles, commonObjs));
    }
  }

  // 6. Segment ordering (reading flow reconstruction + horizontal rule barriers)
  const effectiveRules = normalizeHorizontalRuleBarriers(horizontalRules, viewport.width, viewport.height, firstBodyY);
  const orderedSegments = orderSegmentsWithHorizontalBarriers(
    segments,
    effectiveRules,
    hasSidebar,
    detectedColumnsCount,
    sidebarSide
  );

  // 7. Dehyphenate segments in-place
  for (let i = 0; i < orderedSegments.length - 1; i++) {
    const current = orderedSegments[i];
    const next = orderedSegments[i + 1];
    // 表格末列的独立 "-" 不是断词，不能把下一行的 Table 移进单元格。
    if (current.columnIndex === next.columnIndex && current.flowBand === next.flowBand &&
        /[\p{L}\d]-$/u.test(current.str) && !isFigureCaptionSegment(next)) {
      const firstWordMatch = next.str.match(/^([a-zA-Z0-9]+)/);
      if (firstWordMatch) {
        const firstWord = firstWordMatch[1];
        const keepHyphen = shouldPreserveHyphen(current.str, firstWord);
        current.str = (keepHyphen ? current.str : current.str.slice(0, -1)) + firstWord;
        next.str = next.str.slice(firstWord.length).trim();

        // Mutate corresponding ColLayoutItems in-place to keep them in sync with logical string
        if (current.items.length > 0 && next.items.length > 0) {
          const lastItem = current.items[current.items.length - 1];
          const firstItem = next.items[0];

          if (lastItem.str.endsWith('-')) {
            lastItem.str = (keepHyphen ? lastItem.str : lastItem.str.slice(0, -1)) + firstWord;
          } else {
            lastItem.str += (keepHyphen ? '-' : '') + firstWord;
          }

          if (firstItem.str.startsWith(firstWord)) {
            firstItem.str = firstItem.str.slice(firstWord.length);
          } else {
            const idx = firstItem.str.indexOf(firstWord);
            if (idx !== -1) {
              firstItem.str = firstItem.str.slice(0, idx) + firstItem.str.slice(idx + firstWord.length);
            }
          }
        }
      }
    }
  }

  // 7b. Compute column left margins for indent detection
  const columnMargins = new Map<number, { left: number; width: number }>();
  for (const seg of orderedSegments) {
    if (seg.columnIndex < 0) continue;
    const key = seg.columnIndex;
    if (!columnMargins.has(key)) {
      columnMargins.set(key, { left: seg.x, width: seg.width });
    } else {
      const entry = columnMargins.get(key)!;
      entry.left = Math.min(entry.left, seg.x);
    }
  }

  // 8. Two-pass: detect structural blocks, then segment into paragraphs
  let mergedLogicalParas: LogicalParagraph[] = [];
  let blocks: StructuralBlock[] | null = null;

  // 显式粗体转常规字体时保留标题边界，避免 scRNA-seq 等小写开头的标题并入正文。
  const endsBoldHeading = (line: ColLayoutItem[], next: ColLayoutItem[]) =>
    line.length > 0 && !/[.!?。！？]$/.test(line[line.length - 1].str.trim()) &&
    isMostlyExplicitBold(line, styles, commonObjs) && !isMostlyExplicitBold(next, styles, commonObjs);

  if (hasStructure && paragraphBoundaries && paragraphBoundaries.length > 0) {
    let nextParaId = 0;

    // 1. Create a list of blocks (structured and gaps)
    interface PageBlock {
      type: 'structured' | 'gap';
      start: number; // index in items
      end: number;   // index in items
      role?: 'p' | 'heading' | 'figure' | 'table' | 'other';
      rawTag?: string;
    }

    const pageBlocks: PageBlock[] = [];
    let currentIdx = 0;
    for (const b of paragraphBoundaries) {
      if (b.start > currentIdx) {
        pageBlocks.push({
          type: 'gap',
          start: currentIdx,
          end: b.start,
        });
      }
      pageBlocks.push({
        type: 'structured',
        start: b.start,
        end: b.end,
        role: b.role,
        rawTag: b.rawTag,
      });
      currentIdx = b.end;
    }
    if (currentIdx < items.length) {
      pageBlocks.push({
        type: 'gap',
        start: currentIdx,
        end: items.length,
      });
    }

    // 2. Process each block
    for (const block of pageBlocks) {
      const rangeItems = items.slice(block.start, block.end);
      
      // Transform rangeItems to ColLayoutItems in layout coords
      const transformedItems: ColLayoutItem[] = [];
      let blockPendingSpace: { x: number; y: number } | null = null;
      for (const item of rangeItems) {
        if (!item.str) {
          if (item.hasEOL) blockPendingSpace = null;
          continue;
        }
        const tx = pdfjs().Util.transform(viewport.transform, item.transform);
        if (!tx || isNaN(tx[4]) || isNaN(tx[5])) {
          blockPendingSpace = null;
          continue;
        }
        if (tx[5] < headerY || tx[5] > footerY) {
          blockPendingSpace = null;
          continue;
        }
        if (!item.str.trim()) {
          if (/^\s+$/.test(item.str) && !item.hasEOL) {
            blockPendingSpace = { x: tx[4], y: tx[5] };
          } else {
            blockPendingSpace = null;
          }
          continue;
        }
        if (isMathArtifact(item.str)) {
          blockPendingSpace = null;
          continue;
        }
        
        const scaledH = item.height * viewport.scale;
        if ((options?.pageNumber === 1) && isAffiliationClutter(item.str, scaledH)) {
          blockPendingSpace = null;
          continue;
        }
        
        const w = item.width * viewport.scale;
        if (isRightEdgeWatermarkToken(item.str, tx[4], tx[5], w, scaledH, viewport.width, rightEdgeNoiseZones)) {
          blockPendingSpace = null;
          continue;
        }

        const hasPendingSpaceSameLine =
          blockPendingSpace !== null &&
          Math.abs(tx[5] - blockPendingSpace.y) <= LINE_THRESHOLD &&
          tx[4] >= blockPendingSpace.x - 0.5 &&
          tx[4] - blockPendingSpace.x < viewport.width * 0.25;
        const spaceBefore = hasPendingSpaceSameLine || /^\s/.test(item.str);

        transformedItems.push({
          str: item.str.trim(),
          x: tx[4],
          y: tx[5],
          width: w,
          height: scaledH,
          fontName: item.fontName || '',
          ...(spaceBefore ? { spaceBefore: true } : {})
        });

        if (/\s$/.test(item.str) && !item.hasEOL) {
          blockPendingSpace = { x: tx[4] + w, y: tx[5] };
        } else {
          blockPendingSpace = null;
        }
      }

      if (transformedItems.length === 0) continue;

      // Keep per-block text items in visual reading order before line grouping.
      // Tagged PDFs can provide items in content-stream order, which may interleave columns.
      transformedItems.sort((a, b) => {
        if (Math.abs(a.y - b.y) > 4) return a.y - b.y;
        return a.x - b.x;
      });

      // Group into lines by Y coordinate
      const rawLines: ColLayoutItem[][] = [];
      let currentLine: ColLayoutItem[] = [];
      let currentY: number | null = null;
      const BLOCK_LINE_THRESHOLD = LINE_THRESHOLD; // 复用随 viewport.scale 缩放的阈值

      for (const item of transformedItems) {
        if (currentY === null || Math.abs(item.y - currentY) <= BLOCK_LINE_THRESHOLD) {
          currentLine.push(item);
          currentY = currentY === null ? item.y : (currentY + item.y) / 2;
        } else {
          if (currentLine.length) rawLines.push(currentLine.sort((a, b) => a.x - b.x));
          currentLine = [item];
          currentY = item.y;
        }
      }
      if (currentLine.length) rawLines.push(currentLine.sort((a, b) => a.x - b.x));

      // Dehyphenate lines in-place
      for (let i = 0; i < rawLines.length - 1; i++) {
        const curLine = rawLines[i];
        const nxtLine = rawLines[i + 1];
        if (curLine.length === 0 || nxtLine.length === 0) continue;
        const lastItem = curLine[curLine.length - 1];
        const firstItem = nxtLine[0];
        if (/[\p{L}\d]-$/u.test(lastItem.str)) {
          const firstWordMatch = firstItem.str.match(/^([a-zA-Z0-9]+)/);
          if (firstWordMatch) {
            const firstWord = firstWordMatch[1];
            const keepHyphen = shouldPreserveHyphen(composeLineText(curLine), firstWord);
            lastItem.str = (keepHyphen ? lastItem.str : lastItem.str.slice(0, -1)) + firstWord;
            if (firstItem.str.startsWith(firstWord)) {
              firstItem.str = firstItem.str.slice(firstWord.length);
            } else {
              const idx = firstItem.str.indexOf(firstWord);
              if (idx !== -1) {
                firstItem.str = firstItem.str.slice(0, idx) + firstItem.str.slice(idx + firstWord.length);
              }
            }
          }
        }
      }

      // Filter out empty items
      const filteredLines = rawLines.map(line => line.filter(it => it.str.trim() !== '')).filter(line => line.length > 0);
      if (filteredLines.length === 0) continue;

      if (block.type === 'structured' && block.role !== 'p') {
        // Keep explicitly tagged headings, figures and tables intact.
        const allText = filteredLines.map(line => composeFormattedLineText(line, styles, commonObjs)).join(' ').replace(/\s+/g, ' ').trim();
        const allItems = filteredLines.flat();
        if (allText) {
          const blockType = mapRoleToBlockType(block.role);
          const para: LogicalParagraph = {
            id: `p-${nextParaId++}`,
            text: allText,
            items: allItems,
            section: 'left', // assigned below
            blockType
          };
          assignLayoutToParagraph(
            para,
            pageWidth,
            midX,
            isDoubleColumn,
            expandedZones,
            hasSidebar,
            sidebarGutterX,
            effectiveGutters,
            firstBodyY,
            sidebarSide
          );
          mergedLogicalParas.push(para);
        }
      } else {
        // Tagged body paragraphs also need the bold-to-body boundary.
        let paraLines: ColLayoutItem[][] = [];
        let prevLineY: number | null = null;
        
        const flushPara = (blockType: BlockType = block.role === 'p' ? 'body' : 'unknown') => {
          if (paraLines.length === 0) return;
          const text = paraLines.map(line => composeFormattedLineText(line, styles, commonObjs)).join(' ').replace(/\s+/g, ' ').trim();
          const items = paraLines.flat();
          if (text) {
            const para: LogicalParagraph = {
              id: `p-${nextParaId++}`,
              text,
              items,
              section: 'left',
              blockType
            };
            assignLayoutToParagraph(
              para,
              pageWidth,
              midX,
              isDoubleColumn,
              expandedZones,
              hasSidebar,
              sidebarGutterX,
              effectiveGutters,
              firstBodyY,
              sidebarSide
            );
            mergedLogicalParas.push(para);
          }
          paraLines = [];
        };

        for (const line of filteredLines) {
          const lineY = line[0].y;
          const lineH = line[0].height;
          if (paraLines.length && endsBoldHeading(paraLines[paraLines.length - 1], line)) {
            flushPara(paraLines.every(row => isMostlyExplicitBold(row, styles, commonObjs)) ? 'heading' : undefined);
          } else if (block.type === 'gap' && prevLineY !== null && Math.abs(lineY - prevLineY) > lineH * 1.6) {
            flushPara();
          }
          paraLines.push(line);
          prevLineY = lineY;
        }
        flushPara();
      }
    }
  } else {
    const abstractLines = findAbstractLines(orderedSegments, (options?.pageNumber ?? 1) === 1 ? firstBodyY : 0);
    blocks = detectStructuralBlocks(orderedSegments, columnMargins, pageWidth, endsBoldHeading, abstractLines,
      items => isMostlyExplicitBold(items, styles, commonObjs));

    // Keep isolated small-font labels inside figure frames as standalone paragraphs
    // instead of letting body/table row merging fuse separate diagram callouts.
    if (figureFrames.length > 0 && smallLabelH > 0) {
      const isTinyLabelSeg = (seg: LineSegment): boolean => {
        const clean = seg.str.replace(/<[^>]+>/g, '').trim();
        const cy = seg.y + seg.height / 2;
        return clean.length > 0 && clean.length <= 32 && seg.items.length > 0 &&
          seg.items.every(it => it.height <= smallLabelH) &&
          figureFrames.some(f => cy >= f.y && cy <= f.y + f.height);
      };
      const expandedBlocks: StructuralBlock[] = [];
      for (const block of blocks) {
        if (block.type !== 'body' && block.type !== 'table' && block.type !== 'unknown') {
          expandedBlocks.push(block);
          continue;
        }
        const tinySegs = block.segments.filter(isTinyLabelSeg);
        if (tinySegs.length < 3) {
          expandedBlocks.push(block);
          continue;
        }
        const tinySet = new Set(tinySegs);
        const rest = block.segments.filter(seg => !tinySet.has(seg));
        if (rest.length > 0) expandedBlocks.push({ type: block.type, segments: rest });
        for (const seg of tinySegs) expandedBlocks.push({ type: 'unknown', segments: [seg] });
      }
      blocks = expandedBlocks;
    }

    const logicalParas: LogicalParagraph[] = [];
    let paraId = 0;
    for (const block of blocks) {
      const result = segmentBlockIntoParas(block, columnMargins, pageWidth, paraId);
      for (const para of result.paras) {
        para.blockType = block.type;
        logicalParas.push(para);
      }
      paraId = result.nextParaId;
    }
    mergedLogicalParas = mergeOverSplitBodyParagraphs(logicalParas);
  }

  // 8a. Post-pass: re-attach standalone hanging reference numbers (e.g. "23.",
  // "[23]", "23") that ended up as their own paragraph after tagged/structured
  // extraction or slightly offset baselines.
  mergedLogicalParas = mergeStandaloneReferenceNumberParagraphs(mergedLogicalParas);

  // 8b. Post-pass: classify title/authors/headers/abstracts from top region (y < firstBodyY - 5)
  const FIGURE_TITLE_RE =
    /^(?:fig(?:ure)?\.?|extended\s+data\s+fig(?:ure)?\.?|supplementary\s+fig(?:ure)?\.?|图)\s*[sS]?\d+/i;
  const isFigureCaptionOrTitlePara = (para: LogicalParagraph): boolean => {
    if (para.blockType === 'figure-caption') return true;
    const t = para.text.trim();
    if (!FIGURE_TITLE_RE.test(t)) return false;
    if (/^(?:fig(?:ure)?\.?|extended\s+data\s+fig(?:ure)?\.?|supplementary\s+fig(?:ure)?\.?)\s*[sS]?\d+[A-Za-z]?\s*,/i.test(t)) {
      return false;
    }
    return true;
  };
  const allowTitleAuthors = options?.pageNumber === undefined || options.pageNumber === 1;

  const topParas = mergedLogicalParas.filter(p => {
    const avgY = p.items.reduce((sum, it) => sum + it.y, 0) / (p.items.length || 1);
    return avgY < firstBodyY - 5;
  });

  let titlePara: LogicalParagraph | null = null;
  let maxFontSize = 0;

  if (allowTitleAuthors) {
    for (const p of topParas) {
      if (isFigureCaptionOrTitlePara(p)) continue;
      const text = p.text.trim();
      const lowerText = text.toLowerCase();
      const isHeaderOrMetadataCandidate =
        lowerText.includes('sciencedirect') ||
        /^(?:research\s+|original\s+|review\s+|mini-?review\s+)?articles?$/i.test(text) ||
        lowerText.includes('consensus statement') ||
        lowerText.includes('check for updates') ||
        lowerText.includes('downloaded') ||
        lowerText.includes('http') ||
        /\b(?:vol\.|volume)\s*\d+/i.test(text) ||
        /\bissue\s*\d+/i.test(text) ||
        lowerText.includes('copyright') ||
        lowerText.includes('©') ||
        lowerText.includes('issn');

      if (isHeaderOrMetadataCandidate) {
        continue;
      }

      const fontSize = p.items.reduce((sum, it) => sum + it.height, 0) / (p.items.length || 1);
      if (fontSize > maxFontSize) {
        maxFontSize = fontSize;
        titlePara = p;
      }
    }
  }

  const titleY = titlePara ? titlePara.items.reduce((sum, it) => sum + it.y, 0) / (titlePara.items.length || 1) : 0;

  for (const p of mergedLogicalParas) {
    const avgY = p.items.reduce((sum, it) => sum + it.y, 0) / (p.items.length || 1);
    if (avgY < firstBodyY - 5) {
      if (isFigureCaptionOrTitlePara(p)) {
        p.blockType = 'figure-caption';
        continue;
      }
      if (!allowTitleAuthors) {
        const text = p.text.trim();
        const words = text.split(/\s+/).filter(Boolean);
        const lowerText = text.toLowerCase();
        const looksLongBodyProse =
          text.length > 110 &&
          words.length >= 18 &&
          !/^https?:\/\//i.test(text) &&
          !lowerText.includes('downloaded from') &&
          !lowerText.includes('copyright') &&
          !lowerText.includes('sciencedirect');
        const isHardMetadata =
          lowerText.includes('downloaded from') ||
          /^https?:\/\//i.test(text) ||
          lowerText.includes('doi.org') ||
          /\bdoi\s*:/i.test(text) ||
          /\bissn\b/i.test(text) ||
          lowerText.includes('published by') ||
          lowerText.includes('copyright');
        const isSoftMetadata =
          /\b(?:elsevier|springer|nature\s+(?:communications|medicine|biotechnology|genetics|methods|reviews|protocols)|cell\s+press)\b/i.test(text) ||
          /\b(?:vol\.|volume)\s*\d+/i.test(text) ||
          /\bissue\s*\d+/i.test(text);
        const isMetadata = isHardMetadata || (!looksLongBodyProse && isSoftMetadata);
        if ((avgY < viewport.height * 0.08 && !looksLongBodyProse) || isMetadata) {
          p.blockType = 'header';
        } else if (!p.blockType || p.blockType === 'unknown' || p.blockType === 'title' || p.blockType === 'authors') {
          p.blockType = 'body';
        }
        continue;
      }
      if (p === titlePara) {
        p.blockType = 'title';
      } else if (avgY < titleY) {
        const text = p.text.trim();
        const words = text.split(/\s+/).filter(Boolean);
        const lowerText = text.toLowerCase();
        const looksLongBodyProse =
          text.length > 110 &&
          words.length >= 18 &&
          !/^https?:\/\//i.test(text) &&
          !lowerText.includes('downloaded from') &&
          !lowerText.includes('copyright') &&
          !lowerText.includes('sciencedirect');
        p.blockType = looksLongBodyProse ? 'body' : 'header';
      } else {
        const text = p.text.trim();
        const lowerText = text.toLowerCase();

        // Check if it is metadata/download stamp
        const isMetadata =
          lowerText.includes('downloaded') ||
          lowerText.includes('http') ||
          lowerText.includes('doi:') ||
          lowerText.includes('doi.org') ||
          lowerText.includes('issn') ||
          lowerText.includes('published by') ||
          lowerText.includes('elsevier') ||
          lowerText.includes('springer') ||
          lowerText.includes('nature') ||
          lowerText.includes('volume') ||
          lowerText.includes('issue');

        // Check if it is affiliation / footnote
        const isAffiliationOrFootnote =
          lowerText.includes('university') ||
          lowerText.includes('department of') ||
          lowerText.includes('institute') ||
          lowerText.includes('school of') ||
          lowerText.includes('hospital') ||
          lowerText.includes('laboratory') ||
          lowerText.includes('correspondence to') ||
          lowerText.includes('e-mail:') ||
          lowerText.includes('email:') ||
          lowerText.includes('@') ||
          lowerText.includes('contributed equally') ||
          lowerText.includes('creative commons') ||
          lowerText.includes('license');

        if (isMetadata || isAffiliationOrFootnote) {
          p.blockType = 'header';
        } else if (isLikelyAuthorList(text)) {
          p.blockType = 'authors';
        } else {
          // Subtitle or Abstract/Summary in the top region
          p.blockType = 'body';
        }
      }
    } else {
      if (!p.blockType || p.blockType === 'unknown' || p.blockType === 'body') {
        p.blockType = 'body';
      }
    }
    if (
      (p.blockType === 'body' || p.blockType === 'heading') &&
      isStandaloneFormula(p.text)
    ) {
      p.blockType = 'formula';
    }
  }

  // 8c. Absorb tiny floating fraction numerators/denominators (e.g. "1" above / "2" below
  // a display equation) into their adjacent formula block so they don't render as stray lines.
  const isTinyFormulaFragment = (para: LogicalParagraph): boolean => {
    if (para.blockType === 'formula' || para.blockType === 'figure-caption' || para.blockType === 'title' || para.blockType === 'authors') {
      return false;
    }
    const clean = para.text.replace(/<[^>]+>/g, '').trim();
    return clean.length >= 1 && clean.length <= 4 && /^[0-9a-zA-Zθφϕπβγσλμ()+\-−]+$/.test(clean);
  };
  const isNearFormula = (frag: LogicalParagraph, formula: LogicalParagraph): boolean => {
    if (!frag.items.length || !formula.items.length) return false;
    const fMinX = Math.min(...formula.items.map(it => it.x));
    const fMaxX = Math.max(...formula.items.map(it => it.x + it.width));
    const fMinY = Math.min(...formula.items.map(it => it.y));
    const fMaxY = Math.max(...formula.items.map(it => it.y + it.height));
    const pMinX = Math.min(...frag.items.map(it => it.x));
    const pMaxX = Math.max(...frag.items.map(it => it.x + it.width));
    const pMinY = Math.min(...frag.items.map(it => it.y));
    const pMaxY = Math.max(...frag.items.map(it => it.y + it.height));
    const xInside = pMaxX >= fMinX - 24 && pMinX <= fMaxX + 24;
    const yGap = pMaxY < fMinY ? fMinY - pMaxY : (pMinY > fMaxY ? pMinY - fMaxY : 0);
    return xInside && yGap <= 18;
  };
  const absorbedFormulaFrags = new Set<number>();
  for (let idx = 0; idx < mergedLogicalParas.length; idx++) {
    const formula = mergedLogicalParas[idx];
    if (formula.blockType !== 'formula') continue;
    if (idx > 0 && !absorbedFormulaFrags.has(idx - 1) && isTinyFormulaFragment(mergedLogicalParas[idx - 1]) && isNearFormula(mergedLogicalParas[idx - 1], formula)) {
      absorbedFormulaFrags.add(idx - 1);
      formula.items = [...mergedLogicalParas[idx - 1].items, ...formula.items];
    }
    if (idx + 1 < mergedLogicalParas.length && !absorbedFormulaFrags.has(idx + 1) && isTinyFormulaFragment(mergedLogicalParas[idx + 1]) && isNearFormula(mergedLogicalParas[idx + 1], formula)) {
      absorbedFormulaFrags.add(idx + 1);
      formula.items = [...formula.items, ...mergedLogicalParas[idx + 1].items];
    }
  }
  if (absorbedFormulaFrags.size > 0) {
    mergedLogicalParas = mergedLogicalParas.filter((_, idx) => !absorbedFormulaFrags.has(idx));
  }

  // 9. Render spans and compute paragraph bounding boxes
  const outputScale = options?.outputScale ?? 1;
  const sentenceMap = new Map<string, Sentence>();
  const spanToSentence = new Map<HTMLSpanElement, string>();
  const paragraphs: Paragraph[] = [];
  const sortedRuleMarkers = [...effectiveRules].sort((a, b) => a.y - b.y);

  let sentenceId = 0;
  let ruleCursor = 0;

  const emitRuleMarkersBefore = (y: number) => {
    while (ruleCursor < sortedRuleMarkers.length && sortedRuleMarkers[ruleCursor].y <= y) {
      const rule = sortedRuleMarkers[ruleCursor];
      const ruleWidth = Math.max(1, rule.x2 - rule.x1);
      paragraphs.push({
        id: `line-rule-${ruleCursor}`,
        text: '',
        x: rule.x1,
        y: rule.y,
        width: ruleWidth,
        height: Math.max(1, rule.thickness),
        fontSize: Math.max(1, rule.thickness),
        section: 'full',
        blockType: 'unknown',
        skipped: true,
        lineMarker: 'horizontal-rule',
        ruleX1: rule.x1,
        ruleX2: rule.x2,
      });
      ruleCursor++;
    }
  };

  for (const para of mergedLogicalParas) {
    if (!para.items.length) continue;

    const { x, y, width, height, fontSize } = computeParagraphMetrics(para.items);
    const skipReason = shouldSkipParagraphForTranslation(para, viewport.width, viewport.height, firstBodyY, hasSidebar, sidebarSide);
    const shouldSkip = skipReason !== null;

    const isBold = isParagraphBold(para, styles, commonObjs);

    const sentsList: Array<{ id: string; text: string }> = [];
    emitRuleMarkersBefore(y);

    if (!shouldSkip) {
      // Split paragraph into sentences for highlight/selection
      const sents = splitParagraphIntoSentences(para);
      for (const sent of sents) {
        if (!sent.text || sent.text.length < 5) continue;
        const sid = String(sentenceId++);
        sentsList.push({ id: sid, text: sent.text });
        const spans: HTMLSpanElement[] = [];

        for (const item of sent.items) {
          const span = document.createElement('span');
          span.textContent = item.str;
          span.dataset.sentenceId = sid;
          span.dataset.paragraphId = para.id;
          span.style.left = item.x * outputScale + 'px';
          span.style.top = item.y * outputScale + 'px';
          span.style.fontSize = item.height * outputScale + 'px';
          container.appendChild(span);
          spans.push(span);
          spanToSentence.set(span, sid);
        }

        sentenceMap.set(sid, { id: sid, text: sent.text, spans });
      }
    }

    paragraphs.push({
      id: para.id,
      text: para.text,
      x,
      y,
      width,
      height,
      fontSize,
      section: para.section,
      columnIndex: para.columnIndex,
      sentences: sentsList.length > 0 ? sentsList : undefined,
      bold: isBold || undefined,
      blockType: para.blockType,
      skipped: shouldSkip,
      skipReason: skipReason ?? undefined,
    });
  }
  emitRuleMarkersBefore(Number.POSITIVE_INFINITY);
  if (outputScale !== 1) {
    for (const p of paragraphs) {
      p.x *= outputScale;
      p.y *= outputScale;
      p.width *= outputScale;
      p.height *= outputScale;
      p.fontSize *= outputScale;
      if (p.ruleX1 !== undefined) p.ruleX1 *= outputScale;
      if (p.ruleX2 !== undefined) p.ruleX2 *= outputScale;
    }
  }

  // Debug: log font names and block types
  console.log('[ChunZen] Font names:', [...fontNames]);
  if (blocks) {
    console.log('[ChunZen] Blocks:', blocks.map((b: StructuralBlock) => `${b.type}(${b.segments.length}segs)`));
  }
  console.log('[ChunZen] Paragraphs:', paragraphs.map(p => `${p.blockType || '?'} bold=${p.bold} "${p.text.slice(0, 50)}..."`));

  return {
    sentences: sentenceMap,
    spanToSentence,
    paragraphs,
    columnsCount: detectedColumnsCount
  };
}

/** 按字符数加权，超过一半使用粗体字体即视为粗体段落 */
function isMostlyBold(items: Array<{ str: string; fontName: string }>): boolean {
  let bold = 0;
  let total = 0;
  for (const it of items) {
    total += it.str.length;
    if (isBoldFont(it.fontName)) bold += it.str.length;
  }
  return total > 0 && bold / total > 0.5;
}

const boldFontName = /bold|heavy|black|demi|\.BI?$/i;

/** 仅当 fontName / PDF.js styles / commonObjs 明确声明粗体字重时返回 true */
function isExplicitBoldFont(fontName: string, styles?: Record<string, any>, commonObjs?: any): boolean {
  if (!fontName) return false;
  if (boldFontName.test(fontName)) return true;

  const style = styles?.[fontName];
  if (style?.fontFamily && boldFontName.test(style.fontFamily)) {
    return true;
  }

  if (commonObjs && typeof commonObjs.has === 'function' && commonObjs.has(fontName)) {
    try {
      const obj = commonObjs.get(fontName);
      if (obj) {
        if (obj.bold || obj.black) return true;
        if (obj.name && boldFontName.test(obj.name)) return true;
      }
    } catch {
      // Ignore unresolved font object errors
    }
  }

  return false;
}

function isMostlyExplicitBold(
  items: Array<{ str: string; fontName: string }>,
  styles?: Record<string, any>,
  commonObjs?: any
): boolean {
  let bold = 0;
  let total = 0;
  for (const it of items) {
    total += it.str.length;
    if (isExplicitBoldFont(it.fontName, styles, commonObjs)) bold += it.str.length;
  }
  return total > 0 && bold / total > 0.5;
}

/**
 * 段落级粗体判定：
 * - 明确声明粗体字重的字体直接采信；
 * - 频率回退推断仅用于非正文或短标签，避免在表格/参考文献主导的页面上把
 *   占比 < 6% 的普通正文续行、致谢或完整句子误判为粗体。
 */
function isParagraphBold(
  para: LogicalParagraph,
  styles?: Record<string, any>,
  commonObjs?: any
): boolean {
  if (isMostlyExplicitBold(para.items, styles, commonObjs)) return true;
  if (!isMostlyBold(para.items)) return false;

  if (para.blockType === 'body' || para.blockType === 'reference') {
    const trimmed = para.text.replace(/<[^>]+>/g, '').trim();
    const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
    const looksLikeProse =
      trimmed.length > 120 ||
      wordCount >= 14 ||
      /^[a-z]/.test(trimmed) ||
      /[.!?。！？]$/.test(trimmed);
    if (looksLikeProse) return false;
  }

  return true;
}

// ── Block detection predicates ──

function isHeadingSegment(seg: LineSegment): boolean {
  if (seg.items.length === 0) return false;
  const text = seg.str.replace(/<[^>]+>/g, '').trim();
  if (!text) return false;

  // 长度限制：单字符/纯数字碎片（如行内分式 K、1、2）绝不是章节标题；heading 不应超过 120 字符
  if (text.length <= 1 || /^\d+(?:\.\d+)?$/.test(text) || text.length > 120) return false;

  // 检测大多数 items 是否使用非正文字体（即 bold/heading 字体）
  // 用字符数加权，避免少量标点干扰
  const boldChars = seg.items.reduce(
    (sum, it) => (isBoldFont(it.fontName) ? sum + it.str.length : sum), 0
  );
  const totalChars = seg.items.reduce((sum, it) => sum + it.str.length, 0);
  if (totalChars === 0) return false;

  const boldRatio = boldChars / totalChars;
  if (boldRatio <= 0.5) return false;

  // 通用语义守卫：小写开头的续行不进入 heading（不依赖 layout profile 开关）
  // 仅放行以小写开头但首词含大写字母的短术语标题（如 "circRNA quantification"）。
  if (/^[a-z]/.test(text)) {
    const lowerTokens = text.split(/\s+/).filter(Boolean);
    const firstToken = lowerTokens[0] || '';
    const hasInnerUppercase = /[A-Z]/.test(firstToken);
    if (
      !hasInnerUppercase ||
      /[,;]/.test(text) ||
      /[.!?。！？]$/.test(text) ||
      lowerTokens.length > 4 ||
      text.length > 48
    ) {
      return false;
    }
  }

  // 额外语义约束：避免把斜体基因名、引文或正文续行误判为 heading
  if (_activeLayoutProfile.strictHeadingGuard) {
    if (/,\s*$/.test(text)) return false;
    if (/\([A-Z][a-zA-Z-]+(?:\s+et\s+al\.)?,\s*\d{4}/.test(text)) return false;
    if ((text.match(/,/g) || []).length >= 2) return false;
  }

  const tokens = text.split(/\s+/).filter(Boolean);
  const tokenCount = tokens.length;
  const endsWithSentencePunc = /[.!?;:。！？；：]$/.test(text);
  const upperTokens = tokens.filter(t => /^[A-Z0-9-]{2,}$/.test(t)).length;
  const upperRatio = tokenCount > 0 ? upperTokens / tokenCount : 0;
  const startsWithEnum = /^(?:\(\d+\)\s+|\d+[.)]\s+|[IVXLC]+\.\s+)/.test(text);
  const looksShortTitle = tokenCount <= 12 && text.length <= 90 && !endsWithSentencePunc;

  return startsWithEnum || upperRatio > 0.55 || looksShortTitle;
}

function isFigureCaptionSegment(seg: LineSegment, prev?: LineSegment): boolean {
  const text = seg.str.replace(/<[^>]+>/g, '').trim();
  if (/^[图圖表]\s*(?:S?\d+[a-z]?|[一二三四五六七八九十百]+)\s*[、：:。.]/i.test(text)) return true;
  if (prev && prev.columnIndex === seg.columnIndex && /\b(?:in|see|of|to|from)\s*$/i.test(prev.str) &&
      /^(?:Figure|Fig\.?|Table)\s+S?\d+[A-Za-z]?\.$/i.test(text)) return false;
  // 真正的图/表注编号后接 . / : / | / — 或独立成行，绝不匹配句中续行如 "Fig. 3, demonstrates..."
  if (/^(?:Figure|Fig\.?|Table)\s+[sS]?\d+[A-Za-z]?\s*,/i.test(text)) return false;
  return /^(?:Figure|Fig\.?|Table)\s+[sS]?\d+[A-Za-z]?(?:\s*[.:|—–-]|\s*$)/i.test(text);
}

function isSidebarTocHeading(
  seg: LineSegment,
  columnMargins: Map<number, { left: number; width: number }>,
  pageWidth: number
): boolean {
  if (seg.columnIndex < 0) return false;
  const text = seg.str.replace(/<[^>]+>/g, '').trim();
  if (!/^(sections?|contents?)$/i.test(text)) return false;

  const colWidth = columnMargins.get(seg.columnIndex)?.width ?? pageWidth;
  return colWidth < pageWidth * 0.5;
}

function isSidebarTocEntry(
  seg: LineSegment,
  tocColumnIndex: number,
  columnMargins: Map<number, { left: number; width: number }>,
  pageWidth: number
): boolean {
  if (seg.columnIndex !== tocColumnIndex) return false;
  const text = seg.str.replace(/<[^>]+>/g, '').trim();
  if (!text) return false;
  if (/^(figure|fig\.?|table)\s+\d/i.test(text)) return false;

  const colWidth = columnMargins.get(seg.columnIndex)?.width ?? pageWidth;
  if (seg.width > colWidth * 0.96) return false;
  if (text.length > 120) return false;

  return true;
}

function isTableSegmentRow(segments: LineSegment[], i: number, colWidth: number): boolean {
  if (i + 2 >= segments.length) return false;
  const seg = segments[i];
  const seg1 = segments[i + 1];
  const seg2 = segments[i + 2];

  // All three segments must be short (< 65% column width) and in same column
  if (seg.width > colWidth * 0.65) return false;
  if (seg1.width > colWidth * 0.65) return false;
  if (seg2.width > colWidth * 0.65) return false;

  // Tight Y gaps
  const gap1 = Math.abs(seg1.y - seg.y);
  const gap2 = Math.abs(seg2.y - seg1.y);
  const lineH = Math.max(seg.height, 1);
  if (gap1 > lineH * 2.0 || gap2 > lineH * 2.0) return false;

  // At least 2 of 3 contain numeric data
  let numericCount = 0;
  for (const s of [seg, seg1, seg2]) {
    if (/\d/.test(s.str)) numericCount++;
  }
  if (numericCount < 2) return false;

  // Check for vertically aligned x-positions across the three segments (tabular structure)
  const allItems = [...seg.items, ...seg1.items, ...seg2.items];
  const xPositions = allItems.map(it => Math.round(it.x / 5) * 5);
  const uniqueX = new Set(xPositions);
  if (uniqueX.size >= 3) return true;

  return false;
}

function countWideIntraLineGaps(seg: LineSegment): number {
  if (seg.items.length < 2) return 0;
  let count = 0;
  for (let i = 1; i < seg.items.length; i++) {
    const prev = seg.items[i - 1];
    const cur = seg.items[i];
    const gap = cur.x - (prev.x + prev.width);
    if (gap > Math.max(cur.height * 0.75, 8)) {
      count++;
    }
  }
  return count;
}

function isLikelyTableLine(seg: LineSegment, colWidth: number): boolean {
  if (!seg.str.trim()) return false;
  if (seg.width > colWidth * 0.92) return false;

  const wideGapCount = countWideIntraLineGaps(seg);
  if (wideGapCount < 2) return false;

  const hasNumeric = /\d/.test(seg.str);
  const hasPipeLikeDelimiter = /[:%]|±|×|\/|\(|\)/.test(seg.str);
  const tokens = seg.str.trim().split(/\s+/).filter(Boolean);
  const upperTokens = tokens.filter(t => /^[A-Z0-9-]{2,}$/.test(t)).length;
  const upperRatio = tokens.length > 0 ? upperTokens / tokens.length : 0;
  const uppercaseGridLike = tokens.length >= 4 && tokens.length <= 18 && upperRatio > 0.45;
  return hasNumeric || hasPipeLikeDelimiter || uppercaseGridLike;
}

function isReferenceHeadingSegment(seg: LineSegment): boolean {
  const text = seg.str.replace(/<[^>]+>/g, '').trim();
  if (!text) return false;
  if (/^(\d+(\.\d+)*\s+)?references\s+and\s+recommended\s+reading\s*:?$/i.test(text)) {
    return true;
  }
  if (isHeadingSegment(seg) && /^(\d+(\.\d+)*\s+)?(references|bibliography|works?\s+cited|references\s+and\s+notes)\b/i.test(text)) {
    return true;
  }
  return text.length < 30 && /^(\d+(\.\d+)*\s+)?(references|bibliography|works?\s+cited|references\s+and\s+notes)\s*:?$/i.test(text);
}

// ── Pass 1: detect structural blocks ──

/** 首页摘要也可能使用标题字体。先识别连续正文，避免把大写续行单独切成标题。 */
function findAbstractLines(segments: LineSegment[], firstBodyY: number): Set<LineSegment> {
  const lines = new Set<LineSegment>();
  if (!firstBodyY) return lines;
  // PDF.js 字体名可能只有内部编号。用最长文本片段比较字体与基线，排除上标对行框的影响。
  const mainRun = (line: LineSegment) => line.items.reduce((a, b) => a.str.length >= b.str.length ? a : b);
  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1];
    const cur = segments[i];
    if (cur.y >= firstBodyY || prev.flowBand !== cur.flowBand || prev.columnIndex !== cur.columnIndex ||
        prev.section !== cur.section || !prev.items.length || !cur.items.length) continue;
    const text = prev.str.replace(/<[^>]+>/g, '').trim();
    if (!lines.has(prev) && (isLikelyAuthorList(text) || isFigureCaptionSegment(prev) ||
        (text.length < 55 && text.split(/\s+/).length < 6))) continue;
    if (/[.!?。！？]$/.test(text) && cur.str.trim().length < 55) continue;
    const a = mainRun(prev);
    const b = mainRun(cur);
    if (a.fontName !== b.fontName || Math.abs(a.height - b.height) > a.height * 0.12 ||
        b.y <= a.y || b.y - a.y > a.height * 1.65 || Math.abs(cur.x - prev.x) > a.height ||
        isFigureCaptionSegment(cur)) continue;
    lines.add(prev);
    lines.add(cur);
  }
  return lines;
}

function detectStructuralBlocks(
  segments: LineSegment[],
  columnMargins: Map<number, { left: number; width: number }>,
  pageWidth: number,
  endsBoldHeading: (line: ColLayoutItem[], next: ColLayoutItem[]) => boolean,
  abstractLines: Set<LineSegment>,
  explicitlyBold: (items: ColLayoutItem[]) => boolean
): StructuralBlock[] {
  const startsHeading = (idx: number) => {
    const line = segments[idx];
    if (abstractLines.has(line)) return false;
    const next = segments[idx + 1];
    if (isHeadingSegment(line)) return true;
    if (!next || next.flowBand !== line.flowBand || next.columnIndex !== line.columnIndex) return false;
    if (endsBoldHeading(line.items, next.items)) return true;
    // 小写开头、带逗号的两行术语标题也需要从第一行开始分段。
    const after = segments[idx + 2];
    return !!after && after.columnIndex === line.columnIndex && after.flowBand === line.flowBand &&
      next.y > line.y && next.y - line.y <= Math.max(line.height, next.height) * 1.9 &&
      !/[.!?。！？]$/.test(line.str.trim()) && explicitlyBold(line.items) && endsBoldHeading(next.items, after.items);
  };
  const blocks: StructuralBlock[] = [];
  let i = 0;
  let pastReferencesHeading = false;

  while (i < segments.length) {
    const seg = segments[i];
    const text = seg.str.trim();
    if (!text) { i++; continue; }

    // Reference section gate
    if (isReferenceHeadingSegment(seg)) {
      blocks.push({ type: 'heading', segments: [seg] });
      pastReferencesHeading = true;
      i++;
      continue;
    }

    if (pastReferencesHeading) {
      const refSegs: LineSegment[] = [];
      while (i < segments.length) {
        const cur = segments[i];
        if (!cur.str.trim()) { i++; continue; }
        if (refSegs.length > 0 && cur.flowBand !== refSegs[refSegs.length - 1].flowBand) break;
        if (isFigureCaptionSegment(cur)) break;

        const colLeft = columnMargins.get(cur.columnIndex)?.left ?? 0;
        const isHanging = colLeft > 0 ? (Math.abs(cur.x - colLeft) < 4) : undefined;
        const refStart = isReferenceStart(cur.str, pastReferencesHeading, isHanging);
        const refContinuation = refSegs.length > 0 && isContinuationOfReference(cur, refSegs[refSegs.length - 1], columnMargins);
        // 参考文献中的粗体文章标题不是章节标题
        if (isHeadingSegment(cur) && !refStart && !refContinuation) break;

        if (refSegs.length === 0 || refStart || refContinuation) {
          refSegs.push(cur);
          i++;
        } else {
          break;
        }
      }
      if (refSegs.length > 0) {
        blocks.push({ type: 'reference', segments: refSegs });
        continue;
      }
    }

    // Figure caption
    if (isFigureCaptionSegment(seg)) {
      const captionSegs = [seg];
      i++;
      while (i < segments.length) {
        const next = segments[i];
        if (!next.str.trim() || startsHeading(i) || isFigureCaptionSegment(next)) break;
        if (next.flowBand !== seg.flowBand) break;
        if (next.columnIndex !== seg.columnIndex && next.columnIndex >= 0) break;
        const prev = captionSegs[captionSegs.length - 1];
        const yGap = next.y - prev.y;
        const lineH = Math.max(prev.height, next.height, 1);
        if (/^[图圖表]/.test(text) && Math.abs(next.x - seg.x) > lineH * 2) break;
        if (yGap > lineH * 1.85 || yGap < -lineH * 0.5) break;
        const prevClean = prev.str.replace(/<[^>]+>/g, '').trim();
        if (/[.!?。！？]$/.test(prevClean) && yGap > lineH * 1.55) break;
        captionSegs.push(next);
        i++;
      }
      blocks.push({ type: 'figure-caption', segments: captionSegs });
      continue;
    }

    // Sidebar table of contents (e.g. "Sections")
    if (isSidebarTocHeading(seg, columnMargins, pageWidth)) {
      const tocSegs = [seg];
      i++;
      while (i < segments.length) {
        const next = segments[i];
        if (!next.str.trim()) break;
        if (next.flowBand !== seg.flowBand) break;
        if (!isSidebarTocEntry(next, seg.columnIndex, columnMargins, pageWidth)) break;
        const prev = tocSegs[tocSegs.length - 1];
        const yClose = Math.abs(next.y - prev.y) <= Math.max(prev.height, next.height) * 2.4;
        if (!yClose) break;
        tocSegs.push(next);
        i++;
      }
      blocks.push({ type: 'table', segments: tocSegs });
      continue;
    }

    // Heading (absorb wrapped bold continuation lines in the same column, e.g. "and ICC progression" / "liver fibrosis or ICC")
    if (startsHeading(i)) {
      const headingSegs = [seg];
      i++;
      while (i < segments.length) {
        const next = segments[i];
        if (abstractLines.has(next)) break;
        const prev = headingSegs[headingSegs.length - 1];
        if (!next.str.trim()) break;
        if (next.flowBand !== seg.flowBand || next.columnIndex !== seg.columnIndex) break;
        const yGap = next.y - prev.y;
        const maxGap = Math.max(prev.height, next.height) * 1.9;
        if (yGap <= 0 || yGap > maxGap) break;
        const nextText = next.str.replace(/<[^>]+>/g, '').trim();
        if (nextText.length > 90 || /[.!?;:。！？；：]$/.test(nextText)) break;
        const confirmedBold = explicitlyBold(next.items);
        if ((!confirmedBold && !isMostlyBold(next.items)) || endsBoldHeading(prev.items, next.items)) break;
        // 小写开头且带逗号/分号或明显是长句的续行是正文，不吸收进标题
        if (!confirmedBold && /^[a-z]/.test(nextText) && (/[,;]/.test(nextText) || nextText.split(/\s+/).length > 8)) break;
        const prevFontH = prev.items.reduce((s, it) => s + it.height, 0) / (prev.items.length || 1);
        const nextFontH = next.items.reduce((s, it) => s + it.height, 0) / (next.items.length || 1);
        if (prevFontH > 0 && nextFontH > 0 && Math.max(prevFontH / nextFontH, nextFontH / prevFontH) > 1.2) break;
        headingSegs.push(next);
        i++;
      }
      blocks.push({ type: 'heading', segments: headingSegs });
      continue;
    }

    // Table detection (lookahead)
    const colWidth = columnMargins.get(seg.columnIndex)?.width ?? pageWidth;
    const next1 = segments[i + 1];
    const next2 = segments[i + 2];
    const looksLikeDenseRows =
      !!next1 &&
      next1.columnIndex === seg.columnIndex &&
      Math.abs(next1.y - seg.y) <= Math.max(seg.height, next1.height) * 2.1 &&
      isLikelyTableLine(seg, colWidth) &&
      isLikelyTableLine(next1, colWidth);
    const looksLikeDenseRows3 =
      !!next2 &&
      next2.columnIndex === seg.columnIndex &&
      Math.abs(next2.y - (next1?.y ?? next2.y)) <= Math.max(next1?.height ?? next2.height, next2.height) * 2.1 &&
      isLikelyTableLine(next2, colWidth);

    if (isTableSegmentRow(segments, i, colWidth) || (looksLikeDenseRows && looksLikeDenseRows3)) {
      const tableSegs = [seg];
      i++;
      while (i < segments.length) {
        const cur = segments[i];
        if (!cur.str.trim()) break;
        if (cur.flowBand !== seg.flowBand) break;
        if (cur.columnIndex !== seg.columnIndex) break;

        if (isFigureCaptionSegment(cur)) break;
        const prev = tableSegs[tableSegs.length - 1];
        const yClose = Math.abs(cur.y - prev.y) <= Math.max(prev.height, cur.height) * 2.2;
        const rowLike = isTableSegmentRow(segments, i, colWidth) || isLikelyTableLine(cur, colWidth);
        if (!yClose || !rowLike) break;

        tableSegs.push(cur);
        i++;
      }
      // Also collect trailing short lines that are part of the table
      while (i < segments.length) {
        const next = segments[i];
        if (!next.str.trim()) break;
        if (next.flowBand !== seg.flowBand) break;
        if (next.width > colWidth * 0.7) break;
        if (startsHeading(i) || isFigureCaptionSegment(next)) break;
        // Check Y gap - must be close to previous table row
        const prev = tableSegs[tableSegs.length - 1];
        if (Math.abs(next.y - prev.y) > Math.max(prev.height, 1) * 2.5) break;
        tableSegs.push(next);
        i++;
      }
      blocks.push({ type: 'table', segments: tableSegs });
      continue;
    }

    // Body (default)
    const bodySegs = [seg];
    i++;
    while (i < segments.length) {
      const next = segments[i];
      if (!next.str.trim()) { i++; continue; }
      if (next.flowBand !== seg.flowBand) break;
      if (abstractLines.has(next) !== abstractLines.has(seg) || startsHeading(i)) break;
      if (isFigureCaptionSegment(next, bodySegs.at(-1))) break;
      if (isSidebarTocHeading(next, columnMargins, pageWidth)) break;
      const nextColWidth = columnMargins.get(next.columnIndex)?.width ?? pageWidth;
      if (isTableSegmentRow(segments, i, nextColWidth)) break;
      if (isReferenceHeadingSegment(next)) break;
      bodySegs.push(next);
      i++;
    }
    blocks.push({ type: 'body', segments: bodySegs });
  }

  // Post-pass: detect reference-only continuation pages
  // If no reference blocks were found, check if the page is predominantly reference-like.
  // This handles continuation pages where the "References" heading was on a previous page,
  // while never misclassifying Table N regions or separate non-reference bands as references.
  if (!blocks.some(b => b.type === 'reference')) {
    const blockStats = blocks.map(block => {
      let refStarts = 0;
      let nonEmpty = 0;
      for (const seg of block.segments) {
        if (!seg.str.trim()) continue;
        nonEmpty++;
        const colLeft = columnMargins.get(seg.columnIndex)?.left ?? 0;
        const isHanging = colLeft > 0 ? (Math.abs(seg.x - colLeft) < 4) : undefined;
        if (isReferenceStart(seg.str, true, isHanging)) refStarts++;
      }
      const flowBand = block.segments[0]?.flowBand;
      const firstClean = (block.segments[0]?.str || '').replace(/<[^>]+>/g, '').trim();
      const isTableCaption =
        block.type === 'figure-caption' && /^(?:table|表)\s*[sS]?\d+/i.test(firstClean);
      return { block, refStarts, nonEmpty, flowBand, isTableCaption };
    });

    const totalRefStarts = blockStats.reduce((sum, st) => sum + st.refStarts, 0);
    const totalNonEmpty = blockStats.reduce((sum, st) => sum + st.nonEmpty, 0);

    if (totalRefStarts >= 3 && totalNonEmpty > 0 && totalRefStarts / totalNonEmpty > 0.08) {
      const bandRefCounts = new Map<number | undefined, number>();
      for (const st of blockStats) {
        bandRefCounts.set(st.flowBand, (bandRefCounts.get(st.flowBand) ?? 0) + st.refStarts);
      }

      const firstRefIdx = blockStats.findIndex(st => st.refStarts > 0);
      let inTableAfterCaption = false;
      let seenReferenceBlock = false;

      for (const st of blockStats) {
        if (st.isTableCaption) {
          inTableAfterCaption = true;
          continue;
        }
        if (st.refStarts > 0) {
          inTableAfterCaption = false;
          seenReferenceBlock = true;
        } else if (st.block.type === 'heading' || st.block.type === 'figure-caption') {
          inTableAfterCaption = false;
        }

        if (st.block.type !== 'body' && st.block.type !== 'unknown') continue;
        if (inTableAfterCaption && st.refStarts === 0) continue;

        const bandRefs = bandRefCounts.get(st.flowBand) ?? 0;
        const inRefBand =
          bandRefs >= 2 &&
          (seenReferenceBlock || (firstRefIdx !== -1 && st.flowBand === blockStats[firstRefIdx].flowBand));

        if (st.refStarts > 0 || inRefBand) {
          st.block.type = 'reference';
        }
      }
    }
  }

  return blocks;
}

function isContinuationOfReference(cur: LineSegment, prev: LineSegment, columnMargins?: Map<number, { left: number; width: number }>): boolean {
  let isHanging: boolean | undefined = undefined;
  if (columnMargins) {
    const colLeft = columnMargins.get(cur.columnIndex)?.left ?? 0;
    if (colLeft > 0) {
      isHanging = Math.abs(cur.x - colLeft) < 4;
    }
  }
  if (isReferenceStart(cur.str, false, isHanging)) return true;
  if (cur.flowBand !== prev.flowBand) return false;
  if (cur.columnIndex !== prev.columnIndex) return false;
  const yGap = Math.abs(cur.y - prev.y);
  const lineH = Math.max(prev.height, 1);
  return yGap < lineH * 1.8;
}

// ── Pass 2: segment blocks into paragraphs ──

function segmentBlockIntoParas(
  block: StructuralBlock,
  columnMargins: Map<number, { left: number; width: number }>,
  pageWidth: number,
  paraIdStart: number
): { paras: LogicalParagraph[]; nextParaId: number } {
  const paras: LogicalParagraph[] = [];
  let paraId = paraIdStart;

  const flushPara = (
    text: string,
    items: ColLayoutItem[],
    section: 'header' | 'left' | 'right' | 'footer' | 'full',
    columnIndex?: number
  ) => {
    if (!text.trim()) return;
    paras.push({
      id: `p-${paraId++}`,
      text: text.trim(),
      items: [...items],
      section,
      columnIndex,
    });
  };

  const segs = block.segments.filter(s => s.str.trim());

  switch (block.type) {
    case 'title':
    case 'authors':
    case 'heading':
    case 'figure-caption': {
      // Entire block = one paragraph
      if (segs.length === 0) break;
      const allText = segs.map(s => s.str).join(' ').trim();
      const allItems = segs.flatMap(s => s.items);
      flushPara(allText, allItems, segs[0].section, segs[0].columnIndex >= 0 ? segs[0].columnIndex : undefined);
      break;
    }

    case 'table': {
      // Table rows: align cells to inferred column anchors and merge wrapped continuation rows.
      const colIndexForWidth = segs[0]?.columnIndex ?? -1;
      const colWidth = columnMargins.get(colIndexForWidth)?.width ?? pageWidth;
      const rowGeoms: TableRowGeom[] = segs.map(seg => ({
        seg,
        cells: splitTableCellsWithGeometry(seg),
      }));
      const anchors = inferTableColumnAnchors(rowGeoms, colWidth);
      const mergedRows = mergeContinuationTableRows(rowGeoms, anchors, colWidth);

      for (const row of mergedRows) {
        const text = row.text;
        const seg = row.seg;
        flushPara(text, seg.items, seg.section, seg.columnIndex >= 0 ? seg.columnIndex : undefined);
      }
      break;
    }

    case 'reference': {
      // Split by reference entry boundaries
      let refBuf = '';
      let refItems: ColLayoutItem[] = [];
      let refSection: 'header' | 'left' | 'right' | 'footer' | 'full' = 'left';
      let refColumnIndex: number | undefined = undefined;
      let refLastSeg: LineSegment | null = null;

      const colLeft = columnMargins.get(segs[0]?.columnIndex >= 0 ? segs[0].columnIndex : 0)?.left ?? 0;

      for (let si = 0; si < segs.length; si++) {
        const seg = segs[si];
        const segColLeft = columnMargins.get(seg.columnIndex >= 0 ? seg.columnIndex : 0)?.left ?? colLeft;
        const isHanging = segColLeft > 0 ? (Math.abs(seg.x - segColLeft) < 4) : undefined;
        const standaloneMarker = extractStandaloneReferenceNumber(seg.str);

        // A hanging-indent number can be extracted as a separate item whose
        // baseline sits slightly below its reference line, so it arrives after
        // the text segment. Attach it back to the entry it belongs to instead
        // of flushing the entry without its number.
        if (standaloneMarker && refBuf.trim() && refLastSeg) {
          const nextSeg = segs[si + 1];
          const distPrev = Math.abs(seg.y - refLastSeg.y);
          const distNext = nextSeg ? Math.abs(nextSeg.y - seg.y) : Number.POSITIVE_INFINITY;
          const lineH = Math.max(seg.height, refLastSeg.height, 1);
          if (distPrev < distNext && distPrev <= lineH * 2.2) {
            refBuf = `${standaloneMarker} ${refBuf}`;
            refItems = [...seg.items, ...refItems];
            refLastSeg = seg;
            continue;
          }
        }

        if (isReferenceStart(seg.str, true, isHanging) && refBuf.trim()) {
          flushPara(refBuf, refItems, refSection, refColumnIndex);
          refBuf = '';
          refItems = [];
        }
        refBuf += (refBuf ? ' ' : '') + seg.str;
        refItems.push(...seg.items);
        refSection = seg.section;
        refColumnIndex = seg.columnIndex >= 0 ? seg.columnIndex : refColumnIndex;
        refLastSeg = seg;
      }
      if (refBuf.trim()) flushPara(refBuf, refItems, refSection, refColumnIndex);
      break;
    }

    case 'body':
    case 'unknown':
    default: {
      // Body paragraph heuristics: line gap, indent, width and punctuation.
      // Use previous line cues to avoid over-splitting wrapped lines.
      let paraBuf = '';
      let paraItems: ColLayoutItem[] = [];
      let currentColumnIndex: number | null = null;
      let currentSection: 'header' | 'left' | 'right' | 'footer' | 'full' | null = null;
      const lineGapStats = computeLineGapStats(segs);

      const flushBody = () => {
        if (!paraBuf.trim()) { paraBuf = ''; paraItems = []; return; }
        paras.push({
          id: `p-${paraId++}`,
          text: paraBuf.trim(),
          items: [...paraItems],
          section: currentSection || 'left',
          columnIndex: currentColumnIndex !== null && currentColumnIndex >= 0 ? currentColumnIndex : undefined,
        });
        paraBuf = '';
        paraItems = [];
      };

      for (let si = 0; si < segs.length; si++) {
        const seg = segs[si];
        const segText = seg.str;
        if (!segText) continue;

        const prevSeg = paraItems.length > 0 ? segs[si - 1] : undefined;
        if (prevSeg) {
          const isNewColumn = seg.columnIndex !== prevSeg.columnIndex;
          const isNewSection = seg.section !== prevSeg.section;
          if (isNewColumn || isNewSection || shouldStartNewBodyParagraph(prevSeg, seg, columnMargins, pageWidth, lineGapStats)) {
            flushBody();
          }
        }

        currentColumnIndex = seg.columnIndex;
        currentSection = seg.section;
        paraBuf += (paraBuf ? ' ' : '') + segText;
        paraItems.push(...seg.items);
      }
      flushBody();
      break;
    }
  }

  return { paras, nextParaId: paraId };
}

interface TableCellGeom {
  text: string;
  x: number;
}

interface TableRowGeom {
  seg: LineSegment;
  cells: TableCellGeom[];
}

function splitTableCellsWithGeometry(seg: LineSegment): TableCellGeom[] {
  if (seg.items.length === 0) return [];
  const sorted = [...seg.items].sort((a, b) => a.x - b.x);
  const groups: ColLayoutItem[][] = [];
  let buf: ColLayoutItem[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (buf.length === 0) {
      buf.push(cur);
      continue;
    }
    const prev = buf[buf.length - 1];
    const gap = cur.x - (prev.x + prev.width);
    const splitGap = Math.max(cur.height * 0.55, 7);
    if (gap > splitGap) {
      groups.push(buf);
      buf = [cur];
    } else {
      buf.push(cur);
    }
  }
  if (buf.length > 0) groups.push(buf);

  return groups
    .map(group => ({
      text: composeLineText(group).trim(),
      x: Math.min(...group.map(it => it.x)),
    }))
    .filter(cell => cell.text.length > 0);
}

function clusterColumnAnchors(xs: number[], clusterDistance: number): number[] {
  if (xs.length === 0) return [];
  const sorted = [...xs].sort((a, b) => a - b);
  const clusters: Array<{ center: number; count: number }> = [];
  for (const x of sorted) {
    const last = clusters[clusters.length - 1];
    if (!last || Math.abs(x - last.center) > clusterDistance) {
      clusters.push({ center: x, count: 1 });
      continue;
    }
    const nextCount = last.count + 1;
    last.center = (last.center * last.count + x) / nextCount;
    last.count = nextCount;
  }
  return clusters.map(c => c.center);
}

function inferTableColumnAnchors(rows: TableRowGeom[], colWidth: number): number[] {
  const richRows = rows.filter(r => r.cells.length >= 3);
  const sourceRows = richRows.length > 0 ? richRows : rows;
  const xs = sourceRows.flatMap(r => r.cells.map(c => c.x));
  const anchors = clusterColumnAnchors(xs, Math.max(14, colWidth * 0.055));
  if (anchors.length >= 2) return anchors;

  const fallback = rows
    .slice()
    .sort((a, b) => b.cells.length - a.cells.length || b.seg.width - a.seg.width)[0];
  return fallback ? fallback.cells.map(c => c.x).sort((a, b) => a - b) : [];
}

function mapRowCellsToAnchors(cells: TableCellGeom[], anchors: number[]): string[] {
  if (anchors.length === 0) return cells.map(c => c.text);
  const mapped = Array.from({ length: anchors.length }, () => '');
  let minAnchorIndex = 0;

  for (const cell of cells) {
    let bestIdx = minAnchorIndex;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = minAnchorIndex; i < anchors.length; i++) {
      const dist = Math.abs(cell.x - anchors[i]);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    mapped[bestIdx] = mapped[bestIdx] ? `${mapped[bestIdx]} ${cell.text}` : cell.text;
    minAnchorIndex = Math.min(anchors.length - 1, bestIdx + 1);
  }

  return mapped;
}

function mergeContinuationTableRows(
  rows: TableRowGeom[],
  anchors: number[],
  colWidth: number
): Array<{ text: string; seg: LineSegment }> {
  if (rows.length === 0) return [];
  const expectedCols = Math.max(anchors.length, rows.reduce((m, r) => Math.max(m, r.cells.length), 0));
  const output: Array<{ seg: LineSegment; mapped: string[] }> = [];

  for (const row of rows) {
    const mapped = mapRowCellsToAnchors(row.cells, anchors);
    while (mapped.length < expectedCols) mapped.push('');

    const nonEmptyIdx = mapped
      .map((txt, idx) => (txt.trim() ? idx : -1))
      .filter(idx => idx >= 0);
    const nonEmptyCount = nonEmptyIdx.length;
    const firstCol = nonEmptyCount > 0 ? nonEmptyIdx[0] : -1;

    const prev = output[output.length - 1];
    const yGap = prev ? Math.max(0, row.seg.y - prev.seg.y) : Number.POSITIVE_INFINITY;
    const closeToPrev = prev ? yGap <= Math.max(prev.seg.height, row.seg.height) * 2.4 : false;
    const shortRow = nonEmptyCount > 0 && nonEmptyCount <= Math.max(2, expectedCols - 2);
    const narrowRow = row.seg.width < colWidth * 0.82;
    const hasLeftKey = mapped[0].trim().length > 0;
    const looksContinuation = !!prev && closeToPrev && shortRow && narrowRow && !hasLeftKey && firstCol >= 1;

    if (looksContinuation) {
      for (let i = 0; i < mapped.length; i++) {
        const txt = mapped[i].trim();
        if (!txt) continue;
        prev.mapped[i] = prev.mapped[i] ? `${prev.mapped[i]} ${txt}` : txt;
      }
      prev.seg = row.seg;
      continue;
    }

    output.push({ seg: row.seg, mapped });
  }

  return output.map(row => {
    const cells = [...row.mapped];
    while (cells.length > 1 && !cells[cells.length - 1].trim()) cells.pop();
    return {
      text: cells.join('\t').trim(),
      seg: row.seg,
    };
  });
}

// ── Existing Helper functions ──

/**
 * 判断某字体是否为「非正文」（即可能是粗体/标题）
 * 策略：
 *   1. 若字体名含 bold/heavy/black 等关键词 → 直接判为粗体
 *   2. 否则结合同字号组分布：若该非正文字体在某个足够大的字号组内是主导字体，
 *      说明它是该字号下的正文字体（参考文献/表格主导页上的普通正文），不判为粗体
 *   3. 其余非正文字体在全页占比低或用于大于正文字号处时判为粗体
 */
function isLocallyDominantFont(fontName: string): boolean {
  if (!_fontSizeStats.length || _totalFontChars <= 0) return false;
  const minGroupChars = Math.max(40, _totalFontChars * 0.03);
  const ownEntries = _fontSizeStats.filter(st => st.fontName === fontName);
  const ownTotalChars = ownEntries.reduce((sum, st) => sum + st.chars, 0);
  for (const own of ownEntries) {
    // 仅少量零星字号（如页眉/图注）不能代表字体主体，不参与主导判定
    if (ownTotalChars > 0 && own.chars < ownTotalChars * 0.25) continue;
    const group = new Map<string, number>();
    let total = 0;
    const lo = own.size / 1.15;
    const hi = own.size * 1.15;
    for (const st of _fontSizeStats) {
      if (st.size < lo || st.size > hi) continue;
      group.set(st.fontName, (group.get(st.fontName) || 0) + st.chars);
      total += st.chars;
    }
    if (total < minGroupChars) continue;
    const isLargerThanBody = _bodyFontSize > 0 && own.size > _bodyFontSize * 1.05;
    // 单一字体且字号明显大于正文的组通常是标题字体，不视为正文主导字体
    if (group.size < 2 && isLargerThanBody) continue;
    const ownChars = group.get(fontName) || 0;
    if (ownChars / total >= 0.5) return true;
  }
  return false;
}

function isBoldFont(fontName: string): boolean {
  if (!fontName) return false;

  // 方式一：fontName 含明确 bold 关键词（非混淆 PDF 有效）
  if (/bold|heavy|black|demi|extrabold|semibold/i.test(fontName)) return true;

  if (!_bodyFont || fontName === _bodyFont || _totalFontChars <= 0) return false;
  const cached = _boldFontCache.get(fontName);
  if (cached !== undefined) return cached;

  const cnt = _fontCharCountMap.get(fontName) || 0;
  let bold = false;
  if (cnt > 0) {
    const ratio = cnt / _totalFontChars;
    const hasLargerThanBodyUsage = _bodyFontSize > 0 && _fontSizeStats.some(
      st => st.fontName === fontName && st.size > _bodyFontSize * 1.05
    );
    // 方式二：结构/字号组分布推断（替代单一全页 <6% 阈值）
    // 非正文字体若在任一字号组内都不是主导字体，则可能是粗体/标题字体；
    // 为避免把参考文献/表格主导页上的普通正文字体误判为粗体，
    // 仍要求该字体在全页占比很低，或在明显大于正文字号处被使用。
    if (!isLocallyDominantFont(fontName) && (ratio < 0.06 || hasLargerThanBodyUsage)) {
      bold = true;
    }
  }
  _boldFontCache.set(fontName, bold);
  return bold;
}

function createSegment(lineItems: ColLayoutItem[], colIndex: number, styles?: Record<string, any>, commonObjs?: any): LineSegment {
  const xs = lineItems.map(it => it.x);
  const ys = lineItems.map(it => it.y);
  const xMaxs = lineItems.map(it => it.x + it.width);
  const yMaxs = lineItems.map(it => it.y + it.height);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const width = Math.max(...xMaxs) - x;
  const height = Math.max(...yMaxs) - y;
  const str = styles ? composeFormattedLineText(lineItems, styles, commonObjs) : composeLineText(lineItems);

  return {
    items: lineItems,
    x,
    y,
    width,
    height,
    columnIndex: colIndex,
    str,
    section: 'left'
  };
}

function sectionFromColumnIndex(columnIndex: number): 'left' | 'right' | 'full' {
  if (columnIndex === 0) return 'left';
  if (columnIndex === 1) return 'right';
  return 'full';
}

function normalizeHorizontalRuleBarriers(
  rules: HorizontalRule[],
  viewportWidth: number,
  viewportHeight: number,
  firstBodyY: number
): HorizontalRule[] {
  if (!Array.isArray(rules) || rules.length === 0) return [];
  const filtered = rules
    .filter(rule => Number.isFinite(rule.y) && Number.isFinite(rule.x1) && Number.isFinite(rule.x2))
    .filter(rule => {
      const width = Math.max(0, rule.x2 - rule.x1);
      if (width < viewportWidth * 0.25) return false;
      if (rule.y < viewportHeight * 0.04) return false;
      if (rule.y < firstBodyY - 12) return false;
      if (rule.y > viewportHeight * 0.98) return false;
      return true;
    })
    .sort((a, b) => a.y - b.y);

  const merged: HorizontalRule[] = [];
  for (const rule of filtered) {
    const prev = merged[merged.length - 1];
    const yTol = Math.max(2, rule.thickness * 1.5);
    if (prev && Math.abs(prev.y - rule.y) <= yTol) {
      prev.x1 = Math.min(prev.x1, rule.x1);
      prev.x2 = Math.max(prev.x2, rule.x2);
      prev.y = (prev.y + rule.y) / 2;
      prev.thickness = Math.max(prev.thickness, rule.thickness);
    } else {
      merged.push({ ...rule });
    }
  }
  return merged;
}

function orderSegmentsWithHorizontalBarriers(
  segments: LineSegment[],
  rules: HorizontalRule[],
  hasSidebar: boolean,
  detectedColumnsCount: number,
  sidebarSide: 'none' | 'right' | 'left' = 'right'
): LineSegment[] {
  if (segments.length === 0) return [];
  if (rules.length === 0) {
    const orderedSingleBand = orderSegmentBand(segments, hasSidebar, detectedColumnsCount, sidebarSide);
    for (const seg of orderedSingleBand) seg.flowBand = 0;
    return orderedSingleBand;
  }

  const sortedByY = [...segments].sort((a, b) => a.y - b.y);
  const bands: LineSegment[][] = [];
  let currentBand: LineSegment[] = [];
  let ruleIndex = 0;

  for (const seg of sortedByY) {
    while (ruleIndex < rules.length && seg.y > rules[ruleIndex].y + Math.max(2, rules[ruleIndex].thickness * 0.5)) {
      if (currentBand.length > 0) {
        bands.push(currentBand);
        currentBand = [];
      }
      ruleIndex++;
    }
    currentBand.push(seg);
  }
  if (currentBand.length > 0) bands.push(currentBand);

  const ordered: LineSegment[] = [];
  for (let bandIndex = 0; bandIndex < bands.length; bandIndex++) {
    const band = bands[bandIndex];
    const bandOrdered = orderSegmentBand(band, hasSidebar, detectedColumnsCount, sidebarSide);
    for (const seg of bandOrdered) {
      seg.flowBand = bandIndex;
      ordered.push(seg);
    }
  }
  return ordered;
}

function orderSegmentBand(
  segments: LineSegment[],
  hasSidebar: boolean,
  detectedColumnsCount: number,
  sidebarSide: 'none' | 'right' | 'left' = 'right'
): LineSegment[] {
  if (hasSidebar) {
    // Sidebar layout: full-width items in Y-order, then main narrative column in Y-order, then sidebar in Y-order.
    // This keeps the main narrative in one column and avoids TOC/sidebar text mixing into body paragraphs.
    const fullSegs: LineSegment[] = [];
    const leftSegs: LineSegment[] = [];
    const rightSegs: LineSegment[] = [];
    for (const seg of segments) {
      if (seg.columnIndex === 0) { seg.section = 'left'; leftSegs.push(seg); }
      else if (seg.columnIndex === 1) { seg.section = 'right'; rightSegs.push(seg); }
      else { seg.section = 'full'; seg.columnIndex = -1; fullSegs.push(seg); }
    }
    fullSegs.sort((a, b) => a.y - b.y);
    leftSegs.sort((a, b) => a.y - b.y);
    rightSegs.sort((a, b) => a.y - b.y);
    const mainSegs = sidebarSide === 'left' ? rightSegs : leftSegs;
    const sideSegs = sidebarSide === 'left' ? leftSegs : rightSegs;
    const firstMainY = mainSegs.length > 0 ? mainSegs[0].y : Infinity;
    const headerFullSegs = fullSegs.filter(s => s.y < firstMainY);
    const footerFullSegs = fullSegs.filter(s => s.y >= firstMainY);
    return [...headerFullSegs, ...mainSegs, ...footerFullSegs, ...sideSegs];
  }

  if (detectedColumnsCount <= 1) {
    // Single column: map all to col 0, sort by Y
    for (const seg of segments) {
      seg.columnIndex = 0;
      seg.section = 'left';
    }
    return [...segments].sort((a, b) => a.y - b.y);
  }

  // Multi-column page: group segments into blocks of 'single' (columnIndex === -1)
  // and 'multi' (columnIndex >= 0) based on their Y-sorted order.
  const sortedSegs = [...segments].sort((a, b) => a.y - b.y);
  const blocks: Array<{ type: 'single' | 'multi'; segments: LineSegment[] }> = [];

  for (const seg of sortedSegs) {
    const type = seg.columnIndex === -1 ? 'single' : 'multi';
    if (blocks.length === 0 || blocks[blocks.length - 1].type !== type) {
      blocks.push({ type, segments: [seg] });
    } else {
      blocks[blocks.length - 1].segments.push(seg);
    }
  }

  const ordered: LineSegment[] = [];
  const firstMultiIndex = blocks.findIndex(b => b.type === 'multi');
  const lastMultiIndex = blocks.map(b => b.type).lastIndexOf('multi');

  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const block = blocks[bIdx];
    if (block.type === 'single') {
      let section: 'header' | 'footer' | 'left' | 'full' = 'full';
      if (firstMultiIndex !== -1) {
        if (bIdx < firstMultiIndex) {
          section = 'header';
        } else if (bIdx > lastMultiIndex) {
          section = 'footer';
        } else {
          section = 'full';
        }
      }
      for (const seg of block.segments) {
        seg.section = section;
        seg.columnIndex = -1; // Keep as full-width
        ordered.push(seg);
      }
    } else {
      const perColumn = new Map<number, LineSegment[]>();
      for (const seg of block.segments) {
        const normalizedIndex = seg.columnIndex < 0 ? 0 : Math.min(seg.columnIndex, detectedColumnsCount - 1);
        seg.columnIndex = normalizedIndex;
        seg.section = sectionFromColumnIndex(normalizedIndex);
        if (!perColumn.has(normalizedIndex)) perColumn.set(normalizedIndex, []);
        perColumn.get(normalizedIndex)!.push(seg);
      }
      for (let col = 0; col < detectedColumnsCount; col++) {
        const colSegs = perColumn.get(col) || [];
        colSegs.sort((a, b) => a.y - b.y);
        ordered.push(...colSegs);
      }
    }
  }
  return ordered;
}

function isItalic(fontName: string, styles: Record<string, any>, commonObjs?: any): boolean {
  if (!fontName) return false;
  
  // Strategy 1: Check styles returned from getTextContent
  const style = styles[fontName];
  if (style && style.fontFamily) {
    const family = style.fontFamily.toLowerCase();
    if (family.includes('italic') || family.includes('oblique') || family.includes('obli') || family.includes('ital')) {
      return true;
    }
  }
  
  // Strategy 2: Check commonObjs if available and resolved
  if (commonObjs && typeof commonObjs.has === 'function' && commonObjs.has(fontName)) {
    try {
      const obj = commonObjs.get(fontName);
      if (obj) {
        if (obj.italic) return true;
        if (obj.name) {
          const name = obj.name.toLowerCase();
          if (name.includes('italic') || name.includes('oblique') || name.includes('obli') || name.includes('ital')) {
            return true;
          }
        }
      }
    } catch {
      // Ignore unresolved errors
    }
  }
  
  return false;
}

function composeFormattedLineText(items: ColLayoutItem[], styles: Record<string, any>, commonObjs?: any): string {
  if (items.length === 0) return '';
  if (items.length === 1) {
    const it = items[0];
    const italic = isItalic(it.fontName, styles, commonObjs);
    let txt = it.str.trim();
    if (italic) txt = `<i>${txt}</i>`;
    return txt;
  }

  // Calculate baseline to identify superscripts/subscripts
  let totalLen = 0;
  let heightSum = 0;
  for (const it of items) {
    if (it.str.trim()) {
      heightSum += it.height * it.str.length;
      totalLen += it.str.length;
    }
  }
  const baseHeight = totalLen > 0 ? heightSum / totalLen : 10;

  let ySum = 0;
  let yCount = 0;
  for (const it of items) {
    if (it.str.trim() && it.height >= baseHeight * 0.85) {
      ySum += it.y * it.str.length;
      yCount += it.str.length;
    }
  }
  const baseY = yCount > 0 ? ySum / yCount : items[0].y;

  const getFormattedItemText = (it: ColLayoutItem) => {
    const italic = isItalic(it.fontName, styles, commonObjs);
    const isSup = it.height < baseHeight * 0.88 && it.y < baseY - 1.2;
    const isSub = it.height < baseHeight * 0.88 && it.y > baseY + 1.2;
    
    let text = it.str;
    if (italic) {
      text = `<i>${text}</i>`;
    }
    if (isSup) {
      text = `<sup>${text}</sup>`;
    } else if (isSub) {
      text = `<sub>${text}</sub>`;
    }
    return { text, isSup, isSub };
  };

  const formatted0 = getFormattedItemText(items[0]);
  let text = formatted0.text;
  let prevIsSup = formatted0.isSup;
  let prevIsSub = formatted0.isSub;

  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1];
    const cur = items[i];
    const prevText = prev.str;
    const curText = cur.str;
    const gap = cur.x - (prev.x + prev.width);
    const gapThreshold = Math.max(cur.height * 0.15, 1.1);
    
    const formattedCur = getFormattedItemText(cur);
    const curIsSup = formattedCur.isSup;
    const curIsSub = formattedCur.isSub;

    const explicitSpace =
      cur.spaceBefore === true &&
      gap >= -0.5 &&
      !/^[,.;:!?%)\]}]/.test(curText) &&
      !/[([{]$/.test(prevText);

    const attachNoSpace =
      !explicitSpace && (
        gap <= gapThreshold ||
        /^[,.;:!?%)\]}]/.test(curText) ||
        /[([{]$/.test(prevText) ||
        (curIsSup && !prevIsSup && gap <= Math.max(cur.height * 0.6, 4)) ||
        (curIsSub && !prevIsSub && gap <= Math.max(cur.height * 0.6, 4))
      );

    if (attachNoSpace) {
      text += formattedCur.text;
    } else {
      text += ` ${formattedCur.text}`;
    }
    
    prevIsSup = curIsSup;
    prevIsSub = curIsSub;
  }
  return text.trim();
}

function composeLineText(items: ColLayoutItem[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0].str.trim();

  let text = items[0].str.trim();
  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1];
    const cur = items[i];
    const prevText = prev.str;
    const curText = cur.str;
    const gap = cur.x - (prev.x + prev.width);
    const gapThreshold = Math.max(cur.height * 0.15, 1.1);
    const explicitSpace =
      cur.spaceBefore === true &&
      gap >= -0.5 &&
      !/^[,.;:!?%)\]}]/.test(curText) &&
      !/[([{]$/.test(prevText);

    const attachNoSpace =
      !explicitSpace && (
        gap <= gapThreshold ||
        /^[,.;:!?%)\]}]/.test(curText) ||
        /[([{]$/.test(prevText)
      );

    if (attachNoSpace) {
      text += curText;
    } else {
      text += ` ${curText}`;
    }
  }
  return text.trim();
}

function computeGutterSupport(lines: ColLayoutItem[][], gutterX: number, minGapWidth: number): number {
  let support = 0;
  for (const line of lines) {
    if (line.length < 2) continue;
    for (let i = 0; i < line.length - 1; i++) {
      const left = line[i];
      const right = line[i + 1];
      const rightSide = left.x + left.width;
      const leftSide = right.x;
      const gap = leftSide - rightSide;
      if (gap < minGapWidth) continue;
      if (rightSide <= gutterX + 3 && leftSide >= gutterX - 3) {
        support++;
      }
    }
  }
  return support;
}

function computeColumnEvidenceByLines(
  lines: ColLayoutItem[][],
  gutterX: number,
  pageWidth: number
): number {
  if (lines.length === 0) return 0;
  let evidenceLines = 0;
  let considered = 0;
  for (const line of lines) {
    if (line.length === 0) continue;
    const left = line[0].x;
    const right = line[line.length - 1].x + line[line.length - 1].width;
    const width = right - left;
    if (width >= pageWidth * 0.88) continue;
    considered++;
    const center = (left + right) / 2;
    const fullyLeft = right <= gutterX + 3;
    const fullyRight = left >= gutterX - 3;
    const sideLine = fullyLeft || fullyRight || (width < pageWidth * 0.55 && Math.abs(center - gutterX) > pageWidth * 0.08);
    if (sideLine) evidenceLines++;
  }
  if (considered === 0) return 0;
  return evidenceLines / considered;
}

function isLikelyHeadingLikeLine(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (t.length > 100) return false;
  if (/^(\(?\d+\)?[.)]?\s+|[-•*]\s+)/.test(t)) return true;
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  const upperWords = words.filter(w => /^[A-Z0-9-]{2,}$/.test(w)).length;
  return upperWords / words.length > 0.7;
}

function paragraphsVerticallyClose(a: LogicalParagraph, b: LogicalParagraph): boolean {
  if (!a.items.length || !b.items.length) return false;
  const aY = Math.min(...a.items.map(it => it.y));
  const bY = Math.min(...b.items.map(it => it.y));
  const lineH = Math.max(
    a.items.reduce((s, it) => s + it.height, 0) / a.items.length,
    b.items.reduce((s, it) => s + it.height, 0) / b.items.length,
    1
  );
  return Math.abs(aY - bY) <= Math.max(lineH * 3, 30);
}

function looksLikeReferenceProse(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 12) return false;
  if (/^[A-Z][a-zA-Z\u00C0-\u017F'-]+,\s+[A-Z]/.test(trimmed)) return true;
  if (/^[A-Z][a-zA-Z\u00C0-\u017F'-]+\s+[A-Z]\./.test(trimmed)) return true;
  if (/^\[?\d{1,4}[.\])]\s+\S/.test(trimmed)) return true;
  return false;
}

/**
 * Merge standalone reference-number paragraphs into the corresponding
 * reference entry. Prefers prepending to the following entry; falls back to
 * prepending to the previous reference paragraph when the number baseline
 * sorted after its text line.
 */
function mergeStandaloneReferenceNumberParagraphs(paras: LogicalParagraph[]): LogicalParagraph[] {
  if (paras.length === 0) return paras;
  const hasReferenceContext = paras.some(p => p.blockType === 'reference');
  const out: LogicalParagraph[] = [];

  for (let i = 0; i < paras.length; i++) {
    const para = paras[i];
    const marker = extractStandaloneReferenceNumber(para.text);
    if (!marker || para.blockType === 'heading' || para.blockType === 'title' || para.blockType === 'authors') {
      out.push(para);
      continue;
    }

    const explicitMarker = /[.\])]$/.test(marker);
    const prev = out[out.length - 1];
    let nextIdx = i + 1;
    while (nextIdx < paras.length && !paras[nextIdx].text.trim()) nextIdx++;
    const next = nextIdx < paras.length ? paras[nextIdx] : undefined;
    const nextIsNumber = next ? !!extractStandaloneReferenceNumber(next.text) : false;
    const nextIsReferenceLike =
      !!next &&
      next.blockType !== 'heading' &&
      next.blockType !== 'title' &&
      next.blockType !== 'figure-caption' &&
      next.blockType !== 'table' &&
      (next.blockType === 'reference' ||
        hasReferenceContext ||
        looksLikeReferenceProse(next.text) ||
        isReferenceStart(next.text, true, undefined));

    if (
      next &&
      !nextIsNumber &&
      nextIsReferenceLike &&
      paragraphsVerticallyClose(para, next) &&
      (explicitMarker || hasReferenceContext || looksLikeReferenceProse(next.text))
    ) {
      const nextNorm = next.text.trim();
      if (!nextNorm.startsWith(marker)) {
        next.text = `${marker} ${nextNorm}`.trim();
      }
      next.items = [...para.items, ...next.items];
      // Let the following iteration emit the merged paragraph.
      continue;
    }

    const prevIsReferenceLike =
      !!prev &&
      prev.blockType !== 'heading' &&
      prev.blockType !== 'title' &&
      (prev.blockType === 'reference' || hasReferenceContext || looksLikeReferenceProse(prev.text));
    if (prev && prevIsReferenceLike && explicitMarker && paragraphsVerticallyClose(para, prev)) {
      prev.text = `${marker} ${prev.text.trim()}`.trim();
      prev.items = [...para.items, ...prev.items];
      continue;
    }

    out.push(para);
  }

  return out;
}

function mergeOverSplitBodyParagraphs(paras: LogicalParagraph[]): LogicalParagraph[] {
  const merged: LogicalParagraph[] = [];
  for (const para of paras) {
    if (merged.length === 0) {
      merged.push({ ...para, items: [...para.items] });
      continue;
    }

    const prev = merged[merged.length - 1];
    if (!canMergeBodyParagraph(prev, para)) {
      merged.push({ ...para, items: [...para.items] });
      continue;
    }

    prev.text = mergeTexts(prev.text, para.text);
    prev.items.push(...para.items);
  }
  return merged;
}

function canMergeBodyParagraph(prev: LogicalParagraph, cur: LogicalParagraph): boolean {
  if ((prev.blockType ?? 'body') !== 'body') return false;
  if ((cur.blockType ?? 'body') !== 'body') return false;
  if (prev.section !== cur.section) return false;
  if ((prev.columnIndex ?? -1) !== (cur.columnIndex ?? -1)) return false;
  if (!prev.text.trim() || !cur.text.trim()) return false;
  if (isLikelyHeadingLikeLine(cur.text)) return false;
  if (isStandaloneFormula(prev.text) || isStandaloneFormula(cur.text)) return false;

  // Never merge paragraphs with a large font-size jump (e.g. 24pt Title + 9pt Authors)
  const prevFont = prev.items.reduce((s, it) => s + it.height, 0) / (prev.items.length || 1);
  const curFont = cur.items.reduce((s, it) => s + it.height, 0) / (cur.items.length || 1);
  if (prevFont > 0 && curFont > 0) {
    const ratio = Math.max(prevFont / curFont, curFont / prevFont);
    if (ratio > 1.25) return false;
  }

  const prevBottom = prev.items.reduce((m, it) => Math.max(m, it.y + it.height), Number.NEGATIVE_INFINITY);
  const curTop = cur.items.reduce((m, it) => Math.min(m, it.y), Number.POSITIVE_INFINITY);
  const avgLineH = Math.max(
    1,
    (prev.items.reduce((s, it) => s + it.height, 0) + cur.items.reduce((s, it) => s + it.height, 0))
      / Math.max(1, prev.items.length + cur.items.length)
  );
  const yGap = Number.isFinite(prevBottom) && Number.isFinite(curTop) ? Math.max(0, curTop - prevBottom) : 0;
  if (yGap > Math.max(avgLineH * 1.55, 18)) return false;

  const prevText = prev.text.trim();
  const prevPlain = prevText.replace(/<sup[^>]*>[^<]*<\/sup>/gi, '').replace(/<[^>]+>/g, '').trim();
  const curText = cur.text.trim();
  const prevEndsHyphen = /[-\u2010\u2011\u2012\u2013\u2014]$/.test(prevPlain);
  const prevEndsTerminal = /[.!?;:。！？；：]["'”’»」』）】)\]]*$/.test(prevPlain);
  const curStartsUpper = /^[A-Z]/.test(curText);
  const curStartsLower = /^[a-z]/.test(curText);
  const curStartsBracket = /^[)\],.;:]/.test(curText);
  const prevShort = prevText.length < 90;
  const curShort = curText.length < 120;

  if (prevEndsHyphen) return true;
  if (!prevEndsTerminal && (curStartsLower || curStartsBracket)) return true;
  if (!prevEndsTerminal && prevShort && curShort) return true;
  if (prevEndsTerminal && curStartsUpper) return false;
  return prevShort && curShort && yGap < avgLineH * 1.15;
}

function mergeTexts(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  if (/[-\u2010\u2011\u2012\u2013\u2014]$/.test(left)) {
    if (shouldPreserveHyphen(left, right)) {
      return `${left}${right}`;
    }
    return `${left.slice(0, -1)}${right}`;
  }
  if (/[({[]$/.test(left) || /^[)\]}.,;:!?]/.test(right)) {
    return `${left}${right}`;
  }
  return `${left} ${right}`;
}

function estimateColumnIndex(
  lineItems: ColLayoutItem[],
  gutters: number[],
  pageWidth: number
): number {
  if (gutters.length === 0 || lineItems.length === 0) return -1;
  const first = lineItems[0];
  const last = lineItems[lineItems.length - 1];
  const lineLeft = first.x;
  const lineRight = last.x + last.width;
  const lineWidth = lineRight - lineLeft;
  if (lineWidth > pageWidth * 0.8) return -1;

  const center = (lineLeft + lineRight) / 2;
  let idx = 0;
  for (const g of gutters) {
    if (center > g) idx++;
  }
  return idx;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function computeLineGapStats(segs: LineSegment[]): Map<number, number> {
  const byColumn = new Map<number, number[]>();
  for (let i = 1; i < segs.length; i++) {
    const prev = segs[i - 1];
    const cur = segs[i];
    if (cur.columnIndex !== prev.columnIndex || cur.section !== prev.section) continue;
    const gap = cur.y - prev.y;
    if (gap <= 0) continue;
    if (!byColumn.has(cur.columnIndex)) byColumn.set(cur.columnIndex, []);
    byColumn.get(cur.columnIndex)!.push(gap);
  }

  const stats = new Map<number, number>();
  for (const [col, gaps] of byColumn) {
    if (gaps.length === 0) continue;
    stats.set(col, median(gaps));
  }
  return stats;
}

function shouldStartNewBodyParagraph(
  prev: LineSegment,
  cur: LineSegment,
  columnMargins: Map<number, { left: number; width: number }>,
  pageWidth: number,
  lineGapStats: Map<number, number>
): boolean {
  if (prev.columnIndex !== cur.columnIndex || prev.section !== cur.section) {
    return true;
  }

  // Font-size change split to prevent titles and author lists from merging
  const prevFontSize = prev.items.reduce((s, it) => s + it.height, 0) / (prev.items.length || 1);
  const curFontSize = cur.items.reduce((s, it) => s + it.height, 0) / (cur.items.length || 1);
  if (prevFontSize > 0 && curFontSize > 0) {
    const fontRatio = Math.max(prevFontSize / curFontSize, curFontSize / prevFontSize);
    if (fontRatio > 1.25) {
      return true;
    }
  }

  const colMargin = columnMargins.get(cur.columnIndex)?.left ?? cur.x;

  const yGap = cur.y - prev.y;
  // Use average glyph font size rather than full bounding-box height so lines
  // carrying footnote superscripts (e.g. "instruction.6") or stacked math scripts
  // do not inflate the line-spacing threshold and suppress real paragraph breaks.
  const lineH = Math.max(prevFontSize || prev.height, curFontSize || cur.height, 1);
  const baseGap = lineGapStats.get(cur.columnIndex) || lineH * 1.1;
  const isLargeGap = yGap > Math.max(baseGap * 1.45, lineH * 1.85);
  if (isLargeGap) return true;
  if (isStandaloneFormula(cur.str) && yGap > Math.max(baseGap * 1.25, lineH * 1.4)) return true;

  const curText = cur.str.trim();
  const prevText = prev.str.trim();
  const prevPlain = prevText.replace(/<sup[^>]*>[^<]*<\/sup>/gi, '').replace(/<[^>]+>/g, '').trim();
  const curStartsLower = /^[a-z]/.test(curText);
  const curStartsUpper = /^[A-Z]/.test(curText);
  const curStartsList = /^(?:\(\d{1,3}\)\s+|\d{1,3}[.)]\s+|[-•*]\s+)/.test(curText);
  let prevEndsTerminal = /[.!?;:。！？；：]["'”’»」』）】)\]]*$/.test(prevPlain);
  if (prevEndsTerminal && /\b(et\s+al|fig|tabs?|e\.g|i\.e|vs)\.$/i.test(prevPlain)) {
    prevEndsTerminal = false;
  }

  const curIndent = Math.max(0, cur.x - colMargin);
  const prevIndent = Math.max(0, prev.x - colMargin);
  const indentDelta = curIndent - prevIndent;
  const hasFirstLineIndent =
    curIndent >= Math.max(cur.height * _activeLayoutProfile.firstLineIndentRatio, _activeLayoutProfile.firstLineIndentMinPx) &&
    prevIndent < Math.max(prev.height * 0.5, 5) &&
    indentDelta >= Math.max(cur.height * Math.max(0.65, _activeLayoutProfile.firstLineIndentRatio - 0.1), 7);

  const spacingBreak = yGap > Math.max(baseGap * 1.12, lineH * 1.35);

  // Exiting a centered / deeply-indented block (e.g. display equation) back to the left margin
  if (
    prevIndent >= Math.max(prev.height * 2.5, 24) &&
    curIndent <= Math.max(cur.height * 0.5, 5) &&
    yGap > Math.max(baseGap * 1.15, lineH * 1.3)
  ) {
    return true;
  }

  // Conservative keep-together: wrapped lines inside the same paragraph should
  // not be split unless there is strong boundary evidence.
  if (!prevEndsTerminal && yGap <= Math.max(baseGap * 1.2, lineH * 1.45) && !curStartsList) {
    return false;
  }

  // Capitalized sentence starts are common in wrapped academic prose.
  // Do not split only because the next line begins with uppercase.
  if (
    prevEndsTerminal &&
    curStartsUpper &&
    !curStartsList &&
    !hasFirstLineIndent &&
    !spacingBreak &&
    Math.abs(indentDelta) <= Math.max(cur.height * 0.9, 7)
  ) {
    return false;
  }

  if (curStartsList) return true;
  if (
    hasFirstLineIndent &&
    !curStartsLower &&
    prevEndsTerminal &&
    (!_activeLayoutProfile.firstLineIndentRequireSpacing || spacingBreak)
  ) {
    return true;
  }
  // Paragraph-spacing break (parskip-style layouts without first-line indent, e.g. NeurIPS/arXiv)
  if (prevEndsTerminal && !curStartsLower && yGap > Math.max(baseGap * 1.35, lineH * 1.5)) {
    return true;
  }

  return false;
}

function computeItemOffsets(text: string, items: ColLayoutItem[]): Array<{ start: number; end: number }> {
  const { plainText, mapIdx: map } = mapHtmlToPlain(text);
  const offsets: Array<{ start: number; end: number }> = [];
  let currentIndex = 0;

  for (const item of items) {
    const str = item.str;
    if (!str) {
      const htmlIdx = currentIndex < map.length ? map[currentIndex] : text.length;
      offsets.push({ start: htmlIdx, end: htmlIdx });
      continue;
    }

    let start = plainText.indexOf(str, currentIndex);
    if (start === -1) {
      const lowerText = plainText.toLowerCase();
      const lowerStr = str.toLowerCase();
      start = lowerText.indexOf(lowerStr, currentIndex);
    }

    if (start === -1) {
      start = currentIndex;
    }

    const end = start + str.length;
    
    const htmlStart = start < map.length ? map[start] : text.length;
    const lastCharIdx = end - 1;
    const htmlEnd = lastCharIdx < map.length ? map[lastCharIdx] + 1 : text.length;
    
    offsets.push({ start: htmlStart, end: htmlEnd });
    currentIndex = end;
  }

  return offsets;
}

function splitParagraphIntoSentences(para: LogicalParagraph): SentenceItem[] {
  const result: SentenceItem[] = [];
  const offsets = computeItemOffsets(para.text, para.items);
  const segs = splitIntoSentences(para.text);
  let pos = 0;
  for (const seg of segs) {
    const start = pos;
    const end = pos + seg.length;
    const txt = seg.trim();
    if (txt.length >= 5) {
      const sentenceItems: ColLayoutItem[] = [];
      for (let idx = 0; idx < para.items.length; idx++) {
        const offset = offsets[idx];
        const itemCenter = (offset.start + offset.end) / 2;
        if (itemCenter >= start && itemCenter <= end) {
          sentenceItems.push(para.items[idx]);
        }
      }
      result.push({ text: txt, items: sentenceItems });
    }
    pos = end;
  }
  return result;
}

function detectRightEdgeNoiseZones(items: TextItem[], viewport: PdfViewport): RightEdgeNoiseZone[] {
  const candidates: Array<{ x: number; y: number; width: number; height: number; anchor: boolean }> = [];

  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const tx = pdfjs().Util.transform(viewport.transform, item.transform);
    if (!tx || isNaN(tx[4]) || isNaN(tx[5])) continue;

    const x = tx[4];
    const y = tx[5];
    const width = item.width * viewport.scale;
    const height = item.height * viewport.scale;
    const right = x + width;

    if (height > 8.5) continue;
    if (x < viewport.width * 0.86 && right < viewport.width * 0.93) continue;

    const text = item.str.trim();
    const lower = text.toLowerCase();
    const anchor =
      /^https?:\/\//.test(lower) ||
      lower.includes('doi.org') ||
      lower.includes('downloaded') ||
      lower.includes('guest') ||
      lower.includes('rupress.org') ||
      /\b20\d{2}\b/.test(lower);
    const weak =
      /^(from|by|on)$/i.test(text) ||
      /^(may|june|july|august|september|october|november|december|january|february|march|april)$/i.test(text);

    if (!anchor && !weak) continue;
    candidates.push({ x, y, width, height, anchor });
  }

  if (candidates.length === 0 || !candidates.some(c => c.anchor)) return [];

  candidates.sort((a, b) => a.x - b.x);
  const clusters: Array<{ items: typeof candidates; anchorCount: number }> = [];
  const xThreshold = 24;

  for (const c of candidates) {
    const last = clusters[clusters.length - 1];
    if (!last) {
      clusters.push({ items: [c], anchorCount: c.anchor ? 1 : 0 });
      continue;
    }
    const lastAvgX = last.items.reduce((sum, it) => sum + it.x, 0) / last.items.length;
    if (Math.abs(c.x - lastAvgX) <= xThreshold) {
      last.items.push(c);
      if (c.anchor) last.anchorCount++;
    } else {
      clusters.push({ items: [c], anchorCount: c.anchor ? 1 : 0 });
    }
  }

  const zones: RightEdgeNoiseZone[] = [];
  for (const cluster of clusters) {
    if (cluster.anchorCount < 1) continue;
    if (cluster.items.length < 3) continue;

    const xs = cluster.items.map(it => it.x);
    const ys = cluster.items.map(it => it.y);
    const rights = cluster.items.map(it => it.x + it.width);
    const xMin = Math.min(...xs);
    const xMax = Math.max(...rights);
    if (xMin < viewport.width * 0.84) continue;

    zones.push({
      xMin: Math.max(0, xMin - 4),
      xMax: Math.min(viewport.width, xMax + 4),
      yMin: Math.max(0, Math.min(...ys) - 6),
      yMax: Math.min(viewport.height, Math.max(...ys) + 10),
    });
  }

  return zones;
}

function isRightEdgeWatermarkToken(
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  rightEdgeNoiseZones: RightEdgeNoiseZone[]
): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;

  const looksWatermarkLexeme =
    t === 'downloaded' ||
    t === 'from' ||
    /^https?:\/\//.test(t) ||
    t.includes('rupress.org');
  const weakLexeme = /^(from|by|on|guest)$/i.test(text.trim()) || /\b20\d{2}\b/.test(t);

  const inNoiseZone = rightEdgeNoiseZones.some(zone => {
    const right = x + width;
    const yBottom = y + height;
    const xOverlap = right >= zone.xMin && x <= zone.xMax;
    const yOverlap = yBottom >= zone.yMin && y <= zone.yMax;
    return xOverlap && yOverlap;
  });

  if (inNoiseZone && height <= 8.5 && (looksWatermarkLexeme || weakLexeme)) return true;
  if (!looksWatermarkLexeme) return false;
  const rightEdge = x >= viewportWidth * 0.92 || (x + width) >= viewportWidth * 0.985;
  const tinyFont = height <= 7.5;
  return rightEdge && tinyFont;
}

function inferFirstBodyY(lines: ColLayoutItem[][], viewportHeight: number, pageNumber?: number): number {
  if (lines.length === 0) return viewportHeight * 0.45;
  const candidates: number[] = [];
  // Continuation pages can start body text close to the top margin.
  // Keep this loose enough to avoid skipping early dual-column lines.
  const minY = viewportHeight * 0.07;
  const maxY = viewportHeight * 0.72;
  const isFirstPage = pageNumber === undefined || pageNumber === 1;

  for (const line of lines) {
    if (line.length === 0) continue;
    const y = line[0].y;
    if (y < minY || y > maxY) continue;

    const text = composeLineText(line).trim();
    if (!text) continue;

    const lower = text.toLowerCase();
    if (isFirstPage && isLikelyAuthorList(text)) continue;
    if (
      lower.includes('corresponding author') ||
      lower.includes('addresses') ||
      lower.includes('this review comes from') ||
      lower.includes('edited by') ||
      lower.includes('current opinion') ||
      lower.includes('published by') ||
      lower.includes('sciencedirect') ||
      lower.includes('copyright') ||
      lower.includes('doi:') ||
      lower.includes('doi.org') ||
      lower.includes('issn') ||
      lower.includes('downloaded from') ||
      /https?:\/\//.test(lower)
    ) {
      continue;
    }

    const words = text.split(/\s+/).filter(Boolean);
    if (words.length < 6) continue;
    if (text.length < 45) continue;
    candidates.push(y);
  }

  if (candidates.length === 0) return viewportHeight * 0.45;
  // Keep the earliest qualified body line. A hard floor like 0.18 * page height
  // can incorrectly push continuation pages downward and skip top body lines.
  return Math.min(...candidates);
}

/**
 * Filter standalone affiliation superscript number clusters.
 * e.g. "29 30", "1,2,3", "31 32,33,34 15 35"
 * These appear in author lists as footnote superscripts and are not useful text.
 */
function isAffiliationClutter(str: string, scaledHeightPx: number): boolean {
  const trimmed = str.trim();
  // Must be pure digits, spaces, commas, semicolons, or periods (no letters)
  if (!/^[\d\s,;.]+$/.test(trimmed)) return false;
  // Must be reasonably short (long number strings might be real data)
  if (trimmed.length > 30) return false;
  // Small font height strongly indicates superscript (< 9px at typical scale)
  if (scaledHeightPx < 9) return true;
  // Even at normal size, if there are multiple space-separated numbers, it's likely affiliation
  if (/^\d+(\s+\d+)+$/.test(trimmed)) return true;
  return false;
}

function isRunningHeaderFooter(lineStr: string, lineY: number, viewportHeight: number): boolean {
  const isTopRegion = lineY < viewportHeight * 0.08;
  const isBottomRegion = lineY > viewportHeight * 0.92;

  if (!isTopRegion && !isBottomRegion) return false;

  const trimmed = lineStr.trim();
  if (!trimmed) return false;

  // 1. Page number patterns (e.g., "123", "Page 123", "123 of 456", "[123]", "- 123 -")
  if (/^\d+$/.test(trimmed)) return true;
  if (/^page\s+\d+$/i.test(trimmed)) return true;
  if (/^\d+\s+of\s+\d+$/i.test(trimmed)) return true;
  if (/^-\s*\d+\s*-$/.test(trimmed)) return true;
  if (/^\[\s*\d+\s*\]$/.test(trimmed)) return true;
  if (/^•\s*\d+\s*•$/.test(trimmed)) return true;

  // 2. Copyright and publication metadata
  const lower = trimmed.toLowerCase();
  if (lower.includes('copyright') || lower.includes('©') || lower.includes('all rights reserved')) return true;
  if (lower.includes('doi:') || lower.includes('doi.org')) return true;
  if (lower.includes('issn') || lower.includes('e-issn') || lower.includes('eissn')) return true;
  if (lower.includes('http://') || lower.includes('https://') || lower.includes('www.')) return true;
  
  // Volume, issue, year info (e.g. "Vol. 12, No. 4, 2023", "Cancer Research 2024;84:1-10")
  if (/\bvol\.\s*\d+/i.test(trimmed) || /\bno\.\s*\d+/i.test(trimmed)) return true;
  if (/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{4}\b/i.test(trimmed)) return true;

  // 3. Short lines at the extreme edges (e.g., journal running footers/headers like "Wang et al. Journal of Experimental Medicine S1")
  const isExtremeTop = lineY < viewportHeight * 0.05;
  const isExtremeBottom = lineY > viewportHeight * 0.95;
  if ((isExtremeTop || isExtremeBottom) && trimmed.length < 90 && !/[.!?。！？]$/.test(trimmed)) {
    return true;
  }

  // 4. Journal running headers/footers with trailing page number (e.g. "circRNAs in cancer Patop 127", "... Medicine S1", "... 5 of 15")
  //    Bottom-region footers sit in the outer margin configured by the active layout profile and never end with in-text references like "Fig. S5".
  const isOuterBottom = lineY > viewportHeight * (1 - _activeLayoutProfile.footerOuterMarginRatio);
  if ((isTopRegion || isOuterBottom) && /(?:[sS]?\d{1,5}|\d+\s+of\s+\d+)\s*$/.test(trimmed)) {
    if (!/\b(?:fig(?:ure)?\.?|table)\s+[sS]?\d+\s*$/i.test(trimmed)) {
      const withoutTrailingNum = trimmed.replace(/(?:[sS]?\d{1,5}|\d+\s+of\s+\d+)\s*$/, '').trim();
      if (withoutTrailingNum.length >= 8 && trimmed.length < 100 && /[A-Z][a-z]/.test(withoutTrailingNum)) {
        return true;
      }
    }
  }

  return false;
}

function mapRoleToBlockType(role?: 'p' | 'heading' | 'figure' | 'table' | 'other'): BlockType {
  if (!role) return 'unknown';
  if (role === 'p') return 'body';
  if (role === 'heading') return 'heading';
  if (role === 'figure') return 'figure-caption';
  if (role === 'table') return 'table';
  return 'unknown';
}

function assignLayoutToParagraph(
  para: LogicalParagraph,
  pageWidth: number,
  midX: number,
  isDoubleColumn: boolean,
  expandedZones: Array<{ minY: number; maxY: number }>,
  hasSidebar: boolean,
  sidebarGutterX: number,
  effectiveGutters: number[],
  firstBodyY: number,
  sidebarSide: 'none' | 'right' | 'left' = 'right'
) {
  if (para.items.length === 0) return;

  const xs = para.items.map(it => it.x);
  const ys = para.items.map(it => it.y);
  const avgX = xs.reduce((s, x) => s + x, 0) / xs.length;
  const avgY = ys.reduce((s, y) => s + y, 0) / ys.length;

  const minParaX = Math.min(...xs);
  const maxParaX = Math.max(...para.items.map(it => it.x + it.width));
  const paraWidth = maxParaX - minParaX;

  let colIndex = -1;
  // Only assign columns below body separator
  if (avgY >= firstBodyY - 5) {
    if (hasSidebar) {
      if (sidebarSide === 'left') {
        if (maxParaX <= sidebarGutterX + 5 && paraWidth < pageWidth * 0.42) {
          colIndex = 0;
        } else if (minParaX >= sidebarGutterX - 5) {
          colIndex = 1;
        }
      } else {
        if (minParaX >= sidebarGutterX - 5 && paraWidth < pageWidth * 0.45) {
          colIndex = 1;
        } else if (maxParaX <= sidebarGutterX + 5 || paraWidth >= pageWidth * 0.65) {
          colIndex = 0;
        }
      }
    } else if (isDoubleColumn) {
      const inDoubleColumnZone = expandedZones.some(zone => avgY >= zone.minY && avgY <= zone.maxY);
      if (inDoubleColumnZone && paraWidth < pageWidth * 0.55) {
        colIndex = avgX < midX ? 0 : 1;
      }
    } else if (effectiveGutters.length > 0 && paraWidth < pageWidth * 0.82) {
      colIndex = estimateColumnIndex(para.items, effectiveGutters, pageWidth);
    }
  }

  para.columnIndex = colIndex >= 0 ? colIndex : undefined;
  para.section = sectionFromColumnIndex(colIndex);
}

function shouldSkipParagraphForTranslation(
  para: LogicalParagraph,
  viewportWidth: number,
  viewportHeight: number,
  firstBodyY: number,
  hasSidebar: boolean,
  sidebarSide: 'none' | 'right' | 'left' = 'right'
): ParagraphSkipReason | null {
  const text = para.text.trim();
  if (!text) return 'empty';

  // 0a. Left/Right metadata sidebar column (skipped even if Citation block contains a DOI)
  const sidebarColIndex = sidebarSide === 'left' ? 0 : 1;
  if (hasSidebar && para.columnIndex === sidebarColIndex) return 'sidebar-column';

  // 0b. DOI/ISSN Exception: If it contains a DOI or ISSN, KEEP it (never skip).
  if (/\b10\.\d{4,9}\//.test(text) || /\b\d{4}-\d{3}[\dX]\b/.test(text)) {
    return null;
  }

  // Coordinate thresholds
  const ys = para.items.map(it => it.y);
  const avgY = ys.reduce((s, y) => s + y, 0) / (ys.length || 1);
  const isExtremeTop = avgY < viewportHeight * 0.08;
  const isExtremeBottom = avgY > viewportHeight * 0.92;
  const lowerText = text.toLowerCase();
  const startsWithHttp = /^https?:\/\//i.test(text);
  const minX = Math.min(...para.items.map(it => it.x));
  const rightSideLike = para.section === 'right' || para.columnIndex === 1 || minX > viewportWidth * 0.56;
  const wordCount = text.split(/\s+/).filter(Boolean).length;

  // Guard rail: top continuation-body prose should not be skipped as header noise.
  const nearTopBodyProse =
    avgY <= firstBodyY + 28 &&
    text.length > 110 &&
    wordCount >= 18 &&
    !startsWithHttp &&
    !lowerText.includes('downloaded from');
  if (nearTopBodyProse) return null;

  // 1. Sidebar / TOC (handled above at step 0a with sidebarSide awareness)

  // 2. Authors/Headers/Formulas blockType
  if (para.blockType === 'authors' || para.blockType === 'header') return 'header-or-authors';
  if (para.blockType === 'formula') return 'formula';

  // 3. Running Headers / Footers metadata
  if (isExtremeTop || isExtremeBottom) {
    if (lowerText.includes('copyright') || lowerText.includes('©') || lowerText.includes('all rights reserved')) return 'edge-metadata';
    if (lowerText.includes('doi:') || lowerText.includes('doi.org')) return 'edge-metadata';
    if (lowerText.includes('issn') || lowerText.includes('e-issn') || lowerText.includes('eissn')) return 'edge-metadata';
    if (lowerText.includes('http://') || lowerText.includes('https://') || lowerText.includes('www.')) return 'edge-metadata';
    if (/^\d+$/.test(text)) return 'edge-metadata';
    if (/^page\s+\d+$/i.test(text)) return 'edge-metadata';
    if (/^\d+\s+of\s+\d+$/i.test(text)) return 'edge-metadata';
    if (lowerText.includes('downloaded from') || lowerText.includes('published by') || lowerText.includes('sciencedirect')) return 'edge-metadata';
    if (lowerText.includes('consensus statement') || lowerText.includes('check for updates')) return 'edge-metadata';
  }

  // Additional metadata/DOIs anywhere on first page
  const isMetadata = lowerText.includes('doi:') || lowerText.includes('doi.org') || lowerText.includes('elsevier') || lowerText.includes('edited by') || lowerText.includes('current opinion') || lowerText.includes('sciencedirect') || lowerText.includes('check for updates') || lowerText.includes('downloaded from');
  if (isMetadata && avgY < firstBodyY + 100) return 'top-metadata';

  // Side watermark fragments can be split into multiple tiny lines ("Downloaded", "from", url).
  // Skip these regardless of vertical position.
  if (lowerText === 'downloaded' || lowerText === 'from') return 'watermark-fragment';
  // Treat right-side http links as page-side metadata/noise.
  if (startsWithHttp && rightSideLike) return 'right-http-noise';

  // 4. Affiliations, Footnotes, Correspondence
  const isExplicitFootnote =
    lowerText.includes('correspondence to') ||
    lowerText.includes('e-mail:') ||
    lowerText.includes('email:') ||
    lowerText.includes('@') ||
    lowerText.includes('contributed equally') ||
    lowerText.includes('creative commons') ||
    lowerText.includes('license');

  const hasInstitutionKeyword =
    lowerText.includes('university') ||
    lowerText.includes('department of') ||
    lowerText.includes('institute') ||
    lowerText.includes('school of') ||
    lowerText.includes('hospital');

  // Guard rail: never drop multi-sentence Methods/Body prose just because it mentions an institute or hospital
  const looksLikeBodyProse =
    text.length >= 240 ||
    (text.match(/[.!?]\s+[A-Z]/g) || []).length >= 1 ||
    /\b(?:were\s+housed|was\s+performed|was\s+generated|approved\s+by|obtained\s+from|purchased\s+from)\b/i.test(text);

  if (isExplicitFootnote) {
    if (avgY < firstBodyY + 90 || avgY > viewportHeight * 0.65) {
      return 'affiliation-footnote';
    }
  } else if (hasInstitutionKeyword && !looksLikeBodyProse) {
    if (avgY < firstBodyY + 90 || avgY > viewportHeight * 0.65) {
      return 'affiliation-footnote';
    }
  }

  return null;
}

function isLikelyAuthorList(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  // If it is just superscript numbers/symbols/spaces (e.g. footnote pointers like "1 1,2" or "1,2*")
  if (/^[\d\s,;.*†‡§¶]+$/.test(trimmed) && trimmed.length < 30) {
    return true;
  }

  // Calculate ratio of capitalized words
  const words = trimmed.split(/\s+/).filter(w => w.length > 0);
  if (words.length === 0) return false;

  const titleCaseWords = words.filter(w => /^[A-Z]/.test(w)).length;
  const ratio = titleCaseWords / words.length;

  const hasCommas = (trimmed.match(/,/g) || []).length >= 2;
  const hasAnd = /\band\b/i.test(trimmed);

  // Author lists typically have a high proportion of titlecase words and are separated by commas/and, or are very short
  if (ratio > 0.65 && (hasCommas || hasAnd || words.length <= 8) && trimmed.length < 250) {
    return true;
  }

  return false;
}
