// Pure figure-region resolver: merges raster images, vector primitives and
// detected figure frames into final figure crop boxes. No DOM / vscode deps so
// it can be unit-tested under node:test.
import type { ImageRect } from './pdfRenderer';

export interface FigureRegionParagraph {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  skipped?: boolean;
  blockType?: string;
  lineMarker?: string;
}

export interface ResolveFigureRegionsInput {
  pageWidth: number;
  pageHeight: number;
  imageRects: ImageRect[];
  vectorRects: ImageRect[];
  figureFrames: ImageRect[];
  paragraphs: FigureRegionParagraph[];
}

interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface Anchor {
  rect: ImageRect;
  kind: 'figure' | 'table';
  short: boolean;
}

interface ClusterItem {
  rect: ImageRect;
  kind: 'image' | 'vector';
}

interface Cluster {
  box: Box;
  items: ClusterItem[];
  images: number;
  vectors: number;
}

const FIGURE_ANCHOR_RE =
  /^(?:fig(?:ure)?\.?|extended\s+data\s+fig(?:ure)?\.?|supplementary\s+fig(?:ure)?\.?|图)\s*[sS]?\d+/i;
const TABLE_ANCHOR_RE = /^(?:table|表)\s*[sS]?\d+/i;

const NON_BODY_BLOCK_TYPES = new Set([
  'figure',
  'figure-caption',
  'table',
  'header',
  'footer',
  'title',
  'authors',
  'heading',
]);

function stripTags(text: string): string {
  return (text || '').replace(/<[^>]+>/g, '').trim();
}

function rectToBox(r: ImageRect): Box {
  return { x1: r.x, y1: r.y, x2: r.x + r.width, y2: r.y + r.height };
}

function boxToRect(b: Box): ImageRect {
  return { x: b.x1, y: b.y1, width: Math.max(0, b.x2 - b.x1), height: Math.max(0, b.y2 - b.y1) };
}

function boxArea(b: Box): number {
  return Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
}

function intersectionArea(a: Box, b: Box): number {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
  if (w <= 0 || h <= 0) return 0;
  return w * h;
}

/** Fraction of `inner` area covered by `outer`. */
function innerOverlapRatio(inner: Box, outer: Box): number {
  const innerArea = boxArea(inner);
  if (innerArea <= 0) return 0;
  return intersectionArea(inner, outer) / innerArea;
}

/** Intersection over smaller rect area — used for final region dedupe. */
function minOverlapRatio(a: Box, b: Box): number {
  const minArea = Math.min(boxArea(a), boxArea(b));
  if (minArea <= 0) return 0;
  return intersectionArea(a, b) / minArea;
}

function unionBox(a: Box, b: Box): Box {
  return {
    x1: Math.min(a.x1, b.x1),
    y1: Math.min(a.y1, b.y1),
    x2: Math.max(a.x2, b.x2),
    y2: Math.max(a.y2, b.y2),
  };
}

function unionRect(a: ImageRect, b: ImageRect): ImageRect {
  return boxToRect(unionBox(rectToBox(a), rectToBox(b)));
}

function isRegularBodyParagraph(p: FigureRegionParagraph): boolean {
  if (p.skipped || p.lineMarker) return false;
  if (p.blockType && NON_BODY_BLOCK_TYPES.has(p.blockType)) return false;
  const clean = stripTags(p.text);
  if (!clean) return false;
  if (FIGURE_ANCHOR_RE.test(clean) || TABLE_ANCHOR_RE.test(clean)) return false;
  if (clean.length >= 90) {
    // Reject single-line diagram/axis label rows that happen to exceed 90 chars without prose punctuation.
    const hasSentencePunct = /[.!?。！？]/.test(clean);
    return p.height >= 18 || hasSentencePunct;
  }
  // Multi-line narrative prose without reaching the char threshold.
  return clean.length >= 50 && p.height >= 36;
}

function collectAnchors(paragraphs: FigureRegionParagraph[]): Anchor[] {
  const anchors: Anchor[] = [];
  for (const p of paragraphs) {
    if (p.lineMarker) continue;
    const clean = stripTags(p.text);
    if (!clean) continue;
    const rect = { x: p.x, y: p.y, width: p.width, height: p.height };
    if (FIGURE_ANCHOR_RE.test(clean)) {
      anchors.push({ rect, kind: 'figure', short: clean.length <= 40 });
    } else if (TABLE_ANCHOR_RE.test(clean)) {
      anchors.push({ rect, kind: 'table', short: clean.length <= 40 });
    }
  }
  return anchors;
}

function horizontalOverlap(a: Box, b: Box, tolerance: number): boolean {
  return a.x1 <= b.x2 + tolerance && b.x1 <= a.x2 + tolerance;
}

/** Vertical distance between two boxes (0 when they overlap vertically). */
function verticalGap(a: Box, b: Box): number {
  if (a.y2 < b.y1) return b.y1 - a.y2;
  if (b.y2 < a.y1) return a.y1 - b.y2;
  return 0;
}

function anchorDistance(region: Box, anchor: Box, pageWidth: number): number {
  if (!horizontalOverlap(region, anchor, pageWidth * 0.05)) return Infinity;
  return verticalGap(region, anchor);
}

function containsBodyParagraph(box: Box, bodyBoxes: Box[]): boolean {
  return bodyBoxes.some(bp => innerOverlapRatio(bp, box) >= 0.5);
}

function clusterGap(a: Box, b: Box): { dx: number; dy: number; dist: number } {
  const dx = Math.max(0, Math.max(a.x1 - b.x2, b.x1 - a.x2));
  const dy = Math.max(0, Math.max(a.y1 - b.y2, b.y1 - a.y2));
  return { dx, dy, dist: dx + dy };
}

function mergeAllowed(_a: Box, _b: Box, merged: Box, bodyBoxes: Box[]): boolean {
  return !containsBodyParagraph(merged, bodyBoxes);
}

function isTopHeaderLogoRegion(
  rect: ImageRect,
  pageWidth: number,
  pageHeight: number,
  titleTopY: number | null,
  anchorBoxes: Array<Anchor & { box: Box }>,
  maxAnchorDist: number
): boolean {
  if (rect.width >= pageWidth * 0.30 || rect.height >= pageHeight * 0.14) return false;
  if (rect.width >= pageWidth * 0.25) return false;
  const box = rectToBox(rect);
  const nearFigureAnchor = anchorBoxes.some(
    a => a.kind === 'figure' && anchorDistance(box, a.box, pageWidth) <= maxAnchorDist
  );
  if (nearFigureAnchor) return false;
  const inTopMargin = rect.y + rect.height <= pageHeight * 0.16;
  const aboveTitle = titleTopY !== null && rect.y + rect.height <= titleTopY + 2;
  return inTopMargin || aboveTitle;
}

function clusterRects(items: ClusterItem[], bodyBoxes: Box[], pageWidth: number, pageHeight: number): Cluster[] {
  const gapX = Math.max(32, pageWidth * 0.045);
  const gapY = Math.max(20, pageHeight * 0.028);
  const clusters: Cluster[] = items.map(item => {
    const box = rectToBox(item.rect);
    return {
      box,
      items: [item],
      images: item.kind === 'image' ? 1 : 0,
      vectors: item.kind === 'vector' ? 1 : 0,
    };
  });

  while (clusters.length > 1) {
    let bestI = -1;
    let bestJ = -1;
    let bestDist = Infinity;
    let bestMerged: Box | null = null;

    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const gap = clusterGap(clusters[i].box, clusters[j].box);
        if (gap.dx > gapX || gap.dy > gapY) continue;
        if (gap.dist >= bestDist) continue;
        const merged = unionBox(clusters[i].box, clusters[j].box);
        if (!mergeAllowed(clusters[i].box, clusters[j].box, merged, bodyBoxes)) continue;
        bestDist = gap.dist;
        bestI = i;
        bestJ = j;
        bestMerged = merged;
      }
    }

    if (bestI < 0 || bestJ < 0 || !bestMerged) break;
    const a = clusters[bestI];
    const b = clusters[bestJ];
    const mergedCluster: Cluster = {
      box: bestMerged,
      items: [...a.items, ...b.items],
      images: a.images + b.images,
      vectors: a.vectors + b.vectors,
    };
    clusters[bestI] = mergedCluster;
    clusters.splice(bestJ, 1);
  }

  return clusters;
}

/**
 * Resolve final figure crop boxes on a page.
 *
 * Step A: absorb large stroked figure frames (mixed raster/vector or pure vector figures).
 * Step B: cluster images + neighboring vectors (multi-panel figures, no outer frame).
 * Step C: pure-vector figure fallback anchored by a nearby Figure caption/title.
 * Step D: dedupe overlapping regions and sort top-to-bottom, left-to-right.
 */
export function resolveFigureRegions(input: ResolveFigureRegionsInput): ImageRect[] {
  const { pageWidth, pageHeight } = input;
  if (pageWidth <= 0 || pageHeight <= 0) return [];

  const imageRects = input.imageRects || [];
  const vectorRects = input.vectorRects || [];
  const figureFrames = input.figureFrames || [];
  const paragraphs = input.paragraphs || [];

  const bodyBoxes = paragraphs.filter(isRegularBodyParagraph).map(p => rectToBox(p));
  const anchors = collectAnchors(paragraphs);
  const anchorBoxes = anchors.map(a => ({ ...a, box: rectToBox(a.rect) }));
  const titleParas = paragraphs.filter(p => !p.lineMarker && p.blockType === 'title');
  const titleTopY = titleParas.length > 0 ? Math.min(...titleParas.map(p => p.y)) : null;

  const regions: ImageRect[] = [];
  const consumedImages = new Set<number>();
  const consumedVectors = new Set<number>();

  const maxAnchorDist = pageHeight * 0.12;

  // ── Step A: frame snapping ──────────────────────────────────────────────
  for (const frame of figureFrames) {
    if (frame.width <= 0 || frame.height <= 0) continue;
    const frameBox = rectToBox(frame);
    // Full-page border / background.
    if (frame.width > pageWidth * 0.92 && frame.height > pageHeight * 0.90) continue;
    // Too small to be a figure frame.
    if (frame.width < pageWidth * 0.16 || frame.height < pageHeight * 0.06) continue;
    // A frame swallowing regular body prose is a callout/sidebar box, not a figure.
    if (containsBodyParagraph(frameBox, bodyBoxes)) continue;

    const insideImages: number[] = [];
    imageRects.forEach((img, idx) => {
      if (consumedImages.has(idx)) return;
      if (innerOverlapRatio(rectToBox(img), frameBox) >= 0.5) insideImages.push(idx);
    });
    const insideVectors: number[] = [];
    let vectorCoverage = 0;
    vectorRects.forEach((vec, idx) => {
      if (consumedVectors.has(idx)) return;
      const vb = rectToBox(vec);
      if (innerOverlapRatio(vb, frameBox) >= 0.5) {
        insideVectors.push(idx);
        vectorCoverage += intersectionArea(vb, frameBox);
      }
    });
    const coverageRatio = boxArea(frameBox) > 0 ? vectorCoverage / boxArea(frameBox) : 0;

    const figureAnchorsNearby = anchorBoxes.filter(
      a => a.kind === 'figure' && anchorDistance(frameBox, a.box, pageWidth) <= maxAnchorDist
    );
    const tableAnchorsNearby = anchorBoxes.filter(
      a => a.kind === 'table' && anchorDistance(frameBox, a.box, pageWidth) <= maxAnchorDist
    );

    const hasContent =
      insideImages.length >= 1 ||
      insideVectors.length >= 3 ||
      coverageRatio >= 0.12 ||
      figureAnchorsNearby.length > 0;
    if (!hasContent) continue;

    // Three-line table guard: near a Table anchor, no Figure anchor, no raster.
    if (tableAnchorsNearby.length > 0 && figureAnchorsNearby.length === 0 && insideImages.length === 0) {
      continue;
    }

    regions.push(boxToRect(frameBox));
    for (const idx of insideImages) consumedImages.add(idx);
    for (const idx of insideVectors) consumedVectors.add(idx);
  }

  // ── Step B / C: cluster remaining images + vectors ──────────────────────
  const remainingItems: ClusterItem[] = [];
  imageRects.forEach((rect, idx) => {
    if (consumedImages.has(idx)) return;
    if (isTopHeaderLogoRegion(rect, pageWidth, pageHeight, titleTopY, anchorBoxes, maxAnchorDist)) return;
    remainingItems.push({ rect, kind: 'image' });
  });
  vectorRects.forEach((rect, idx) => {
    if (consumedVectors.has(idx)) return;
    if (containsBodyParagraph(rectToBox(rect), bodyBoxes)) return;
    remainingItems.push({ rect, kind: 'vector' });
  });

  const clusters = clusterRects(remainingItems, bodyBoxes, pageWidth, pageHeight);

  for (const cluster of clusters) {
    const rect = boxToRect(cluster.box);

    if (cluster.images >= 1) {
      // Step B: multi-panel / unframed mixed figure.
      if (rect.width < pageWidth * 0.16 || rect.height < pageHeight * 0.06) continue;
      if (containsBodyParagraph(cluster.box, bodyBoxes)) continue;
      if (isTopHeaderLogoRegion(rect, pageWidth, pageHeight, titleTopY, anchorBoxes, maxAnchorDist)) continue;
      regions.push(rect);
      continue;
    }

    // Step C: pure-vector figure fallback.
    // pdfRenderer.mergeAdjacentRects may already collapse a multi-bar/multi-panel vector
    // chart into a single large vector rect, so accept either >= 6 primitives or a large
    // merged chart box anchored by a nearby Figure caption.
    const isLargeMergedVectorChart =
      cluster.vectors >= 1 && rect.width >= pageWidth * 0.28 && rect.height >= pageHeight * 0.14;
    if (cluster.vectors < 6 && !isLargeMergedVectorChart) continue;
    if (rect.width < pageWidth * 0.24 || rect.height < pageHeight * 0.08) continue;
    if (containsBodyParagraph(cluster.box, bodyBoxes)) continue;

    const figureDists: number[] = [];
    for (const anchor of anchorBoxes) {
      if (anchor.kind !== 'figure') continue;
      const dist = anchorDistance(cluster.box, anchor.box, pageWidth);
      if (dist <= maxAnchorDist) figureDists.push(dist);
    }
    if (figureDists.length === 0) continue;
    const nearestFigure = Math.min(...figureDists);

    const closerTable = anchorBoxes.some(anchor => {
      if (anchor.kind !== 'table') return false;
      const dist = anchorDistance(cluster.box, anchor.box, pageWidth);
      return dist <= maxAnchorDist && dist < nearestFigure;
    });
    if (closerTable) continue;

    regions.push(rect);
  }

  // ── Step D: dedupe overlapping regions, sort y then x ───────────────────
  const deduped: ImageRect[] = [];
  for (const region of regions) {
    deduped.push(region);
  }
  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < deduped.length; i++) {
      for (let j = i + 1; j < deduped.length; j++) {
        if (minOverlapRatio(rectToBox(deduped[i]), rectToBox(deduped[j])) >= 0.5) {
          deduped[i] = unionRect(deduped[i], deduped[j]);
          deduped.splice(j, 1);
          mergedAny = true;
          break;
        }
      }
      if (mergedAny) break;
    }
  }

  return deduped.sort((a, b) => a.y - b.y || a.x - b.x);
}
