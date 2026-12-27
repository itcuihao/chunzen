// PDF viewer webview — PDF.js rendering module

import {
  extractPathLines,
  isDrawOpsShape,
  toNumberArray,
  type PathBox,
  type PathLine,
} from './pathDecode';
import { pdfjs } from './pdfjsRuntime';

interface PdfDocument {
  numPages: number;
  fingerprints?: readonly (string | null)[];
  getMetadata(): Promise<{ info?: { Title?: string; Keywords?: string } }>;
  getPage(num: number): Promise<PdfPage>;
  getOutline(): Promise<any[] | null>;
  getDestination(dest: string): Promise<any[] | null>;
  getPageIndex(ref: any): Promise<number>;
}

interface PdfPage {
  getViewport(config: { scale: number }): PdfViewport;
  getTextContent(options?: {
    includeMarkedContent?: boolean;
    normalizeWhitespace?: boolean;
  }): Promise<TextContent>;
  getOperatorList(): Promise<OperatorList>;
  render(config: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport; transform?: number[] | null }): RenderTask;
  commonObjs?: any;
}

export interface PdfViewport {
  width: number;
  height: number;
  scale: number;
  transform: number[];
}

interface RenderTask {
  promise: Promise<void>;
  cancel(): void;
}

/** A real text span from PDF.js */
export interface TextItem {
  str: string;
  width: number;
  height: number;
  transform: number[];
  fontName: string;
  hasEOL?: boolean;
  dir?: string;
}

/** A marked-content begin/end marker (returned when includeMarkedContent:true) */
export interface MarkedContentBegin {
  type: 'beginMarkedContent';
  tag: string;   // e.g. 'P', 'H1', 'Sect', 'Figure', 'Table'
  id?: string;
}
export interface MarkedContentEnd {
  type: 'endMarkedContent';
}
export type AnyContentItem = TextItem | MarkedContentBegin | MarkedContentEnd;

interface TextContent {
  items: AnyContentItem[];
}

interface OperatorList {
  fnArray: number[];
  argsArray: unknown[];
}

export interface HorizontalRule {
  id: string;
  x1: number;
  x2: number;
  y: number;
  thickness: number;
}

export interface ImageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A paragraph/heading boundary derived from marked-content tags */
export interface ParagraphBoundary {
  /** Indices into the flat `items` array (inclusive start, exclusive end) */
  start: number;
  end: number;
  /** Normalised role: 'p' | 'heading' | 'figure' | 'table' | 'other' */
  role: 'p' | 'heading' | 'figure' | 'table' | 'other';
  /** Raw PDF tag, e.g. 'P', 'H1', 'H2', 'Caption' */
  rawTag: string;
}

/** Return value from getPageText — always includes flat items; optionally includes structure */
export interface RichTextContent {
  items: TextItem[];
  /** Non-empty only when PDF has tagged marked content (i.e. hasStructure === true) */
  paragraphBoundaries: ParagraphBoundary[];
  /** True when the PDF contains <P>/<H> marked-content tags */
  hasStructure: boolean;
  /** Horizontal separator rules detected from vector paths */
  horizontalRules: HorizontalRule[];
  /** Raster/embedded figure bounding boxes detected from PDF paintImageXObject ops */
  imageRects?: ImageRect[];
  /** Vector primitive bounding boxes detected from stroked/filled PDF paths */
  vectorRects?: ImageRect[];
  /** Candidate figure outer frames (large stroked rectangles) detected from PDF paths */
  figureFrames?: ImageRect[];
  /** False when extracted with skipRules:true (e.g. background scan) */
  rulesExtracted?: boolean;
  styles?: Record<string, { fontFamily: string; ascent: number; descent: number }>;
  commonObjs?: any;
}

export type { PdfDocument, PdfPage };

// ── Role helpers ──────────────────────────────────────────────────────────────

const HEADING_TAGS = new Set(['h', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'title']);
const PARAGRAPH_TAGS = new Set(['p', 'lbody', 'td', 'th', 'blockquote', 'caption']);
const FIGURE_TAGS = new Set(['figure', 'formula']);
const TABLE_TAGS = new Set(['table']);

function classifyTag(tag: string): ParagraphBoundary['role'] {
  const t = tag.toLowerCase();
  if (HEADING_TAGS.has(t)) return 'heading';
  if (PARAGRAPH_TAGS.has(t)) return 'p';
  if (FIGURE_TAGS.has(t)) return 'figure';
  if (TABLE_TAGS.has(t)) return 'table';
  return 'other';
}

// ── Public API ────────────────────────────────────────────────────────────────

/** 随扩展分发的 PDF.js 静态资源地址（由 PdfEditorProvider 注入到 window） */
export interface PdfJsAssets {
  workerSrc: string;
  cMapUrl?: string;
  standardFontDataUrl?: string;
}

let assets: PdfJsAssets = { workerSrc: '' };
let resolvedWorkerBlobUrl: string | null = null;

export function initPdfJs(config: PdfJsAssets | string): void {
  assets = typeof config === 'string' ? { workerSrc: config } : config;
  pdfjs().GlobalWorkerOptions.workerSrc = assets.workerSrc;
}

async function ensureBlobWorker(): Promise<void> {
  if (resolvedWorkerBlobUrl || !assets.workerSrc || assets.workerSrc.startsWith('blob:')) return;
  try {
    const resp = await fetch(assets.workerSrc);
    if (!resp.ok) return;
    const blob = await resp.blob();
    resolvedWorkerBlobUrl = URL.createObjectURL(new Blob([blob], { type: 'application/javascript' }));
    pdfjs().GlobalWorkerOptions.workerSrc = resolvedWorkerBlobUrl;
  } catch {
    // Fall back to original workerSrc
  }
}

export async function loadPdf(url: string): Promise<PdfDocument> {
  await ensureBlobWorker();
  const loadingTask = pdfjs().getDocument({
    url,
    // VSCode webview 的 vscode-resource 代理对 HTTP Range / 流式分块支持不佳，
    // 关闭 Range/Stream 避免反复试探或挂起，直接一次性读取。
    disableRange: true,
    disableStream: true,
    // 中文字体与标准字体的数据文件同样随扩展分发；缺失时 PDF.js 会退化成
    // 画不出字形，所以地址必须和 worker 一起给全。
    ...(assets.cMapUrl ? { cMapUrl: assets.cMapUrl, cMapPacked: true } : {}),
    ...(assets.standardFontDataUrl ? { standardFontDataUrl: assets.standardFontDataUrl } : {}),
  });
  return loadingTask.promise;
}

// Track active render task and generation per canvas so concurrent renders
// cancel cleanly and stale callers exit without racing on the shared 2D context.
const activeCanvasRenders = new WeakMap<
  HTMLCanvasElement,
  { task: RenderTask; settled: Promise<void> }
>();
const canvasRenderGenerations = new WeakMap<HTMLCanvasElement, number>();

const MAX_CANVAS_SIDE_PX = 8192;
const MAX_CANVAS_AREA_PX = 32_000_000;

export async function renderPageToCanvas(
  page: PdfPage,
  canvas: HTMLCanvasElement,
  scale: number,
  pixelRatioMultiplier = 1
): Promise<PdfViewport> {
  const myGen = (canvasRenderGenerations.get(canvas) ?? 0) + 1;
  canvasRenderGenerations.set(canvas, myGen);

  while (true) {
    const prev = activeCanvasRenders.get(canvas);
    if (!prev) break;
    prev.task.cancel();
    await prev.settled;
    if (canvasRenderGenerations.get(canvas) !== myGen) {
      return page.getViewport({ scale });
    }
  }

  const viewport = page.getViewport({ scale });
  if (canvasRenderGenerations.get(canvas) !== myGen) {
    return viewport;
  }

  // Render at physical-pixel resolution on HiDPI/Retina displays, then display
  // at CSS size. Clamp backing store to stay within Chromium canvas limits.
  const desiredOutputScale = (window.devicePixelRatio || 1) * Math.max(1, pixelRatioMultiplier);
  const safeW = Math.max(1, viewport.width);
  const safeH = Math.max(1, viewport.height);
  const sideScaleCap = Math.min(MAX_CANVAS_SIDE_PX / safeW, MAX_CANVAS_SIDE_PX / safeH);
  const areaScaleCap = Math.sqrt(MAX_CANVAS_AREA_PX / (safeW * safeH));
  const outputScale = Math.max(0.5, Math.min(desiredOutputScale, sideScaleCap, areaScaleCap));

  canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
  canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
  canvas.style.width = Math.floor(viewport.width) + 'px';
  canvas.style.height = Math.floor(viewport.height) + 'px';

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to get canvas context');
  const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null;
  const renderTask = page.render({ canvasContext: ctx, viewport, transform });
  const settled = renderTask.promise.then(
    () => undefined,
    () => undefined
  );
  const entry = { task: renderTask, settled };
  activeCanvasRenders.set(canvas, entry);

  try {
    await renderTask.promise;
  } catch (e: unknown) {
    if ((e as { name?: string })?.name === 'RenderingCancelledException') {
      return viewport;
    }
    throw e;
  } finally {
    if (activeCanvasRenders.get(canvas) === entry) {
      activeCanvasRenders.delete(canvas);
    }
  }
  return viewport;
}

/**
 * Extract text items from a PDF page.
 *
 * When the PDF is tagged (most modern academic PDFs), the returned
 * `paragraphBoundaries` array directly maps to semantic paragraphs/headings
 * via marked-content tags (<P>, <H1>, …).  `hasStructure` will be true.
 *
 * When the PDF is untagged, `paragraphBoundaries` is empty and `hasStructure`
 * is false — the caller should fall back to heuristic paragraph detection.
 */
export async function getPageText(
  page: PdfPage,
  viewport?: PdfViewport,
  options?: { skipRules?: boolean }
): Promise<RichTextContent> {
  // Request marked-content markers so we get paragraph/heading boundaries
  let rawContent: TextContent;
  try {
    rawContent = await page.getTextContent({ includeMarkedContent: true });
  } catch {
    // Older PDF.js versions may not support the option — fall back
    rawContent = await (page.getTextContent as () => Promise<TextContent>)();
  }

  const items: TextItem[] = [];
  const paragraphBoundaries: ParagraphBoundary[] = [];

  // Stack to handle nested marked-content (e.g. <Sect><P>…</P></Sect>)
  const stack: Array<{ tag: string; itemStart: number }> = [];
  let hasStructure = false;

  for (const raw of rawContent.items) {
    if (!('str' in raw)) {
      // Marked-content marker
      const mc = raw as MarkedContentBegin | MarkedContentEnd;
      if (mc.type === 'beginMarkedContent') {
        const tag = (mc as MarkedContentBegin).tag || '';
        const role = classifyTag(tag);
        // Only track roles we care about for paragraph segmentation
        if (role !== 'other' || tag.toLowerCase().startsWith('h')) {
          stack.push({ tag, itemStart: items.length });
          if (role === 'p' || role === 'heading') hasStructure = true;
        }
      } else if (mc.type === 'endMarkedContent') {
        if (stack.length > 0) {
          const { tag, itemStart } = stack.pop()!;
          const role = classifyTag(tag);
          if ((role === 'p' || role === 'heading') && items.length > itemStart) {
            paragraphBoundaries.push({
              start: itemStart,
              end: items.length,
              role,
              rawTag: tag,
            });
          }
        }
      }
    } else {
      // Real text item
      const ti = raw as TextItem;
      if (ti.str && ti.str.trim()) {
        items.push(ti);
      }
    }
  }

  // Sort boundaries by start index (they should already be, but be safe)
  paragraphBoundaries.sort((a, b) => a.start - b.start);

  // Remove nested duplicates: if a boundary is fully contained inside another,
  // keep only the innermost one.
  const dedupedBoundaries = dedupBoundaries(paragraphBoundaries);
  const skipRules = options?.skipRules === true;
  const geometry = skipRules
    ? {
        horizontalRules: [] as HorizontalRule[],
        imageRects: [] as ImageRect[],
        vectorRects: [] as ImageRect[],
        figureFrames: [] as ImageRect[],
      }
    : await extractPageGeometry(page, viewport);
  const { horizontalRules, imageRects, vectorRects, figureFrames } = geometry;

  console.log(
    `[ChunZen] getPageText: items=${items.length}`,
    `hasStructure=${hasStructure}`,
    `boundaries=${dedupedBoundaries.length}`,
    `horizontalRules=${horizontalRules.length}`,
    `imageRects=${imageRects.length}`,
    `vectorRects=${vectorRects.length}`,
    `figureFrames=${figureFrames.length}`
  );

  return {
    items,
    paragraphBoundaries: dedupedBoundaries,
    hasStructure,
    horizontalRules,
    imageRects,
    vectorRects,
    figureFrames,
    rulesExtracted: !skipRules,
    styles: (rawContent as any).styles || {},
    commonObjs: page.commonObjs
  };
}

function dedupBoundaries(boundaries: ParagraphBoundary[]): ParagraphBoundary[] {
  if (boundaries.length <= 1) return boundaries;
  const result: ParagraphBoundary[] = [];
  for (let i = 0; i < boundaries.length; i++) {
    const b = boundaries[i];
    // Keep this boundary only if it's not fully contained in the previous kept boundary
    const prev = result[result.length - 1];
    if (prev && b.start >= prev.start && b.end <= prev.end) {
      // b is nested inside prev — prefer the innermost (b)
      result.pop();
      result.push(b);
    } else {
      result.push(b);
    }
  }
  return result;
}


function isStrokeLikeOp(op: number, OPS: Record<string, number>): boolean {
  const strokeLike = [
    OPS.stroke,
    OPS.closeStroke,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
  ].filter((v): v is number => typeof v === 'number');
  return strokeLike.includes(op);
}

function mergeTransform(a: number[], b: number[]): number[] {
  return pdfjs().Util.transform(a, b);
}

function mergeAdjacentRects(rects: ImageRect[], gap: number): ImageRect[] {
  if (rects.length <= 1) return rects.slice();
  const n = rects.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // Spatial hash keeps this linear-ish even for pages with many vector paths.
  const cellSize = Math.max(32, gap * 4);
  const grid = new Map<string, number[]>();
  const key = (cx: number, cy: number) => `${cx}:${cy}`;
  const insert = (idx: number) => {
    const r = rects[idx];
    const cx1 = Math.floor(r.x / cellSize);
    const cy1 = Math.floor(r.y / cellSize);
    const cx2 = Math.floor((r.x + r.width) / cellSize);
    const cy2 = Math.floor((r.y + r.height) / cellSize);
    for (let cx = cx1; cx <= cx2; cx++) {
      for (let cy = cy1; cy <= cy2; cy++) {
        const k = key(cx, cy);
        const list = grid.get(k);
        if (list) list.push(idx);
        else grid.set(k, [idx]);
      }
    }
  };

  for (let i = 0; i < n; i++) {
    const r = rects[i];
    const x1 = r.x - gap - 1;
    const y1 = r.y - gap - 1;
    const x2 = r.x + r.width + gap + 1;
    const y2 = r.y + r.height + gap + 1;
    const cx1 = Math.floor(x1 / cellSize);
    const cy1 = Math.floor(y1 / cellSize);
    const cx2 = Math.floor(x2 / cellSize);
    const cy2 = Math.floor(y2 / cellSize);
    const seen = new Set<number>();
    for (let cx = cx1; cx <= cx2; cx++) {
      for (let cy = cy1; cy <= cy2; cy++) {
        const list = grid.get(key(cx, cy));
        if (!list) continue;
        for (const j of list) {
          if (seen.has(j)) continue;
          seen.add(j);
          const o = rects[j];
          if (
            r.x - gap <= o.x + o.width &&
            o.x - gap <= r.x + r.width &&
            r.y - gap <= o.y + o.height &&
            o.y - gap <= r.y + r.height
          ) {
            union(i, j);
          }
        }
      }
    }
    insert(i);
  }

  const comps = new Map<number, { x1: number; y1: number; x2: number; y2: number }>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const r = rects[i];
    const b = comps.get(root);
    if (b) {
      b.x1 = Math.min(b.x1, r.x);
      b.y1 = Math.min(b.y1, r.y);
      b.x2 = Math.max(b.x2, r.x + r.width);
      b.y2 = Math.max(b.y2, r.y + r.height);
    } else {
      comps.set(root, { x1: r.x, y1: r.y, x2: r.x + r.width, y2: r.y + r.height });
    }
  }
  return [...comps.values()]
    .map(b => ({ x: b.x1, y: b.y1, width: b.x2 - b.x1, height: b.y2 - b.y1 }))
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

/** 从四条闭合边还原矩形框（PDF 常用 moveTo/lineTo x4 画框，constructPath 不产出 box） */
function deriveClosedRectBox(lines: PathLine[]): PathBox | null {
  if (lines.length < 4) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ln of lines) {
    if (![ln.x1, ln.y1, ln.x2, ln.y2].every(Number.isFinite)) return null;
    minX = Math.min(minX, ln.x1, ln.x2);
    minY = Math.min(minY, ln.y1, ln.y2);
    maxX = Math.max(maxX, ln.x1, ln.x2);
    maxY = Math.max(maxY, ln.y1, ln.y2);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 4 || h < 4) return null;
  const tol = 2;
  const eps = 0.5;
  let top = 0;
  let bottom = 0;
  let left = 0;
  let right = 0;
  for (const ln of lines) {
    const dx = Math.abs(ln.x2 - ln.x1);
    const dy = Math.abs(ln.y2 - ln.y1);
    if (dx < eps && dy < eps) continue;
    if (dy <= tol && dx >= eps) {
      const y = (ln.y1 + ln.y2) / 2;
      if (Math.abs(y - minY) <= tol) top += dx;
      else if (Math.abs(y - maxY) <= tol) bottom += dx;
      else return null;
    } else if (dx <= tol && dy >= eps) {
      const x = (ln.x1 + ln.x2) / 2;
      if (Math.abs(x - minX) <= tol) left += dy;
      else if (Math.abs(x - maxX) <= tol) right += dy;
      else return null;
    } else {
      return null;
    }
  }
  if (top >= w - tol && bottom >= w - tol && left >= h - tol && right >= h - tol) {
    return { minX, minY, maxX, maxY };
  }
  return null;
}

/**
 * Recognizes hollow concentric rectangular frames drawn as filled borders
 * (e.g. Elsevier figure frames: 16 moveTo/lineTo segments forming an outer
 * rectangle and a slightly inset inner rectangle with border thickness <= 6px).
 */
export function deriveHollowRectFrameBox(
  lines: PathLine[],
  maxBorderThickness = 6
): PathBox | null {
  if (lines.length < 8) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ln of lines) {
    if (![ln.x1, ln.y1, ln.x2, ln.y2].every(Number.isFinite)) return null;
    minX = Math.min(minX, ln.x1, ln.x2);
    minY = Math.min(minY, ln.y1, ln.y2);
    maxX = Math.max(maxX, ln.x1, ln.x2);
    maxY = Math.max(maxY, ln.y1, ln.y2);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 20 || h < 20 || w <= maxBorderThickness * 3 || h <= maxBorderThickness * 3) return null;

  const tol = 2;
  const eps = 0.5;
  let topSum = 0;
  let bottomSum = 0;
  let leftSum = 0;
  let rightSum = 0;
  const topYs: number[] = [];
  const bottomYs: number[] = [];
  const leftXs: number[] = [];
  const rightXs: number[] = [];

  for (const ln of lines) {
    const dx = Math.abs(ln.x2 - ln.x1);
    const dy = Math.abs(ln.y2 - ln.y1);
    if (dx < eps && dy < eps) continue;
    if (dy <= tol && dx >= eps) {
      const y = (ln.y1 + ln.y2) / 2;
      if (y - minY <= maxBorderThickness) {
        topSum += dx;
        topYs.push(y);
      } else if (maxY - y <= maxBorderThickness) {
        bottomSum += dx;
        bottomYs.push(y);
      } else {
        return null;
      }
    } else if (dx <= tol && dy >= eps) {
      const x = (ln.x1 + ln.x2) / 2;
      if (x - minX <= maxBorderThickness) {
        leftSum += dy;
        leftXs.push(x);
      } else if (maxX - x <= maxBorderThickness) {
        rightSum += dy;
        rightXs.push(x);
      } else {
        return null;
      }
    } else {
      return null;
    }
  }

  const hasOuterAndInner = (vals: number[]): boolean => {
    if (vals.length < 2) return false;
    const span = Math.max(...vals) - Math.min(...vals);
    return span >= 0.05 && span <= maxBorderThickness;
  };

  if (
    topSum >= w * 1.65 &&
    bottomSum >= w * 1.65 &&
    leftSum >= h * 1.65 &&
    rightSum >= h * 1.65 &&
    hasOuterAndInner(topYs) &&
    hasOuterAndInner(bottomYs) &&
    hasOuterAndInner(leftXs) &&
    hasOuterAndInner(rightXs)
  ) {
    return { minX, minY, maxX, maxY };
  }
  return null;
}

function deriveConcentricBoxesFrame(boxes: PathBox[], maxBorderThickness = 6): PathBox | null {
  if (boxes.length < 2) return null;
  for (let i = 0; i < boxes.length; i++) {
    const outer = boxes[i];
    const ow = outer.maxX - outer.minX;
    const oh = outer.maxY - outer.minY;
    if (ow < 20 || oh < 20) continue;
    for (let j = 0; j < boxes.length; j++) {
      if (i === j) continue;
      const inner = boxes[j];
      const dL = inner.minX - outer.minX;
      const dR = outer.maxX - inner.maxX;
      const dT = inner.minY - outer.minY;
      const dB = outer.maxY - inner.maxY;
      if (
        dL >= 0.05 && dL <= maxBorderThickness &&
        dR >= 0.05 && dR <= maxBorderThickness &&
        dT >= 0.05 && dT <= maxBorderThickness &&
        dB >= 0.05 && dB <= maxBorderThickness
      ) {
        return outer;
      }
    }
  }
  return null;
}

export async function extractHorizontalRules(page: PdfPage, viewport?: PdfViewport): Promise<HorizontalRule[]> {
  const { horizontalRules } = await extractPageGeometry(page, viewport);
  return horizontalRules;
}

export interface PageGeometry {
  horizontalRules: HorizontalRule[];
  imageRects: ImageRect[];
  vectorRects: ImageRect[];
  figureFrames: ImageRect[];
}

export async function extractPageGeometry(
  page: PdfPage,
  viewport?: PdfViewport
): Promise<PageGeometry> {
  const empty: PageGeometry = { horizontalRules: [], imageRects: [], vectorRects: [], figureFrames: [] };
  let operatorList: OperatorList | null = null;
  try {
    operatorList = await page.getOperatorList();
  } catch {
    return empty;
  }
  if (!operatorList || !Array.isArray(operatorList.fnArray) || !Array.isArray(operatorList.argsArray)) {
    return empty;
  }

  const localViewport = viewport || page.getViewport({ scale: 1 });
  const viewportTransform = localViewport.transform;
  const OPS = pdfjs().OPS || {};
  const identity = [1, 0, 0, 1, 0, 0];
  const saveCode = OPS.save;
  const restoreCode = OPS.restore;
  const paintFormXObjectBeginCode = OPS.paintFormXObjectBegin;
  const paintFormXObjectEndCode = OPS.paintFormXObjectEnd;
  const transformCode = OPS.transform;
  const setLineWidthCode = OPS.setLineWidth;
  const constructPathCode = OPS.constructPath;
  const endPathCode = OPS.endPath;
  const clipCode = OPS.clip;
  const eoClipCode = OPS.eoClip;
  const fillCode = OPS.fill;
  const eoFillCode = OPS.eoFill;
  const imageOpCodes = new Set(
    [
      OPS.paintImageXObject,
      OPS.paintInlineImageXObject,
      OPS.paintImageXObjectRepeat,
      OPS.paintJpegXObject,
    ].filter((v): v is number => typeof v === 'number')
  );

  const stateStack: Array<{ ctm: number[]; lineWidth: number; clipRect: PathBox | null }> = [];
  let ctm = [...identity];
  let lineWidth = 1;
  let clipRect: PathBox | null = null;

  const intersectClipBox = (a: PathBox | null, b: PathBox): PathBox | null => {
    const minX = a ? Math.max(a.minX, b.minX) : b.minX;
    const minY = a ? Math.max(a.minY, b.minY) : b.minY;
    const maxX = a ? Math.min(a.maxX, b.maxX) : b.maxX;
    const maxY = a ? Math.min(a.maxY, b.maxY) : b.maxY;
    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      return a;
    }
    return { minX, minY, maxX: Math.max(minX, maxX), maxY: Math.max(minY, maxY) };
  };

  const clipRectToActive = (rect: ImageRect): ImageRect | null => {
    if (!clipRect) return rect;
    const x1 = Math.max(rect.x, clipRect.minX);
    const y1 = Math.max(rect.y, clipRect.minY);
    const x2 = Math.min(rect.x + rect.width, clipRect.maxX);
    const y2 = Math.min(rect.y + rect.height, clipRect.maxY);
    if (x2 - x1 < 4 || y2 - y1 < 4) return null;
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  };

  const clipHorizontalCandidate = (
    x1: number,
    x2: number,
    y: number,
    minLen: number
  ): { x1: number; x2: number; y: number } | null => {
    if (!clipRect) return { x1, x2, y };
    if (y < clipRect.minY - 2 || y > clipRect.maxY + 2) return null;
    const cx1 = Math.max(x1, clipRect.minX);
    const cx2 = Math.min(x2, clipRect.maxX);
    if (cx2 - cx1 < minLen) return null;
    return { x1: cx1, x2: cx2, y };
  };

  const computePendingPathBox = (): PathBox | null => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const b of pendingVectorBoxes) {
      minX = Math.min(minX, b.minX, b.maxX);
      minY = Math.min(minY, b.minY, b.maxY);
      maxX = Math.max(maxX, b.minX, b.maxX);
      maxY = Math.max(maxY, b.minY, b.maxY);
    }
    for (const ln of pendingLines) {
      minX = Math.min(minX, ln.x1, ln.x2);
      minY = Math.min(minY, ln.y1, ln.y2);
      maxX = Math.max(maxX, ln.x1, ln.x2);
      maxY = Math.max(maxY, ln.y1, ln.y2);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      return null;
    }
    return { minX, minY, maxX, maxY };
  };

  let pendingLines: PathLine[] = [];
  let pendingBoxes: PathBox[] = [];
  let pendingVectorBoxes: PathBox[] = [];
  const candidates: Array<{ x1: number; x2: number; y: number; thickness: number }> = [];
  const rawImageRects: ImageRect[] = [];
  const rawVectorRects: ImageRect[] = [];
  const rawFigureFrames: ImageRect[] = [];

  const boxToRect = (box: PathBox): ImageRect => {
    const minX = Math.max(0, Math.min(localViewport.width, Math.min(box.minX, box.maxX)));
    const maxX = Math.max(0, Math.min(localViewport.width, Math.max(box.minX, box.maxX)));
    const minY = Math.max(0, Math.min(localViewport.height, Math.min(box.minY, box.maxY)));
    const maxY = Math.max(0, Math.min(localViewport.height, Math.max(box.minY, box.maxY)));
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  };

  const flushPath = (strokeLike: boolean, isFill = false) => {
    if (strokeLike || isFill) {
      const boxes = [...pendingVectorBoxes];
      const closedBox = deriveClosedRectBox(pendingLines);
      const hollowBox = deriveHollowRectFrameBox(pendingLines);
      if (closedBox) boxes.push(closedBox);
      if (hollowBox) boxes.push(hollowBox);
      const isFrameSized = (rect: ImageRect) =>
        rect.width >= localViewport.width * 0.28 &&
        rect.height >= localViewport.height * 0.08 &&
        !(rect.width > localViewport.width * 0.92 && rect.height > localViewport.height * 0.90);

      for (const box of boxes) {
        const rawRect = boxToRect(box);
        const rect = clipRectToActive(rawRect);
        if (!rect || rect.width < 4 || rect.height < 4) continue;
        // Full-page background / border is not a figure primitive.
        if (rect.width > localViewport.width * 0.92 && rect.height > localViewport.height * 0.90) continue;
        // Skip page-spanning / cross-column path bboxes that would swallow all vectors on the page.
        if (rect.height > localViewport.height * 0.65 && rect.width > localViewport.width * 0.75) continue;
        if (strokeLike && isFrameSized(rect)) {
          rawFigureFrames.push(rect);
        }
        const isThinRule = rect.height <= 3 && rect.width > localViewport.width * 0.25;
        if (!isThinRule) rawVectorRects.push(rect);
      }

      if (!strokeLike) {
        if (hollowBox) {
          const hollowRect = boxToRect(hollowBox);
          if (isFrameSized(hollowRect)) {
            rawFigureFrames.push(hollowRect);
          }
        } else if (isFill) {
          const concentricBox = deriveConcentricBoxesFrame(pendingVectorBoxes);
          if (concentricBox) {
            const concentricRect = boxToRect(concentricBox);
            if (isFrameSized(concentricRect)) {
              rawFigureFrames.push(concentricRect);
            }
          }
        }
      }
    }
    if (!strokeLike) {
      pendingLines = [];
      pendingBoxes = [];
      pendingVectorBoxes = [];
      return;
    }

    const lineCandidates: Array<{ x1: number; x2: number; y: number; thickness: number }> = [];
    for (const ln of pendingLines) {
      const length = Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1);
      if (length < localViewport.width * 0.18) continue;
      const dy = Math.abs(ln.y2 - ln.y1);
      if (dy > Math.max(2.2, lineWidth * localViewport.scale * 1.3)) continue;
      const clipped = clipHorizontalCandidate(
        Math.min(ln.x1, ln.x2),
        Math.max(ln.x1, ln.x2),
        (ln.y1 + ln.y2) / 2,
        localViewport.width * 0.18
      );
      if (!clipped) continue;
      lineCandidates.push({
        x1: clipped.x1,
        x2: clipped.x2,
        y: clipped.y,
        thickness: Math.max(1, lineWidth * localViewport.scale),
      });
    }

    const boxCandidates: Array<{ x1: number; x2: number; y: number; thickness: number }> = [];
    for (const box of pendingBoxes) {
      const width = Math.max(0, box.maxX - box.minX);
      const height = Math.max(0, box.maxY - box.minY);
      if (width < localViewport.width * 0.25) continue;
      if (height > Math.max(localViewport.height * 0.02, 8)) continue;
      const clipped = clipHorizontalCandidate(
        box.minX,
        box.maxX,
        (box.minY + box.maxY) / 2,
        localViewport.width * 0.25
      );
      if (!clipped) continue;
      boxCandidates.push({
        x1: clipped.x1,
        x2: clipped.x2,
        y: clipped.y,
        thickness: Math.max(1, height),
      });
    }

    candidates.push(...lineCandidates, ...boxCandidates);
    pendingLines = [];
    pendingBoxes = [];
    pendingVectorBoxes = [];
  };

  for (let i = 0; i < operatorList.fnArray.length; i++) {
    const fn = operatorList.fnArray[i];
    const args = operatorList.argsArray[i];

    if (saveCode !== undefined && fn === saveCode) {
      stateStack.push({ ctm: [...ctm], lineWidth, clipRect: clipRect ? { ...clipRect } : null });
      continue;
    }
    if (restoreCode !== undefined && fn === restoreCode) {
      const prev = stateStack.pop();
      if (prev) {
        ctm = prev.ctm;
        lineWidth = prev.lineWidth;
        clipRect = prev.clipRect;
      }
      continue;
    }
    if (paintFormXObjectBeginCode !== undefined && fn === paintFormXObjectBeginCode) {
      stateStack.push({ ctm: [...ctm], lineWidth, clipRect: clipRect ? { ...clipRect } : null });
      if (Array.isArray(args) && args.length > 0 && args[0]) {
        const nums = toNumberArray(args[0]);
        if (nums.length >= 6) {
          ctm = mergeTransform(ctm, [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]]);
        }
      }
      if (Array.isArray(args) && args.length > 1 && args[1]) {
        const bbox = toNumberArray(args[1]);
        if (bbox.length >= 4) {
          const m = mergeTransform(viewportTransform, ctm);
          const applyPt = (x: number, y: number): [number, number] => [
            m[0] * x + m[2] * y + m[4],
            m[1] * x + m[3] * y + m[5],
          ];
          const pts = [
            applyPt(bbox[0], bbox[1]),
            applyPt(bbox[2], bbox[1]),
            applyPt(bbox[0], bbox[3]),
            applyPt(bbox[2], bbox[3]),
          ];
          clipRect = intersectClipBox(clipRect, {
            minX: Math.min(...pts.map(p => p[0])),
            minY: Math.min(...pts.map(p => p[1])),
            maxX: Math.max(...pts.map(p => p[0])),
            maxY: Math.max(...pts.map(p => p[1])),
          });
        }
      }
      continue;
    }
    if (paintFormXObjectEndCode !== undefined && fn === paintFormXObjectEndCode) {
      const prev = stateStack.pop();
      if (prev) {
        ctm = prev.ctm;
        lineWidth = prev.lineWidth;
        clipRect = prev.clipRect;
      }
      continue;
    }
    if ((clipCode !== undefined && fn === clipCode) || (eoClipCode !== undefined && fn === eoClipCode)) {
      const box = computePendingPathBox();
      if (box) {
        clipRect = intersectClipBox(clipRect, box);
      }
      continue;
    }
    if (transformCode !== undefined && fn === transformCode) {
      const nums = toNumberArray(args);
      if (nums.length >= 6) {
        ctm = mergeTransform(ctm, [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]]);
      }
      continue;
    }
    if (setLineWidthCode !== undefined && fn === setLineWidthCode) {
      const nums = toNumberArray(args);
      if (nums.length > 0 && Number.isFinite(nums[0]) && nums[0] > 0) {
        lineWidth = nums[0];
      }
      continue;
    }
    if (imageOpCodes.has(fn)) {
      const m = mergeTransform(viewportTransform, ctm);
      const pts: Array<[number, number]> = [
        [m[4], m[5]],
        [m[0] + m[4], m[1] + m[5]],
        [m[2] + m[4], m[3] + m[5]],
        [m[0] + m[2] + m[4], m[1] + m[3] + m[5]],
      ];
      const minX = Math.max(0, Math.min(...pts.map(p => p[0])));
      const maxX = Math.min(localViewport.width, Math.max(...pts.map(p => p[0])));
      const minY = Math.max(0, Math.min(...pts.map(p => p[1])));
      const maxY = Math.min(localViewport.height, Math.max(...pts.map(p => p[1])));
      const w = maxX - minX;
      const h = maxY - minY;
      // Keep small sub-figures here; figureRegions.ts handles clustering and final size filtering.
      // Still exclude tiny icons/logos and full-page scanned backgrounds.
      const isTooSmall = w < localViewport.width * 0.03 || h < localViewport.height * 0.02;
      const isFullPageBg = w > localViewport.width * 0.94 && h > localViewport.height * 0.94;
      if (Number.isFinite(w) && Number.isFinite(h) && !isTooSmall && !isFullPageBg) {
        const clippedImg = clipRectToActive({ x: minX, y: minY, width: w, height: h });
        if (clippedImg && clippedImg.width >= localViewport.width * 0.03 && clippedImg.height >= localViewport.height * 0.02) {
          rawImageRects.push(clippedImg);
        }
      }
      continue;
    }

    if (constructPathCode !== undefined && fn === constructPathCode) {
      // In PDF.js 3.x, args[2] (minMax) is [minX, maxX, minY, maxY] rather than
      // [minX, minY, maxX, maxY]. Normalize once so both pendingBoxes and
      // pendingVectorBoxes get accurate screen-space bounding boxes.
      let normalizedArgs: unknown = args;
      if (!isDrawOpsShape(args) && Array.isArray(args) && args.length >= 3) {
        const mm = toNumberArray(args[2]);
        if (mm.length >= 4 && mm[0] <= mm[1] && mm[2] <= mm[3]) {
          normalizedArgs = [args[0], args[1], [mm[0], mm[2], mm[1], mm[3]]];
        }
      }
      const extracted = extractPathLines(normalizedArgs, ctm, viewportTransform, OPS);
      pendingLines.push(...extracted.lines);
      pendingBoxes.push(...extracted.boxes);
      pendingVectorBoxes.push(...extracted.boxes);
      // PDF.js 4.x+ 把绘制算子合进了 constructPath 自身（args[0] 为 stroke/closeStroke 等），
      // 后面不再跟独立的 stroke 算子，所以必须在这里立即冲刷。
      // 3.x 的 args[0] 是算子数组，不会命中这个分支。
      const embeddedOp = isDrawOpsShape(args) ? Number((args as unknown[])[0]) : NaN;
      if (Number.isFinite(embeddedOp)) {
        if (isStrokeLikeOp(embeddedOp, OPS)) {
          flushPath(true);
        } else if (
          (fillCode !== undefined && embeddedOp === fillCode) ||
          (eoFillCode !== undefined && embeddedOp === eoFillCode)
        ) {
          flushPath(false, true);
        } else {
          // clip / endPath / other non-painting consumer: discard pending path
          flushPath(false, false);
        }
      }
      continue;
    }

    if (isStrokeLikeOp(fn, OPS)) {
      flushPath(true);
      continue;
    }

    const isFillOp =
      (fillCode !== undefined && fn === fillCode) ||
      (eoFillCode !== undefined && fn === eoFillCode);
    // PDF 规范中 W/W* (clip/eoClip) 不消费路径，后续仍可能紧跟 stroke/fill；仅绘制算子和 endPath (n) 结束路径
    const consumesPath =
      isFillOp ||
      (endPathCode !== undefined && fn === endPathCode);
    if (consumesPath) {
      flushPath(false, isFillOp);
    }
  }

  flushPath(false);

  const inBounds = candidates.filter(c => {
    if (!Number.isFinite(c.x1) || !Number.isFinite(c.x2) || !Number.isFinite(c.y)) return false;
    if (c.y < 0 || c.y > localViewport.height) return false;
    const width = c.x2 - c.x1;
    if (width < localViewport.width * 0.25) return false;
    return c.x2 > 0 && c.x1 < localViewport.width;
  });

  inBounds.sort((a, b) => a.y - b.y);
  const merged: HorizontalRule[] = [];
  for (const c of inBounds) {
    const prev = merged[merged.length - 1];
    const yTol = Math.max(2, c.thickness * 1.2);
    if (prev && Math.abs(prev.y - c.y) <= yTol) {
      prev.x1 = Math.min(prev.x1, c.x1);
      prev.x2 = Math.max(prev.x2, c.x2);
      prev.y = (prev.y + c.y) / 2;
      prev.thickness = Math.max(prev.thickness, c.thickness);
    } else {
      merged.push({
        id: `hr-${merged.length}`,
        x1: c.x1,
        x2: c.x2,
        y: c.y,
        thickness: c.thickness,
      });
    }
  }

  const horizontalRules = merged.filter(r => (r.x2 - r.x1) >= localViewport.width * 0.25);
  const imageRects = mergeAdjacentRects(rawImageRects, 12);
  const vectorRects = mergeAdjacentRects(rawVectorRects, 6);
  const figureFrames = mergeAdjacentRects(rawFigureFrames, 6);
  return { horizontalRules, imageRects, vectorRects, figureFrames };
}
