// Pure display-formula region resolver: clusters adjacent standalone formula
// paragraphs into clean crop boxes for PDF canvas snapshot rendering.
// No DOM / vscode deps so it can be unit-tested under node:test.
import type { ImageRect } from './pdfRenderer';

export interface FormulaRegionParagraph {
  id?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  skipped?: boolean;
  blockType?: string;
  lineMarker?: string;
  fontSize?: number;
}

export interface ResolveFormulaRegionsInput {
  pageWidth: number;
  pageHeight: number;
  paragraphs: readonly FormulaRegionParagraph[];
  existingImageRects?: readonly ImageRect[];
}

export interface FormulaRegionMatch {
  rect: ImageRect;
  replaceParagraphIndices: number[];
  insertIndex: number;
  fontSize: number;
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
    img => rectOverlapRatio(rect, img) >= 0.35 || rectOverlapRatio(img, rect) >= 0.35
  );
}

export function resolveFormulaRegions(input: ResolveFormulaRegionsInput): FormulaRegionMatch[] {
  const { pageWidth, pageHeight, paragraphs } = input;
  if (pageWidth <= 0 || pageHeight <= 0 || !paragraphs.length) return [];

  const existing = input.existingImageRects || [];
  const formulaIndices: number[] = [];

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (p.lineMarker) continue;
    if (p.blockType !== 'formula') continue;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.width <= 0 || p.height <= 0) continue;
    formulaIndices.push(i);
  }
  if (formulaIndices.length === 0) return [];

  // Sort by visual Y so multi-line or split-column display equations cluster together.
  const sorted = [...formulaIndices].sort((a, b) => paragraphs[a].y - paragraphs[b].y || paragraphs[a].x - paragraphs[b].x);
  const maxVerticalGap = Math.max(22, pageHeight * 0.03);

  interface Cluster {
    indices: number[];
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }

  const clusters: Cluster[] = [];
  for (const idx of sorted) {
    const p = paragraphs[idx];
    const pBottom = p.y + p.height;
    const last = clusters[clusters.length - 1];
    if (last && p.y <= last.maxY + maxVerticalGap) {
      last.indices.push(idx);
      last.minX = Math.min(last.minX, p.x);
      last.minY = Math.min(last.minY, p.y);
      last.maxX = Math.max(last.maxX, p.x + p.width);
      last.maxY = Math.max(last.maxY, pBottom);
    } else {
      clusters.push({
        indices: [idx],
        minX: p.x,
        minY: p.y,
        maxX: p.x + p.width,
        maxY: pBottom,
      });
    }
  }

  const matches: FormulaRegionMatch[] = [];
  const padX = Math.max(8, pageWidth * 0.015);
  const padY = Math.max(5, pageHeight * 0.007);

  for (const cluster of clusters) {
    // Skip standalone equation number "(2)" if it has no actual equation content beside it.
    const combinedClean = cluster.indices
      .map(i => (paragraphs[i].text || '').replace(/<[^>]+>/g, '').trim())
      .join(' ')
      .trim();
    if (/^\(\d+(?:\.\d+)?\)$/.test(combinedClean)) continue;

    const leadFontSize = Math.max(10, paragraphs[cluster.indices[0]]?.fontSize || 10);

    // Compute the visual top of the nearest non-formula body paragraph below the formula.
    // Because paragraph.y is PDF.js text baseline, its visual top sits ~1.25 * fontSize above p.y.
    let nextBodyVisualTop = Infinity;
    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      if (p.skipped || p.lineMarker || p.blockType === 'formula') continue;
      if (p.y > cluster.minY + 14) {
        const bodyFont = Math.max(10, p.fontSize || 10);
        const visualTop = p.y - bodyFont * 1.35;
        if (visualTop > cluster.minY + 8) {
          nextBodyVisualTop = Math.min(nextBodyVisualTop, visualTop);
        }
      }
    }

    const clampedMaxY = Number.isFinite(nextBodyVisualTop)
      ? Math.min(cluster.maxY, nextBodyVisualTop)
      : cluster.maxY;
    if (clampedMaxY - cluster.minY < 6) continue;

    // Expand right edge to include an equation number "(1)" / "(2)" on the right margin if present
    // at the same vertical band.
    let expandedMaxX = cluster.maxX;
    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      if (p.lineMarker || p.blockType === 'formula') continue;
      const clean = (p.text || '').replace(/<[^>]+>/g, '').trim();
      if (/^\(\d+(?:\.\d+)?\)\b/.test(clean) && p.y >= cluster.minY - 6 && p.y <= clampedMaxY + 4) {
        expandedMaxX = Math.max(expandedMaxX, p.x + p.width);
      }
    }

    const x1 = Math.max(0, cluster.minX - padX);
    // Account for ascenders rising above PDF.js baseline (cluster.minY)
    const y1 = Math.max(0, cluster.minY - Math.max(padY, leadFontSize * 1.05));
    const x2 = Math.min(pageWidth, expandedMaxX + padX);
    let y2 = Math.min(pageHeight, clampedMaxY + padY);
    if (Number.isFinite(nextBodyVisualTop)) {
      y2 = Math.min(y2, nextBodyVisualTop);
    }
    const rect: ImageRect = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    if (rect.width < 24 || rect.height < 12) continue;
    if (overlapsExisting(rect, existing)) continue;

    const replaceParagraphIndices = [...cluster.indices].sort((a, b) => a - b);
    matches.push({
      rect,
      replaceParagraphIndices,
      insertIndex: replaceParagraphIndices[0],
      fontSize: Math.max(10, paragraphs[replaceParagraphIndices[0]]?.fontSize || 12),
    });
  }

  return matches.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
}
