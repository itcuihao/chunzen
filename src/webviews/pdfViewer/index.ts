import { captionPatterns, findTriageCaption, matchesCaption } from '../captionLinks';
import { positionCitationPopover, watchCitationPopover } from '../citationPopover';
import { resolvePageHighlightQuads } from './pdfHighlightQuads';
import type { FigurePreviewRequest, FigurePreviewResult, GetPdfHighlightQuadsMessage, PdfHighlightQuadsResultMessage, PdfPagesTextResultMessage } from '../../types/messages';
import { parseExportRange } from '../../services/exportPageRange';
import { THEMES, oneOf } from '../../services/settingsNormalize';
import type { LayoutConfig } from '../../types/config';
// PDF viewer webview entry point

import { initPdfJs, loadPdf, PdfDocument, PdfViewport, RichTextContent, TextItem, ImageRect, HorizontalRule, renderPageToCanvas, getPageText, extractPageGeometry } from './pdfRenderer';
import { pdfjs } from './pdfjsRuntime';
import { buildTextLayer, Paragraph, LayoutHints } from './textLayer';
import { resolveFigureRegions } from './figureRegions';
import { resolveTableRegions, extractTableCitationHotspots, markTableReplacedHorizontalRules, type TableViewportTextItem } from './tableRegions';
import { resolveFormulaRegions } from './formulaRegions';
import {
  detectLayoutProfile,
  normalizeLayoutProfileId,
  type LayoutProfileId,
  type ResolvedLayoutProfileId,
} from './layoutProfiles';
import { createTranslator, type MessageKey, type MessageParams } from '../sidePanel/i18n/dictionary';
import { DoiExtractor } from '../../services/doiExtractor';
import { extractKeywordsFromPdfMetadata, extractKeywordsFromText, mergePaperKeywords } from '../../services/keywordExtractor';
import { findCitationSlices } from './citationRanges';
import { generateBibTeX, sanitizeHttpsPdfUrl, safeDoiUrl } from '../../services/citationHelpers';
import { extractStandaloneReferenceNumber } from './textRules';
import type { CitationDocumentState, CitationWork, LocalBibliographyEntry, SelectionHighlight, TriageCaption, TriageParagraph } from '../../types/models';
import * as bibliography from './bibliography';
import { extractPaperTriage, isReferencesHeading, isPostReferencesHeading, normalizeCaptionMatchText } from '../../services/paperTriageExtractor';
import { ReflowView, type ReflowAiResult } from './reflowView';


declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };

const vscode = acquireVsCodeApi();

const defaultLayoutConfig: LayoutConfig = {
  useModel: false,
  modelEndpoint: '',
  timeoutMs: 3500,
  hoverHighlightStyle: 'overlay',
  theme: 'auto',
  renderScale: 'auto'
};

let pdfDoc: PdfDocument | null = null;
let currentPage = 1;
let totalPages = 0;
let scale = 1.2;
let renderEpoch = 0;
let layoutConfig: LayoutConfig = { ...defaultLayoutConfig };
let citationState: CitationDocumentState | null = null;
let localBibliographyEntries: LocalBibliographyEntry[] = [];
let letterKeys = new Set<string>();
let layoutProfileSelection: LayoutProfileId = 'auto';
let resolvedLayoutProfile: ResolvedLayoutProfileId = 'biomed-2col';
let layoutProfileDetectedBy: 'doi' | 'journal' | 'cjk' | 'geometry' | 'default' | 'manual' = 'default';
let lastDetectedFirstPageMeta: { doi?: string; firstPageText?: string } = {};

function emitLayoutProfileState(): void {
  vscode.postMessage({
    type: 'layout-profile-state',
    selection: layoutProfileSelection,
    resolved: resolvedLayoutProfile,
    reason: layoutProfileDetectedBy
  });
}

// ── UI language (independent from translation target language) ──
let resolvedUiLanguage: 'zh-CN' | 'en' = document.documentElement.lang === 'en' ? 'en' : 'zh-CN';
let translate: (key: MessageKey, params?: MessageParams) => string = createTranslator(resolvedUiLanguage);
type LoadingStage = { kind: 'reading' } | { kind: 'rendering' } | { kind: 'error'; detail: string };
let loadingStage: LoadingStage = { kind: 'reading' };

function applyUiLanguage(language: unknown): void {
  const next = language === 'en' ? 'en' : 'zh-CN';
  resolvedUiLanguage = next;
  translate = createTranslator(next);
  document.documentElement.lang = next;
  document.title = translate('pdf.title');
  applyToolbarLabels();
  applyLoadingText();
  if (pdfCitationPopoverState) renderPdfCitationPopover();
}

let pdfFullscreenState = false;

function applyToolbarLabels(): void {
  const setTitle = (id: string, key: MessageKey, shortcut = '') => {
    const el = document.getElementById(id);
    if (!el) return;
    const label = translate(key);
    el.title = label + shortcut;
    el.setAttribute('aria-label', label);
  };
  setTitle('btn-outline', 'pdf.toolbar.outline');
  setTitle('btn-prev', 'pdf.toolbar.prev');
  setTitle('btn-next', 'pdf.toolbar.next');
  setTitle('btn-nav-back', 'pdf.toolbar.navBack', ' (Alt+←)');
  setTitle('btn-nav-forward', 'pdf.toolbar.navForward', ' (Alt+→)');
  setTitle('btn-zoom-out', 'pdf.toolbar.zoomOut');
  setTitle('btn-zoom-in', 'pdf.toolbar.zoomIn');
  const setTooltip = (id: string, key: MessageKey, shortKey: MessageKey = key) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.dataset.tooltip = translate(shortKey);
    el.setAttribute('aria-label', translate(key));
  };
  setTooltip('btn-home', 'tabs.home');
  setTooltip('btn-fit', 'pdf.toolbar.fit');
  setTooltip('btn-capture', 'pdf.toolbar.capture', 'pdf.toolbar.captureShort');
  setTooltip(
    'btn-fullscreen',
    pdfFullscreenState ? 'pdf.toolbar.openPanel' : 'pdf.toolbar.fullscreen',
    pdfFullscreenState ? 'pdf.toolbar.openPanelShort' : 'pdf.toolbar.fullscreenShort'
  );
  const outlineHeader = document.getElementById('outline-header');
  if (outlineHeader) outlineHeader.textContent = translate('pdf.outline.title');
  const modePdfBtn = document.getElementById('btn-mode-pdf');
  if (modePdfBtn) modePdfBtn.textContent = translate('pdf.toolbar.modePdf');
  const modeReflowBtn = document.getElementById('btn-mode-reflow');
  if (modeReflowBtn) modeReflowBtn.textContent = translate('pdf.toolbar.modeReflow');
  setTooltip('btn-mode-pdf', 'pdf.toolbar.modePdfTip');
  setTooltip('btn-mode-reflow', 'pdf.toolbar.modeReflowTip');
}

function applyLoadingText(): void {
  const loadingTextEl = loadingOverlay.querySelector('.loading-text');
  if (!loadingTextEl) return;
  if (loadingStage.kind === 'reading') loadingTextEl.textContent = translate('pdf.loading.reading');
  else if (loadingStage.kind === 'rendering') loadingTextEl.textContent = translate('pdf.loading.rendering');
  else loadingTextEl.textContent = translate('pdf.loading.error', { message: loadingStage.detail });
}

function setLoadingStage(stage: LoadingStage): void {
  loadingStage = stage;
  applyLoadingText();
}

function applyTheme(theme: LayoutConfig['theme']) {
  document.body.classList.toggle('theme-light', theme === 'light');
  document.body.classList.toggle('theme-white', theme === 'white');
  document.body.classList.toggle('theme-dark', theme === 'dark');
}

// Removed hover/selection translation state variables

// Translation states
let currentParagraphs: Paragraph[] = [];
let currentParagraphsPage = 0;
let currentLanguageEpoch = 0;
let currentTargetLanguage = 'zh-CN';
type CachedTranslation = { sourceText: string; translatedText: string };
const pageTranslationsCache = new Map<number, Map<string, CachedTranslation>>();
const pageRichContentCache = new Map<number, RichTextContent>();
const readPages = new Set<number>();
const repeatCandidateSignaturesByPage = new Map<number, Set<string>>();
const repeatSignaturePages = new Map<string, Set<number>>();
let paragraphHoverOverlay: HTMLDivElement | null = null;

// DOM refs
const container = document.getElementById('pdf-container')!;
const loadingOverlay = document.getElementById('loading-overlay')!;
const pageTotalEl = document.getElementById('page-total')!;
const pageInputEl = document.getElementById('page-input') as HTMLInputElement;
const zoomLevelEl = document.getElementById('zoom-level')!;
const pdfTitleEl = document.getElementById('pdf-title')!;
const canvas = document.getElementById('pdf-canvas') as HTMLCanvasElement;
const textLayer = document.getElementById('text-layer')!;

// Canvas wrapper
const wrapper = document.createElement('div');
wrapper.id = 'canvas-wrapper';
container.appendChild(wrapper);
wrapper.appendChild(canvas);
wrapper.appendChild(textLayer);

// Reflowed English reading mode ("精读原文")
const reflowContainer = document.getElementById('reflow-container');
let leftViewMode: 'pdf' | 'reflow' = 'pdf';
const reflowView = reflowContainer
  ? new ReflowView(reflowContainer, {
      onCitationHover: schedulePdfCitationHover,
      onCitationLeave: leavePdfCitation,
      onCitationClick: pinPdfCitation,
      onCaptionClick: findAndJumpToCaption,
      onSwitchToPdf: () => setLeftViewMode('pdf'),
      postMessage: (msg) => vscode.postMessage(msg),
      onParagraphHover: (paragraphId, scroll, sentenceIndex, anchorY) => {
        vscode.postMessage({
          type: 'pdf-hover',
          id: paragraphId ?? undefined,
          scroll,
          ...(sentenceIndex !== undefined ? { sentenceIndex } : {}),
          ...(anchorY !== undefined ? { anchorY } : {})
        });
      },
      getTranslate: () => translate
    })
  : null;

function getActiveScrollContainer(): HTMLElement {
  return leftViewMode === 'reflow' && reflowContainer ? reflowContainer : container;
}

function setLeftViewMode(mode: 'pdf' | 'reflow'): void {
  leftViewMode = mode;
  const pdfBtn = document.getElementById('btn-mode-pdf');
  const reflowBtn = document.getElementById('btn-mode-reflow');
  pdfBtn?.classList.toggle('active', mode === 'pdf');
  reflowBtn?.classList.toggle('active', mode === 'reflow');
  pdfBtn?.setAttribute('aria-pressed', String(mode === 'pdf'));
  reflowBtn?.setAttribute('aria-pressed', String(mode === 'reflow'));
  container.classList.toggle('hidden', mode === 'reflow');
  reflowContainer?.classList.toggle('hidden', mode !== 'reflow');
  if (mode === 'reflow' && reflowView) {
    reflowView.setFontScale(scale / 1.2);
    reflowView.ensureRendered();
  }
}

document.getElementById('btn-mode-pdf')?.addEventListener('click', () => setLeftViewMode('pdf'));
document.getElementById('btn-mode-reflow')?.addEventListener('click', () => setLeftViewMode('reflow'));

interface NavSnapshot {
  page: number;
  scrollTop: number;
  viewMode: 'pdf' | 'reflow';
}

const navHistoryPill = document.getElementById('nav-history-pill');
const navBackBtn = document.getElementById('btn-nav-back') as HTMLButtonElement;
const navForwardBtn = document.getElementById('btn-nav-forward') as HTMLButtonElement;
const navBackStack: NavSnapshot[] = [];
const navForwardStack: NavSnapshot[] = [];
let pendingScrollRestore: NavSnapshot | null = null;
let navigationId = 0;

function captureNavSnapshot(): NavSnapshot {
  // 连续返回时，容器可能还停留在上一页的滚动位置。
  if (pendingScrollRestore?.page === currentPage && pendingScrollRestore.viewMode === leftViewMode) {
    return pendingScrollRestore;
  }
  return { page: currentPage, scrollTop: getActiveScrollContainer().scrollTop, viewMode: leftViewMode };
}

function updateNavButtons(): void {
  const hasBack = navBackStack.length > 0;
  const hasForward = navForwardStack.length > 0;
  navBackBtn.disabled = !hasBack;
  navForwardBtn.disabled = !hasForward;
  const prevPage = hasBack ? navBackStack[navBackStack.length - 1].page : null;
  navBackBtn.textContent = prevPage !== null ? `↶ P.${prevPage}` : '↶';
  navHistoryPill?.classList.toggle('visible', hasBack || hasForward);
}

function pushNavSnapshot(stack: NavSnapshot[], snapshot: NavSnapshot): void {
  stack.push(snapshot);
  if (stack.length > 20) stack.shift();
}

function recordJumpBefore(targetPage: number): void {
  if (!pdfDoc || !Number.isInteger(targetPage) || targetPage < 1 || targetPage > totalPages) return;
  const snapshot = captureNavSnapshot();
  const top = navBackStack[navBackStack.length - 1];
  if (!top || top.page !== snapshot.page || top.viewMode !== snapshot.viewMode ||
      Math.abs(top.scrollTop - snapshot.scrollTop) > 40) {
    pushNavSnapshot(navBackStack, snapshot);
  }
  navForwardStack.length = 0;
  updateNavButtons();
}

function jumpToPage(page: number, citationTarget?: CitationJumpTarget): void {
  if (!pdfDoc || !Number.isInteger(page)) return;
  const target = Math.max(1, Math.min(totalPages, page));
  if (target === currentPage && !citationTarget?.key && !citationTarget?.text) return;
  recordJumpBefore(target);
  void goToPage(target, undefined, citationTarget);
}

function restorePendingScroll(): void {
  if (pendingScrollRestore?.page !== currentPage) return;
  if (leftViewMode === pendingScrollRestore.viewMode) {
    getActiveScrollContainer().scrollTop = pendingScrollRestore.scrollTop;
  }
  pendingScrollRestore = null;
}

function navigateHistory(direction: 'back' | 'forward'): void {
  const back = direction === 'back';
  const target = (back ? navBackStack : navForwardStack).pop();
  if (!target) return;
  pushNavSnapshot(back ? navForwardStack : navBackStack, captureNavSnapshot());
  updateNavButtons();
  if (leftViewMode !== target.viewMode) setLeftViewMode(target.viewMode);
  pendingScrollRestore = target;
  if (target.page === currentPage) {
    navigationId++;
    restorePendingScroll();
  } else {
    void goToPage(target.page, 'keep');
  }
}

navBackBtn.addEventListener('click', () => navigateHistory('back'));
navForwardBtn.addEventListener('click', () => navigateHistory('forward'));

async function loadPdfDocument() {
  navBackStack.length = 0;
  navForwardStack.length = 0;
  pendingScrollRestore = null;
  navigationId++;
  updateNavButtons();
  try {
    const t0 = performance.now();
    repeatCandidateSignaturesByPage.clear();
    repeatSignaturePages.clear();
    const globals = window as unknown as Record<string, string>;
    initPdfJs({
      workerSrc: globals.PDFJS_WORKER,
      cMapUrl: globals.PDFJS_CMAPS,
      standardFontDataUrl: globals.PDFJS_FONTS,
    });
    setLoadingStage({ kind: 'reading' });
    pdfDoc = await loadPdf((window as unknown as Record<string, string>).PDF_SRC);
    console.log(`[PDF Viewer] loadPdf took ${Math.round(performance.now() - t0)}ms`);
    totalPages = pdfDoc.numPages;
    const totalPagesText = `/ ${totalPages}`;
    pageTotalEl.textContent = totalPagesText;
    updateEdgePageButtons();

    // 尽早通知扩展端文档指纹与就绪（同步主题/渲染倍率配置、高亮与右侧面板）
    const fingerprint = pdfDoc.fingerprints?.[0]?.trim();
    if (fingerprint) {
      vscode.postMessage({ type: 'pdf-fingerprint', fingerprint });
    }
    vscode.postMessage({
      type: 'triage-identity-resolved',
      ...(fingerprint ? { fingerprint } : {}),
    });
    vscode.postMessage({ type: 'ready' });

    // 元数据与目录树不阻塞首屏渲染，改为后台并发读取
    let pdfMetaKeywordsPromise: Promise<string[]> = Promise.resolve([]);
    pdfMetaKeywordsPromise = pdfDoc.getMetadata()
      .then(meta => {
        if (meta?.info?.Title) pdfTitleEl.textContent = meta.info.Title;
        return extractKeywordsFromPdfMetadata(meta?.info?.Keywords);
      })
      .catch(() => []);

    pdfDoc.getOutline()
      .then(outline => {
        const outlineBtn = document.getElementById('btn-outline');
        if (outline && outline.length > 0) {
          const outlineTreeEl = document.getElementById('outline-tree')!;
          outlineTreeEl.innerHTML = '';
          renderOutlineNode(outline, outlineTreeEl);
          outlineBtn?.classList.remove('hidden');
        } else {
          outlineBtn?.classList.add('hidden');
        }
      })
      .catch(err => {
        console.warn('[PDF Viewer] Failed to load outline:', err);
        document.getElementById('btn-outline')?.classList.add('hidden');
      });

    setLoadingStage({ kind: 'rendering' });
    const tRender0 = performance.now();
    await renderCurrentPage();
    console.log(`[PDF Viewer] first page ready in ${Math.round(performance.now() - tRender0)}ms (total ${Math.round(performance.now() - t0)}ms)`);

    // 首页 DOI/ISSN/Keywords 提取异步执行；后台全文扫描延迟 2s 启动，避免与首屏及切换抢占资源
    extractMetaFromFirstPage(pdfMetaKeywordsPromise).catch(err => console.warn('[PDF Viewer] Meta extract error:', err));
    setTimeout(() => {
      startBackgroundScan().catch(err => console.error('[PDF Viewer] Background scan error:', err));
    }, 2000);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    setLoadingStage({ kind: 'error', detail: msg });
  }
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function capturePageImageDataUrl(targetCanvas: HTMLCanvasElement): string | undefined {
  try {
    if (!targetCanvas || !targetCanvas.width || !targetCanvas.height) return undefined;
    const dataUrl = targetCanvas.toDataURL('image/jpeg', 0.88);
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg;base64,') || dataUrl.length < 32) {
      return undefined;
    }
    return dataUrl;
  } catch {
    return undefined;
  }
}

function toNormalizedParagraphBBox(
  para: Paragraph,
  viewportWidth: number,
  viewportHeight: number
): { x: number; y: number; width: number; height: number } | undefined {
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) {
    return undefined;
  }
  const { x, y, width, height } = para;
  if (![x, y, width, height].every(Number.isFinite)) return undefined;
  const x1 = clampUnit(x / viewportWidth);
  const y1 = clampUnit(y / viewportHeight);
  const x2 = clampUnit((x + width) / viewportWidth);
  const y2 = clampUnit((y + height) / viewportHeight);
  const normalizedWidth = x2 - x1;
  const normalizedHeight = y2 - y1;
  if (!(normalizedWidth > 0) || !(normalizedHeight > 0)) return undefined;
  return { x: x1, y: y1, width: normalizedWidth, height: normalizedHeight };
}

async function renderCurrentPage() {
  if (!pdfDoc) return;
  const epoch = ++renderEpoch;
  const renderedPage = currentPage;
  readPages.add(renderedPage);

  const page = await pdfDoc.getPage(renderedPage);
  if (epoch !== renderEpoch) return;

  const multiplier = renderScaleToMultiplier(layoutConfig.renderScale);
  const viewport = await renderPageToCanvas(page, canvas, scale, multiplier);
  if (epoch !== renderEpoch) return;

  // 共享 canvas 会在后续 await 期间被下一次渲染覆盖，这里同步抓取本次底图
  const pageImageDataUrl = capturePageImageDataUrl(canvas);
  const pageWidth = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : undefined;
  const pageHeight = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : undefined;

  wrapper.style.width = viewport.width + 'px';
  wrapper.style.height = viewport.height + 'px';
  textLayer.style.width = viewport.width + 'px';
  textLayer.style.height = viewport.height + 'px';
  // 画布渲染完成即刻撤掉遮罩，后续文本层与侧栏同步不阻塞视觉呈现
  hideLoading();

  let items = pageRichContentCache.get(renderedPage);
  if (!items) {
    items = await getPageText(page);
    if (epoch !== renderEpoch) return;
    pageRichContentCache.set(renderedPage, items);
  } else if (items.rulesExtracted === false) {
    const geometry = await extractPageGeometry(page);
    if (epoch !== renderEpoch) return;
    items = {
      ...items,
      horizontalRules: geometry.horizontalRules,
      imageRects: geometry.imageRects,
      vectorRects: geometry.vectorRects,
      figureFrames: geometry.figureFrames,
      rulesExtracted: true
    };
    pageRichContentCache.set(renderedPage, items);
  }

  // Scale horizontal rules, image rects, vector rects and figure frames for the current scale
  const scaleRect = (r: ImageRect): ImageRect => ({
    x: r.x * scale,
    y: r.y * scale,
    width: r.width * scale,
    height: r.height * scale
  });
  const scaledImageRects: ImageRect[] = (items.imageRects || []).map(scaleRect);
  const scaledVectorRects: ImageRect[] = (items.vectorRects || []).map(scaleRect);
  const scaledFigureFrames: ImageRect[] = (items.figureFrames || []).map(scaleRect);
  const renderedRichContent: RichTextContent = {
    ...items,
    horizontalRules: items.horizontalRules.map(r => ({
      id: r.id,
      x1: r.x1 * scale,
      x2: r.x2 * scale,
      y: r.y * scale,
      thickness: r.thickness * scale
    })),
    imageRects: scaledImageRects,
    vectorRects: scaledVectorRects,
    figureFrames: scaledFigureFrames
  };

  // 始终用 PDF 原始坐标分段，缩放只影响最终显示位置。
  const layoutViewport = page.getViewport({ scale: 1 });
  const modelHints = await getLayoutHints(items, layoutViewport);
  if (epoch !== renderEpoch) return;
  const { paragraphs: newParagraphs, columnsCount, sentences } = buildTextLayer(textLayer, items, layoutViewport, {
    outputScale: viewport.scale,
    layoutHints: modelHints || undefined,
    pageNumber: renderedPage,
    layoutProfile: resolvedLayoutProfile
  });
  ensureParagraphHoverOverlay();
  applyRepeatedNoiseSkips(renderedPage, newParagraphs, viewport.width, viewport.height);
  injectFigureImageSnapshots(newParagraphs, viewport, scaledImageRects, scaledVectorRects, scaledFigureFrames);
  injectTableImageFallback(newParagraphs, viewport, renderedRichContent.horizontalRules, scaledVectorRects, renderedRichContent.items);
  injectFormulaImageSnapshots(newParagraphs, viewport);

  currentParagraphs = newParagraphs;
  currentParagraphsPage = renderedPage;
  activeHoverParagraphId = null;
  hideParagraphHoverOverlay();
  clearPdfCitationHoverTimer();
  hidePdfCitationPopover();
  for (const paragraph of currentParagraphs) {
    annotateCitationSpans((paragraph.sentences ?? []).flatMap(sentence => sentences.get(sentence.id)?.spans ?? []), paragraph.text);
  }

  // Retrieve cached translations for current page if available
  const cacheObj = pageTranslationsCache.get(renderedPage);
  const translations = cacheObj && newParagraphs.flatMap(({ id, text, skipped }) => {
    const cached = cacheObj.get(id);
    return !skipped && cached?.sourceText === text ? [{ id, translatedText: cached.translatedText }] : [];
  });

  if (reflowView && renderedPage === currentPage) {
    reflowView.setFontScale(scale / 1.2);
    reflowView.setData(renderedPage, newParagraphs, columnsCount);
  }

  restorePendingScroll();

  // Send page text loaded message to extension host
  vscode.postMessage({
    type: 'page-text-loaded',
    pageNumber: renderedPage,
    targetLanguage: currentTargetLanguage,
    languageEpoch: currentLanguageEpoch,
    ...(pageImageDataUrl ? { pageImageDataUrl } : {}),
    ...(pageWidth !== undefined ? { pageWidth } : {}),
    ...(pageHeight !== undefined ? { pageHeight } : {}),
    paragraphs: newParagraphs.map(p => {
      const bbox = toNormalizedParagraphBBox(p, viewport.width, viewport.height);
      const fontSizeRatio =
        Number.isFinite(p.fontSize) && p.fontSize > 0 && Number.isFinite(viewport.width) && viewport.width > 0
          ? p.fontSize / viewport.width
          : undefined;
      return {
        id: p.id,
        text: p.text,
        section: p.section,
        columnIndex: p.columnIndex,
        sentences: p.sentences,
        fontSize: Math.round(p.fontSize / scale * 10) / 10,
        height: Math.round(p.height / scale * 10) / 10,
        bold: p.bold,
        blockType: p.blockType,
        skipped: p.skipped,
        skipReason: p.skipReason,
        lineMarker: p.lineMarker,
        ruleX1: p.ruleX1 !== undefined ? Math.round(p.ruleX1 / scale * 10) / 10 : undefined,
        ruleX2: p.ruleX2 !== undefined ? Math.round(p.ruleX2 / scale * 10) / 10 : undefined,
        imageDataUrl: p.imageDataUrl,
        imageAlt: p.imageAlt,
        ...(p.citationHotspots?.length ? { citationHotspots: p.citationHotspots } : {}),
        ...(bbox ? { bbox } : {}),
        ...(fontSizeRatio !== undefined ? { fontSizeRatio } : {}),
      };
    }),
    columnsCount,
    translations
  });
}

function normalizeRepeatSignature(text: string): string {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' <url> ')
    .replace(/\bwww\.\S+/g, ' <url> ')
    .replace(/\b\d{4,}\b/g, ' <num> ')
    .replace(/\s+/g, ' ')
    .replace(/[|•·]+/g, ' ')
    .trim();
}

function isRepeatNoiseCandidate(para: Paragraph, viewportWidth: number, viewportHeight: number): boolean {
  if (para.lineMarker === 'horizontal-rule') return false;
  if (!para.text || !para.text.trim()) return false;

  const text = para.text.trim();
  if (text.length < 14 || text.length > 260) return false;

  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return false;

  const yTop = para.y;
  const yBottom = para.y + para.height;
  const nearTop = yTop < viewportHeight * 0.14;
  const nearBottom = yBottom > viewportHeight * 0.86;
  const rightEdge = para.section === 'right' || (para.x > viewportWidth * 0.62 && para.width < viewportWidth * 0.45);
  const leftEdge = para.x < viewportWidth * 0.06 && para.width < viewportWidth * 0.45;
  const edgeLike = nearTop || nearBottom || rightEdge || leftEdge;

  if (!edgeLike) return false;

  const lower = text.toLowerCase();
  const hasDoiCue =
    /\bdoi:\s*/i.test(text) ||
    /\bdoi\.org\b/i.test(lower) ||
    /\b10\.\d{4,9}\//.test(text);
  const hasMetaCue =
    hasDoiCue ||
    lower.includes('downloaded') ||
    lower.includes('copyright') ||
    lower.includes('all rights reserved') ||
    lower.includes('http://') ||
    lower.includes('https://') ||
    lower.includes('www.');

  if (hasMetaCue) return true;

  // Without explicit metadata cues, only treat short template-like edge lines as candidates.
  // This avoids skipping real body prose at the top of continuation pages.
  const looksTemplateLine = tokens.length <= 10 && text.length <= 90;
  return looksTemplateLine;
}

interface RepeatNoiseState {
  candidatesByPage: Map<number, Set<string>>;
  signaturePages: Map<string, Set<number>>;
}

const globalRepeatNoiseState: RepeatNoiseState = {
  candidatesByPage: repeatCandidateSignaturesByPage,
  signaturePages: repeatSignaturePages,
};

function addRepeatSignature(state: RepeatNoiseState, pageNumber: number, signature: string): void {
  let pages = state.signaturePages.get(signature);
  if (!pages) {
    pages = new Set<number>();
    state.signaturePages.set(signature, pages);
  }
  pages.add(pageNumber);
}

function removePageRepeatSignatures(state: RepeatNoiseState, pageNumber: number): void {
  const prev = state.candidatesByPage.get(pageNumber);
  if (!prev) return;
  for (const sig of prev) {
    const pages = state.signaturePages.get(sig);
    if (!pages) continue;
    pages.delete(pageNumber);
    if (pages.size === 0) state.signaturePages.delete(sig);
  }
}

function applyRepeatedNoiseSkipsWithState(
  state: RepeatNoiseState,
  pageNumber: number,
  paragraphs: Paragraph[],
  viewportWidth: number,
  viewportHeight: number
): void {
  removePageRepeatSignatures(state, pageNumber);

  const signatures = new Set<string>();
  for (const para of paragraphs) {
    if (!isRepeatNoiseCandidate(para, viewportWidth, viewportHeight)) continue;
    const sig = normalizeRepeatSignature(para.text);
    if (!sig || sig.length < 12) continue;
    signatures.add(sig);
  }

  state.candidatesByPage.set(pageNumber, signatures);
  for (const sig of signatures) addRepeatSignature(state, pageNumber, sig);

  for (const para of paragraphs) {
    if (para.skipped || para.lineMarker === 'horizontal-rule') continue;
    const topBodyLike =
      para.y < viewportHeight * 0.14 &&
      para.text.length > 120 &&
      para.text.split(/\s+/).filter(Boolean).length >= 18 &&
      !/^https?:\/\//i.test(para.text.trim());
    if (topBodyLike) continue;
    if (!isRepeatNoiseCandidate(para, viewportWidth, viewportHeight)) continue;
    const sig = normalizeRepeatSignature(para.text);
    const pages = state.signaturePages.get(sig);
    if (pages && pages.size >= 2) {
      para.skipped = true;
      para.skipReason = 'repeated-noise';
    }
  }
}

function applyRepeatedNoiseSkips(
  pageNumber: number,
  paragraphs: Paragraph[],
  viewportWidth: number,
  viewportHeight: number
): void {
  applyRepeatedNoiseSkipsWithState(
    globalRepeatNoiseState,
    pageNumber,
    paragraphs,
    viewportWidth,
    viewportHeight
  );
}

function isValidLayoutHints(data: unknown): data is LayoutHints {
  if (!data || typeof data !== 'object') return false;
  const x = data as Record<string, unknown>;
  if (x.columnsCount !== undefined && typeof x.columnsCount !== 'number') return false;
  if (x.sidebarGutterX !== undefined && typeof x.sidebarGutterX !== 'number') return false;
  if (x.gutters !== undefined && !Array.isArray(x.gutters)) return false;
  return true;
}

async function getLayoutHints(
  richContent: Awaited<ReturnType<typeof getPageText>>,
  viewport?: { width: number; height: number; scale: number }
): Promise<LayoutHints | null> {
  if (!layoutConfig.useModel) return null;
  const endpoint = layoutConfig.modelEndpoint.trim();
  if (!endpoint) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, layoutConfig.timeoutMs || 3500));
  try {
    // Expected response shape (MVP):
    // { columnsCount?: number, gutters?: number[], sidebarGutterX?: number }
    const imageDataUrl = canvas.toDataURL('image/jpeg', 0.85);
    const imageBase64 = imageDataUrl.includes(',') ? imageDataUrl.split(',')[1] : imageDataUrl;
    const payload = {
      pageNumber: currentPage,
      imageBase64,
      imageMimeType: 'image/jpeg',
      imageWidth: canvas.width,
      imageHeight: canvas.height,
      viewport: viewport ? {
        width: viewport.width,
        height: viewport.height,
        scale: viewport.scale
      } : undefined,
      items: richContent.items.map(it => ({
        str: it.str,
        transform: it.transform,
        width: it.width,
        height: it.height,
        fontName: it.fontName
      }))
    };
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if (!resp.ok) return null;
    const data: unknown = await resp.json();
    const hints = toLayoutHints(data, viewport?.width ?? canvas.width);
    return hints;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type LayoutBox = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: string;
};

function toLayoutHints(data: unknown, pageWidth: number): LayoutHints | null {
  if (isValidLayoutHints(data)) return data;
  const boxes = extractLayoutBoxes(data);
  if (boxes.length < 4) return null;

  const textLike = boxes.filter(b => !/table|figure|chart|formula|image/i.test(b.label));
  const base = textLike.length >= 4 ? textLike : boxes;
  const columnsCount = Math.min(2, inferColumnsFromBoxes(base));
  if (columnsCount <= 1) return null;

  const hints: LayoutHints = { columnsCount };
  const gutters = inferGuttersFromBoxes(base, columnsCount, pageWidth);
  if (gutters.length > 0) hints.gutters = gutters;
  if (columnsCount === 2 && gutters.length === 1 && isLikelySidebar(base, gutters[0], pageWidth)) {
    hints.sidebarGutterX = gutters[0];
  }
  return hints;
}

function extractLayoutBoxes(data: unknown): LayoutBox[] {
  const nodes = extractLayoutNodes(data);
  const results: LayoutBox[] = [];
  for (const node of nodes) {
    const box = parseLayoutBox(node);
    if (!box) continue;
    if (box.x2 <= box.x1 || box.y2 <= box.y1) continue;
    results.push(box);
  }
  return results;
}

function extractLayoutNodes(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];

  const obj = data as Record<string, unknown>;
  const directKeys = ['result', 'results', 'regions', 'layout', 'blocks', 'predictions'];
  for (const key of directKeys) {
    if (Array.isArray(obj[key])) return obj[key] as unknown[];
  }
  if (obj.data && typeof obj.data === 'object') {
    const nested = obj.data as Record<string, unknown>;
    for (const key of directKeys) {
      if (Array.isArray(nested[key])) return nested[key] as unknown[];
    }
  }
  return [];
}

function parseLayoutBox(node: unknown): LayoutBox | null {
  if (!node || typeof node !== 'object') return null;
  const obj = node as Record<string, unknown>;
  const label = String(obj.type ?? obj.label ?? obj.cls ?? obj.category ?? obj.class_name ?? '').toLowerCase();

  const source = Array.isArray(obj.bbox)
    ? obj.bbox
    : Array.isArray(obj.box)
      ? obj.box
      : null;
  if (!source) return null;
  const nums = source.map(Number).filter(Number.isFinite);

  let x1 = 0;
  let y1 = 0;
  let x2 = 0;
  let y2 = 0;
  if (nums.length >= 8) {
    const xs = [nums[0], nums[2], nums[4], nums[6]];
    const ys = [nums[1], nums[3], nums[5], nums[7]];
    x1 = Math.min(...xs);
    y1 = Math.min(...ys);
    x2 = Math.max(...xs);
    y2 = Math.max(...ys);
  } else if (nums.length >= 4) {
    const [a, b, c, d] = nums;
    // Support both [x1,y1,x2,y2] and [x1,y1,w,h].
    if (c > a && d > b) {
      x1 = a; y1 = b; x2 = c; y2 = d;
    } else {
      x1 = a; y1 = b; x2 = a + Math.max(0, c); y2 = b + Math.max(0, d);
    }
  } else {
    return null;
  }

  return { x1, y1, x2, y2, label };
}

function inferColumnsFromBoxes(boxes: LayoutBox[]): number {
  const centers = boxes.map(b => (b.x1 + b.x2) / 2).filter(Number.isFinite);
  if (centers.length < 6) return 1;

  const k1 = runKMeans1d(centers, 1);
  const k2 = runKMeans1d(centers, 2);
  const k3 = runKMeans1d(centers, 3);
  const variance = Math.max(1, k1.sse / centers.length);
  const score1 = k1.sse + variance * 0.08;
  const score2 = k2.sse + variance * 0.16;
  const score3 = k3.sse + variance * 0.24;

  const best = Math.min(score1, score2, score3);
  let k = best === score1 ? 1 : (best === score2 ? 2 : 3);
  const improvement = (score1 - best) / Math.max(score1, 1);
  if (k > 1 && improvement < 0.18) k = 1;
  return Math.min(2, k);
}

function inferGuttersFromBoxes(boxes: LayoutBox[], columnsCount: number, pageWidth: number): number[] {
  if (columnsCount <= 1) return [];
  const centers = boxes.map(b => (b.x1 + b.x2) / 2).filter(Number.isFinite);
  if (centers.length < 6) return [];
  const km = runKMeans1d(centers, columnsCount);
  const sortedCenters = [...km.centroids].sort((a, b) => a - b);
  const gutters: number[] = [];
  for (let i = 0; i < sortedCenters.length - 1; i++) {
    const g = (sortedCenters[i] + sortedCenters[i + 1]) / 2;
    if (g > pageWidth * 0.12 && g < pageWidth * 0.88) gutters.push(g);
  }
  return gutters;
}

function isLikelySidebar(boxes: LayoutBox[], gutterX: number, pageWidth: number): boolean {
  const left = boxes.filter(b => (b.x1 + b.x2) / 2 < gutterX);
  const right = boxes.filter(b => (b.x1 + b.x2) / 2 >= gutterX);
  if (right.length < 2 || left.length < 2) return false;
  const rightAvgWidth = right.reduce((s, b) => s + (b.x2 - b.x1), 0) / right.length;
  return rightAvgWidth < pageWidth * 0.42 && right.length <= left.length * 0.8;
}

function runKMeans1d(values: number[], k: number): { centroids: number[]; sse: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const centroids: number[] = [];
  for (let i = 0; i < k; i++) {
    const idx = Math.min(sorted.length - 1, Math.floor((i + 0.5) * sorted.length / k));
    centroids.push(sorted[idx]);
  }

  const assignments = new Array(values.length).fill(0);
  for (let iter = 0; iter < 10; iter++) {
    // assign
    for (let i = 0; i < values.length; i++) {
      let bestIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let c = 0; c < centroids.length; c++) {
        const dist = Math.abs(values[i] - centroids[c]);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = c;
        }
      }
      assignments[i] = bestIdx;
    }
    // update
    for (let c = 0; c < centroids.length; c++) {
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < values.length; i++) {
        if (assignments[i] === c) {
          sum += values[i];
          cnt++;
        }
      }
      if (cnt > 0) centroids[c] = sum / cnt;
    }
  }

  let sse = 0;
  for (let i = 0; i < values.length; i++) {
    const c = centroids[assignments[i]];
    const d = values[i] - c;
    sse += d * d;
  }
  return { centroids, sse };
}

function normalizeLayoutConfig(input: unknown): LayoutConfig {
  if (!input || typeof input !== 'object') return { ...defaultLayoutConfig };
  const raw = input as Record<string, unknown>;
  const timeoutRaw = Number(raw.timeoutMs);
  const hoverHighlightStyle = raw.hoverHighlightStyle === 'bar' ? 'bar' : 'overlay';
  const theme = oneOf(raw.theme, THEMES, 'auto');
  const renderScale = raw.renderScale === 'balanced' || raw.renderScale === 'high' ? raw.renderScale : 'auto';
  return {
    useModel: Boolean(raw.useModel),
    modelEndpoint: typeof raw.modelEndpoint === 'string' ? raw.modelEndpoint.trim() : '',
    timeoutMs: Number.isFinite(timeoutRaw) ? Math.max(500, Math.min(20000, Math.round(timeoutRaw))) : 3500,
    hoverHighlightStyle,
    theme,
    renderScale
  };
}

// Map renderScale preset to a supersample multiplier applied on top of devicePixelRatio.
function renderScaleToMultiplier(renderScale: LayoutConfig['renderScale']): number {
  if (renderScale === 'balanced') return 1.5;
  if (renderScale === 'high') return 2.0;
  return 1.0;
}

// Removed unused hover text events to avoid single sentence translation

async function extractMetaFromFirstPage(pdfMetaKeywordsPromise?: Promise<string[]>) {
  if (!pdfDoc) return;
  try {
    let richContent = pageRichContentCache.get(1);
    if (!richContent) {
      const page = await pdfDoc.getPage(1);
      richContent = await getPageText(page);
      pageRichContentCache.set(1, richContent);
    }
    const text = richContent.items.map(it => it.str).join(' ');
    const lineText = richContent.items.map(it => it.hasEOL ? `${it.str}\n` : it.str).join(' ');

    // Normalize spacing that often occurs in PDF text layer extraction (e.g. "10. 1038 / s..." or "10 . 1038")
    const cleanedText = text.replace(/10\s*\.\s*/gi, '10.').replace(/\s*\/\s*/g, '/').replace(/\s*-\s*/g, '-');
    const doi = DoiExtractor.extractDoi(cleanedText) || DoiExtractor.extractDoi(text);
    const arxivId = DoiExtractor.extractArxivId(text) || DoiExtractor.extractArxivId(cleanedText);
    const issnMatch = text.match(/\b(\d{4}-\d{3}[\dX])\b/);
    const journalPatterns = [
      /(?:Nature|Science|Cell|PNAS|PLOS|IEEE|ACM|Journal of|Proceedings of)\s+[\w\s]{2,40}/i
    ];
    let journal: string | undefined;
    for (const p of journalPatterns) {
      const m = text.match(p);
      if (m) { journal = m[0].trim(); break; }
    }

    // 0-token author keyword extraction: page 1 -> page 2 fallback (theses/title pages) -> PDF metadata
    let textKeywords = extractKeywordsFromText(lineText);
    if (textKeywords.length === 0) {
      textKeywords = extractKeywordsFromText(text);
    }
    if (textKeywords.length === 0 && pdfDoc.numPages >= 2) {
      try {
        let p2Content = pageRichContentCache.get(2);
        if (!p2Content) {
          const page2 = await pdfDoc.getPage(2);
          p2Content = await getPageText(page2);
          pageRichContentCache.set(2, p2Content);
        }
        const p2LineText = p2Content.items.map(it => it.hasEOL ? `${it.str}\n` : it.str).join(' ');
        textKeywords = extractKeywordsFromText(p2LineText);
        if (textKeywords.length === 0) {
          textKeywords = extractKeywordsFromText(p2Content.items.map(it => it.str).join(' '));
        }
      } catch { /* ignore page 2 extraction errors */ }
    }
    const metaKeywords = pdfMetaKeywordsPromise ? await pdfMetaKeywordsPromise.catch(() => []) : [];
    const keywords = mergePaperKeywords(textKeywords, metaKeywords);

    if (doi || arxivId || issnMatch || journal || keywords.length > 0) {
      vscode.postMessage({
        type: 'doi-found',
        doi,
        arxivId,
        issn: issnMatch ? issnMatch[1] : undefined,
        journal,
        ...(keywords.length > 0 ? { keywords } : {})
      });
    }

    lastDetectedFirstPageMeta = { doi, firstPageText: text };
    if (layoutProfileSelection === 'auto') {
      const detected = detectLayoutProfile({ doi, firstPageText: text });
      const changed = detected.profile !== resolvedLayoutProfile || detected.reason !== layoutProfileDetectedBy;
      resolvedLayoutProfile = detected.profile;
      layoutProfileDetectedBy = detected.reason;
      emitLayoutProfileState();
      if (changed && currentPage > 0) {
        void renderCurrentPage();
      }
    }
  } catch { /* ignore */ }
}

function hideLoading() {
  loadingOverlay.classList.add('hidden');
  setTimeout(() => { loadingOverlay.style.display = 'none'; }, 400);
}

let activeHoverParagraphId: string | null = null;

function ensureParagraphHoverOverlay() {
  paragraphHoverOverlay = document.createElement('div');
  paragraphHoverOverlay.className = 'paragraph-hover-overlay';
  paragraphHoverOverlay.dataset.style = layoutConfig.hoverHighlightStyle;
  textLayer.appendChild(paragraphHoverOverlay);
}

function hideParagraphHoverOverlay() {
  if (!paragraphHoverOverlay) return;
  paragraphHoverOverlay.style.display = 'none';
}

// Highlight PDF paragraph
function highlightPdfParagraph(paragraphId: string) {
  clearPdfHighlight();
  const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(paragraphId)
    : paragraphId.replace(/["\\]/g, '\\$&');
  const spans = textLayer.querySelectorAll(`span[data-paragraph-id="${escapedId}"]`);
  spans.forEach(span => {
    (span as HTMLElement).classList.add('sentence-active');
  });
  const para = currentParagraphs.find(p => p.id === paragraphId);
  if (para && paragraphHoverOverlay) {
    const isBar = layoutConfig.hoverHighlightStyle === 'bar';
    const overlayLeft = isBar ? Math.max(0, para.x - 2) : para.x;
    const overlayWidth = isBar ? 3 : Math.max(2, para.width);
    const overlayHeight = Math.max(2, para.height);
    paragraphHoverOverlay.style.left = `${overlayLeft}px`;
    paragraphHoverOverlay.style.top = `${para.y}px`;
    paragraphHoverOverlay.style.width = `${overlayWidth}px`;
    paragraphHoverOverlay.style.height = `${overlayHeight}px`;
    paragraphHoverOverlay.dataset.style = layoutConfig.hoverHighlightStyle;
    paragraphHoverOverlay.style.display = 'block';
  }
  activeHoverParagraphId = paragraphId;
  if (leftViewMode === 'reflow' && reflowView) {
    reflowView.setActiveParagraph(paragraphId, false);
  }
}

function clearPdfHighlight() {
  const spans = textLayer.querySelectorAll('.sentence-active');
  spans.forEach(span => {
    (span as HTMLElement).classList.remove('sentence-active');
  });
  hideParagraphHoverOverlay();
  activeHoverParagraphId = null;
  if (leftViewMode === 'reflow' && reflowView) {
    reflowView.setActiveParagraph(null, false);
  }
}


// ── Inline citation preview popover (3 tiers, same behavior as side panel) ──

interface PdfCitationPopoverState {
  key: string;
  pinned: boolean;
  rect?: { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

let pdfCitationPopoverEl: HTMLDivElement | null = null;
let pdfCitationPopoverState: PdfCitationPopoverState | null = null;
let pdfCitationHoverTimer: number | null = null;
let pdfCitationCloseTimer: number | null = null;
let pdfCitationExpandedText = false;
let pdfCitationAbstractOpen = false;
let pdfCitationLlmPending = false;
let pdfCitationLlmNotice: string | null = null;
let pdfCitationCopied = false;
let pdfCitationCopiedTimer: number | null = null;

function clearPdfCitationHoverTimer(): void {
  if (pdfCitationHoverTimer !== null) {
    window.clearTimeout(pdfCitationHoverTimer);
    pdfCitationHoverTimer = null;
  }
}

function clearPdfCitationCloseTimer(): void {
  if (pdfCitationCloseTimer !== null) {
    window.clearTimeout(pdfCitationCloseTimer);
    pdfCitationCloseTimer = null;
  }
}

function schedulePdfCitationClose(delay = 150): void {
  clearPdfCitationCloseTimer();
  pdfCitationCloseTimer = window.setTimeout(() => {
    pdfCitationCloseTimer = null;
    if (pdfCitationPopoverState && !pdfCitationPopoverState.pinned) {
      hidePdfCitationPopover();
    }
  }, delay);
}

function ensurePdfCitationPopover(): HTMLDivElement {
  if (pdfCitationPopoverEl) return pdfCitationPopoverEl;
  const el = document.createElement('div');
  el.id = 'citation-popover';
  el.className = 'citation-popover hidden';
  el.addEventListener('mouseenter', () => clearPdfCitationCloseTimer());
  el.addEventListener('mouseleave', () => {
    if (!pdfCitationPopoverState?.pinned) schedulePdfCitationClose(150);
  });
  el.addEventListener('click', (e) => e.stopPropagation());
  document.body.appendChild(el);
  watchCitationPopover(el, () => {
    if (pdfCitationPopoverState) positionCitationPopover(el, pdfCitationPopoverState.rect);
  });
  pdfCitationPopoverEl = el;
  return el;
}

function hidePdfCitationPopover(): void {
  clearPdfCitationCloseTimer();
  pdfCitationPopoverState = null;
  pdfCitationExpandedText = false;
  pdfCitationAbstractOpen = false;
  pdfCitationLlmPending = false;
  pdfCitationLlmNotice = null;
  if (pdfCitationPopoverEl) pdfCitationPopoverEl.classList.add('hidden');
}

function resolvePdfCitationEntry(key: string): {
  tier: 1 | 2 | 3;
  local?: LocalBibliographyEntry;
  work?: CitationWork;
} {
  const refs = citationState?.references ?? [];
  const matched = refs.find((entry) => entry.local?.key === key);
  if (matched?.local) {
    return matched.work
      ? { tier: 1, local: matched.local, work: matched.work }
      : { tier: 2, local: matched.local };
  }
  const locals = citationState?.localBibliography?.length
    ? citationState.localBibliography
    : localBibliographyEntries;
  const local = locals.find((entry) => entry.key === key);
  if (local) {
    const work = refs.find((entry) => entry.local?.key === key && entry.work)?.work;
    return work ? { tier: 1, local, work } : { tier: 2, local };
  }
  return { tier: 3 };
}

function makePdfPopoverButton(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `citation-btn ${className}`;
  button.textContent = label;
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return button;
}

function renderPdfCitationPopover(): void {
  const state = pdfCitationPopoverState;
  if (!state) return;
  const el = ensurePdfCitationPopover();
  while (el.firstChild) el.removeChild(el.firstChild);
  el.classList.remove('hidden');

  const body = document.createElement('div');
  body.className = 'citation-popover-body';
  el.appendChild(body);
  const resolved = resolvePdfCitationEntry(state.key);
  const local = resolved.local;
  const work = resolved.work;

  if (resolved.tier === 1 && work) {
    const header = document.createElement('div');
    header.className = 'citation-popover-header';
    const keySpan = document.createElement('span');
    keySpan.className = 'citation-key';
    keySpan.textContent = `[${state.key}]`;
    header.appendChild(keySpan);
    if (work.year !== undefined) {
      const year = document.createElement('span');
      year.className = 'citation-meta';
      year.textContent = String(work.year);
      header.appendChild(year);
    }
    if (work.citedByCount !== undefined) {
      const cited = document.createElement('span');
      cited.className = 'citation-meta';
      cited.textContent = translate('popover.citedBy', { count: work.citedByCount });
      header.appendChild(cited);
    }
    if (work.isRetracted === true) {
      const retracted = document.createElement('span');
      retracted.className = 'citation-retracted';
      retracted.textContent = translate('popover.retracted');
      header.appendChild(retracted);
    }
    body.appendChild(header);

    if (work.title) {
      const title = document.createElement('div');
      title.className = 'citation-title';
      title.textContent = work.title;
      body.appendChild(title);
    }
    if (work.authors && work.authors.length > 0) {
      const authors = document.createElement('div');
      authors.className = 'citation-authors';
      const first = work.authors.slice(0, 3).join(', ');
      authors.textContent = work.authors.length > 3 ? `${first}, ${translate('popover.authorsMore')}` : first;
      body.appendChild(authors);
    }
    if (work.venue) {
      const venue = document.createElement('div');
      venue.className = 'citation-venue';
      venue.textContent = work.venue;
      body.appendChild(venue);
    }
    if (work.abstract) {
      const toggle = makePdfPopoverButton(
        pdfCitationAbstractOpen ? translate('popover.abstractHide') : translate('popover.abstractShow'),
        'citation-link-btn',
        () => {
          pdfCitationAbstractOpen = !pdfCitationAbstractOpen;
          renderPdfCitationPopover();
        }
      );
      body.appendChild(toggle);
      if (pdfCitationAbstractOpen) {
        const abstract = document.createElement('p');
        abstract.className = 'citation-abstract';
        abstract.textContent = work.abstract;
        body.appendChild(abstract);
      }
    }

    const footer = document.createElement('div');
    footer.className = 'citation-popover-footer';
    if (local) {
      footer.appendChild(makePdfPopoverButton(
        translate('popover.jumpToPage', { page: local.pageNumber }),
        'primary',
        () => {
          hidePdfCitationPopover();
          jumpToPage(local.pageNumber, { key: state.key, text: local.text.slice(0, 80) });
        }
      ));
    }
    footer.appendChild(makePdfPopoverButton(
      pdfCitationCopied ? translate('popover.copied') : translate('popover.copyBibtex'),
      '',
      () => {
        const bibtex = generateBibTeX(work);
        if (!bibtex) return;
        vscode.postMessage({ type: 'copy-text', text: bibtex });
        pdfCitationCopied = true;
        if (pdfCitationCopiedTimer !== null) window.clearTimeout(pdfCitationCopiedTimer);
        pdfCitationCopiedTimer = window.setTimeout(() => {
          pdfCitationCopied = false;
          if (pdfCitationPopoverState) renderPdfCitationPopover();
        }, 1600);
        renderPdfCitationPopover();
      }
    ));
    const safePdf = sanitizeHttpsPdfUrl(work.pdfUrl);
    if (safePdf) {
      footer.appendChild(makePdfPopoverButton(
        translate('popover.openPdf'),
        '',
        () => {
          vscode.postMessage({ type: 'open-external-url', url: safePdf });
        }
      ));
    }
    const safeDoi = safeDoiUrl(work.doi);
    if (safeDoi) {
      footer.appendChild(makePdfPopoverButton(
        translate('popover.openDoi'),
        '',
        () => {
          vscode.postMessage({ type: 'open-external-url', url: safeDoi });
        }
      ));
    }
    el.appendChild(footer);
  } else if (resolved.tier === 2 && local) {
    const header = document.createElement('div');
    header.className = 'citation-popover-header';
    const keySpan = document.createElement('span');
    keySpan.className = 'citation-key';
    keySpan.textContent = `[${state.key}]`;
    header.appendChild(keySpan);
    const meta = document.createElement('span');
    meta.className = 'citation-meta';
    meta.textContent = translate('popover.localRef', { page: local.pageNumber });
    header.appendChild(meta);
    body.appendChild(header);

    const text = document.createElement('p');
    text.className = `citation-local-text${pdfCitationExpandedText ? ' expanded' : ''}`;
    text.textContent = local.text;
    body.appendChild(text);
    if (local.text.length > 220) {
      body.appendChild(makePdfPopoverButton(
        pdfCitationExpandedText ? translate('popover.collapseText') : translate('popover.expandText'),
        'citation-link-btn',
        () => {
          pdfCitationExpandedText = !pdfCitationExpandedText;
          renderPdfCitationPopover();
        }
      ));
    }

    const footer = document.createElement('div');
    footer.className = 'citation-popover-footer';
    footer.appendChild(makePdfPopoverButton(
      translate('popover.jumpToPage', { page: local.pageNumber }),
      'primary',
      () => {
        hidePdfCitationPopover();
        jumpToPage(local.pageNumber, { key: state.key, text: local.text.slice(0, 80) });
      }
    ));
    const llmBtn = makePdfPopoverButton(
      pdfCitationLlmPending ? translate('popover.llmParsing') : translate('popover.llmParse'),
      '',
      () => {
        if (pdfCitationLlmPending) return;
        pdfCitationLlmPending = true;
        pdfCitationLlmNotice = null;
        vscode.postMessage({
          type: 'resolve-local-citation',
          key: state.key,
          index: local.index
        });
        renderPdfCitationPopover();
      }
    );
    llmBtn.disabled = pdfCitationLlmPending;
    footer.appendChild(llmBtn);
    el.appendChild(footer);
    if (pdfCitationLlmNotice) {
      const notice = document.createElement('div');
      notice.className = 'citation-error';
      notice.textContent = pdfCitationLlmNotice;
      body.appendChild(notice);
    }
  } else {
    const unknown = document.createElement('div');
    unknown.className = 'citation-unknown';
    unknown.textContent = translate('popover.unknown', { key: state.key });
    body.appendChild(unknown);
    const footer = document.createElement('div');
    footer.className = 'citation-popover-footer';
    footer.appendChild(makePdfPopoverButton(
      translate('popover.extendScan'),
      '',
      () => {
        vscode.postMessage({ type: 'extend-bibliography-scan' });
        hidePdfCitationPopover();
      }
    ));
    el.appendChild(footer);
  }

  positionCitationPopover(el, state.rect);
}

function showPdfCitationPopover(
  key: string,
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  pinned: boolean
): void {
  if (pdfCitationPopoverState?.pinned && !pinned) return;
  if (pdfCitationPopoverState?.key !== key) {
    pdfCitationExpandedText = false;
    pdfCitationAbstractOpen = false;
    pdfCitationLlmPending = false;
    pdfCitationLlmNotice = null;
    pdfCitationCopied = false;
  }
  pdfCitationPopoverState = { key, pinned, rect };
  clearPdfCitationCloseTimer();
  renderPdfCitationPopover();
}

function annotateCitationSpans(spans: HTMLSpanElement[], paragraphText: string): void {
  if (!spans.length) return;
  const parts = spans.map(span => span.textContent ?? '');
  const slices = findCitationSlices(parts, paragraphText, letterKeys);
  spans.forEach((span, index) => {
    // Only replace our own hotspots when a late bibliography scan resolves new keys.
    if (!slices[index].length && !span.childElementCount) return;
    if (span.childElementCount && !Array.from(span.children).every(child => child.classList.contains('pdf-citation-hit'))) return;
    const text = parts[index];
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const { start, end, key, caption } of slices[index]) {
      if (cursor < start) fragment.appendChild(document.createTextNode(text.slice(cursor, start)));
      const hit = document.createElement('span');
      hit.className = 'pdf-citation-hit';
      if (caption) hit.dataset.jumpCaption = key;
      else hit.dataset.citationKey = key;
      hit.appendChild(document.createTextNode(text.slice(start, end)));
      fragment.appendChild(hit);
      cursor = end;
    }
    if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)));
    span.replaceChildren(fragment);
  });
}

function schedulePdfCitationHover(key: string, rect: DOMRect): void {
  clearPdfCitationHoverTimer();
  clearPdfCitationCloseTimer();
  pdfCitationHoverTimer = window.setTimeout(() => {
    pdfCitationHoverTimer = null;
    showPdfCitationPopover(key, rect, false);
  }, 200);
}

function leavePdfCitation(): void {
  clearPdfCitationHoverTimer();
  schedulePdfCitationClose(150);
}

function pinPdfCitation(key: string, rect: DOMRect): void {
  clearPdfCitationHoverTimer();
  showPdfCitationPopover(key, rect, true);
}

// Citation hover/click listeners on textLayer (preview/pin only, never direct page jump)
textLayer.addEventListener('mouseover', (e) => {
  const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('span[data-citation-key]');
  if (target?.dataset.citationKey) schedulePdfCitationHover(target.dataset.citationKey, target.getBoundingClientRect());
});

textLayer.addEventListener('mouseout', (e) => {
  if ((e.target as HTMLElement | null)?.closest?.('span[data-citation-key]')) leavePdfCitation();
});

textLayer.addEventListener('click', (e) => {
  const target = (e.target as HTMLElement | null)?.closest?.('span[data-citation-key]') as HTMLElement | null;
  if (!target) return;
  const key = target.dataset.citationKey;
  if (!key) return;
  const selection = window.getSelection();
  if (selection && selection.toString().trim().length > 0) return;
  pinPdfCitation(key, target.getBoundingClientRect());
});

document.addEventListener('click', (e) => {
  if (!pdfCitationPopoverState?.pinned) return;
  const target = e.target as HTMLElement | null;
  if (!target) return;
  if (pdfCitationPopoverEl && pdfCitationPopoverEl.contains(target)) return;
  if (target.closest?.('span[data-citation-key]')) return;
  hidePdfCitationPopover();
});


// Hover event listeners on textLayer (paragraph-level sync)
textLayer.addEventListener('mouseover', (e) => {
  const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('span[data-paragraph-id]');
  const paragraphId = target?.dataset.paragraphId;
  if (!paragraphId || paragraphId === activeHoverParagraphId) return;

  console.log('[PDF Viewer] mouseover paragraph id:', paragraphId);
  highlightPdfParagraph(paragraphId);
  vscode.postMessage({ type: 'pdf-hover', id: paragraphId });
});

textLayer.addEventListener('mouseleave', () => {
  if (!activeHoverParagraphId) return;
  console.log('[PDF Viewer] mouseleave text layer, clear paragraph hover:', activeHoverParagraphId);
  clearPdfHighlight();
  vscode.postMessage({ type: 'pdf-hover' });
});

// Click a paragraph (or blank area within its box) on the PDF to center-scroll the side panel to it
textLayer.addEventListener('click', (e) => {
  const sel = window.getSelection()?.toString().trim();
  if (sel) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.('span[data-citation-key]')) return;

  const caption = target?.closest<HTMLElement>('[data-jump-caption]')?.dataset.jumpCaption;
  if (caption) {
    void findAndJumpToCaption(caption);
    return;
  }

  let paragraphId = target?.closest?.<HTMLElement>('span[data-paragraph-id]')?.dataset.paragraphId;
  if (!paragraphId) {
    const layerRect = textLayer.getBoundingClientRect();
    const px = e.clientX - layerRect.left;
    const py = e.clientY - layerRect.top;
    const hit = currentParagraphs.find(
      p => !p.skipped && px >= p.x - 6 && px <= p.x + p.width + 6 && py >= p.y - 4 && py <= p.y + p.height + 4
    );
    paragraphId = hit?.id;
  }
  if (!paragraphId) return;

  highlightPdfParagraph(paragraphId);
  const anchorEl = target?.closest<HTMLElement>('[data-paragraph-id]');
  const anchorY = anchorEl ? Math.round(anchorEl.getBoundingClientRect().top) : undefined;
  vscode.postMessage({
    type: 'pdf-hover',
    id: paragraphId,
    scroll: true,
    ...(anchorY !== undefined ? { anchorY } : {})
  });
});

// Toolbar Event Listeners
document.getElementById('btn-outline')?.addEventListener('click', () => {
  document.getElementById('outline-sidebar')?.classList.toggle('hidden');
});
document.getElementById('btn-prev')?.addEventListener('click', () => goToPage(currentPage - 1));
document.getElementById('btn-next')?.addEventListener('click', () => goToPage(currentPage + 1));
document.getElementById('btn-zoom-in')?.addEventListener('click', () => setZoom(scale + 0.15));
document.getElementById('btn-zoom-out')?.addEventListener('click', () => setZoom(scale - 0.15));
document.getElementById('btn-fit')?.addEventListener('click', fitWidth);
document.getElementById('btn-capture')?.addEventListener('click', () => {
  saveEntirePageAsImage().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    vscode.postMessage({ type: 'figure-screenshot-error', pageNumber: currentPage, reason: msg });
  });
});
document.getElementById('btn-home')?.addEventListener('click', () => {
  vscode.postMessage({ type: 'open-home' });
});
document.getElementById('btn-fullscreen')?.addEventListener('click', () => {
  pdfFullscreenState = !pdfFullscreenState;
  const btn = document.getElementById('btn-fullscreen');
  const svg = document.getElementById('fullscreen-svg');
  if (svg) {
    if (pdfFullscreenState) {
      svg.innerHTML = '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>';
    } else {
      svg.innerHTML = '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>';
    }
  }
  if (btn) {
    btn.dataset.tooltip = translate(pdfFullscreenState ? 'pdf.toolbar.openPanelShort' : 'pdf.toolbar.fullscreenShort');
    btn.setAttribute('aria-label', translate(pdfFullscreenState ? 'pdf.toolbar.openPanel' : 'pdf.toolbar.fullscreen'));
  }
  vscode.postMessage({ type: 'toggle-pdf-fullscreen', fullscreen: pdfFullscreenState });
});
pageInputEl.addEventListener('change', () => {
  jumpToPage(pageInputEl.valueAsNumber);
  pageInputEl.value = String(currentPage);
});

// Keydown Navigation Event Listener
document.addEventListener('keydown', e => {
  const activeEl = document.activeElement;
  if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || (activeEl as HTMLElement).isContentEditable)) {
    return;
  }

  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    navigateHistory(e.key === 'ArrowLeft' ? 'back' : 'forward');
    return;
  }

  if (e.key === 'Escape') {
    clearPdfCitationHoverTimer();
    hidePdfCitationPopover();
    return;
  }

  const scroller = getActiveScrollContainer();
  const isAtBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 5;
  const isAtTop = scroller.scrollTop <= 5;

  if (e.key === 'PageDown') {
    goToPage(currentPage + 1, 'top');
    e.preventDefault();
  } else if (e.key === 'PageUp') {
    goToPage(currentPage - 1, 'bottom');
    e.preventDefault();
  } else if (e.key === 'ArrowDown') {
    if (isAtBottom) {
      goToPage(currentPage + 1, 'top');
      e.preventDefault();
    }
  } else if (e.key === 'ArrowUp') {
    if (isAtTop) {
      goToPage(currentPage - 1, 'bottom');
      e.preventDefault();
    }
  } else if (e.key === ' ' || e.code === 'Space') {
    if (e.shiftKey) {
      if (isAtTop) {
        goToPage(currentPage - 1, 'bottom');
        e.preventDefault();
      }
    } else {
      if (isAtBottom) {
        goToPage(currentPage + 1, 'top');
        e.preventDefault();
      }
    }
  } else if (e.key === 'ArrowRight') {
    const isAtRight = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 5;
    if (isAtRight) {
      goToPage(currentPage + 1, 'top');
      e.preventDefault();
    }
  } else if (e.key === 'ArrowLeft') {
    const isAtLeft = scroller.scrollLeft <= 5;
    if (isAtLeft) {
      goToPage(currentPage - 1, 'bottom');
      e.preventDefault();
    }
  } else if (e.key === '+' || e.key === '=') {
    setZoom(scale + 0.15);
  } else if (e.key === '-') {
    setZoom(scale - 0.15);
  }
});

// Mouse Wheel Navigation at Boundaries (with Cooldown)
let lastWheelPageTurnTime = 0;
let accumulatedWheelDelta = 0;

function attachWheelPageTurn(target: HTMLElement | null): void {
  if (!target) return;
  target.addEventListener('wheel', (e) => {
    const isAtBottom = target.scrollTop + target.clientHeight >= target.scrollHeight - 5;
    const isAtTop = target.scrollTop <= 5;

    const now = Date.now();
    const cooldown = 1000; // 1000ms 防误触冷却
    const threshold = 260; // 提高阈值避免触控板惯性连跳

    if (e.deltaY > 0) { // Scroll down
      if (isAtBottom) {
        if (now - lastWheelPageTurnTime < cooldown) {
          e.preventDefault();
          return;
        }
        accumulatedWheelDelta += e.deltaY;
        if (accumulatedWheelDelta >= threshold) {
          accumulatedWheelDelta = 0;
          lastWheelPageTurnTime = now;
          goToPage(currentPage + 1, 'top');
          e.preventDefault();
        }
      } else {
        accumulatedWheelDelta = 0;
      }
    } else if (e.deltaY < 0) { // Scroll up
      if (isAtTop) {
        if (now - lastWheelPageTurnTime < cooldown) {
          e.preventDefault();
          return;
        }
        accumulatedWheelDelta += e.deltaY;
        if (accumulatedWheelDelta <= -threshold) {
          accumulatedWheelDelta = 0;
          lastWheelPageTurnTime = now;
          goToPage(currentPage - 1, 'bottom');
          e.preventDefault();
        }
      } else {
        accumulatedWheelDelta = 0;
      }
    }
  }, { passive: false });
}

attachWheelPageTurn(container);
attachWheelPageTurn(reflowContainer);

interface CitationJumpTarget {
  key?: string;
  text?: string;
}

let citationHighlightTimer: number | null = null;
let citationHighlightEls: HTMLElement[] = [];

function normalizeCitationMatchText(text: string): string {
  return text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function clearCitationJumpHighlight(): void {
  if (citationHighlightTimer !== null) {
    window.clearTimeout(citationHighlightTimer);
    citationHighlightTimer = null;
  }
  for (const el of citationHighlightEls) el.classList.remove('citation-jump-highlight', 'reflow-jump-flash');
  citationHighlightEls = [];
}

function applyCitationJumpHighlight(paragraphId?: string, fallbackSpans?: HTMLElement[]): void {
  clearCitationJumpHighlight();
  if (leftViewMode === 'reflow' && reflowView) {
    reflowView.ensureRendered();
    const target = paragraphId && reflowView.findParagraph(paragraphId);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('reflow-jump-flash');
    citationHighlightEls = [target];
    citationHighlightTimer = window.setTimeout(clearCitationJumpHighlight, 1800);
    return;
  }
  let targets: HTMLElement[] = [];
  if (paragraphId) {
    targets = Array.from(textLayer.querySelectorAll<HTMLElement>('span[data-paragraph-id]'))
      .filter(el => el.dataset.paragraphId === paragraphId);
  }
  if (targets.length === 0 && fallbackSpans?.length) targets = fallbackSpans;
  if (targets.length === 0) return;

  for (const el of targets) el.classList.add('citation-jump-highlight');
  citationHighlightEls = targets;
  targets[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
  citationHighlightTimer = window.setTimeout(() => clearCitationJumpHighlight(), 1800);
}

function locateCitationOnCurrentPage(target: CitationJumpTarget): void {
  const key = target.key?.trim();
  const textPrefix = normalizeCitationMatchText(target.text || '').slice(0, 80);
  const visible = currentParagraphs.filter(p => !p.skipped && p.text.trim());
  const referenceParas = visible.filter(p => p.blockType === 'reference');
  const candidates = referenceParas.length > 0 ? referenceParas : visible;

  let matched = false;
  if (key) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const keyPattern = new RegExp(`^(?:\\[${escaped}\\]|\\(${escaped}\\)|${escaped}\\.(?:\\s|$)|${escaped}\\s+)`, 'i');
    const byKey = candidates.find(p => {
      const norm = normalizeCitationMatchText(p.text);
      return keyPattern.test(norm) || norm.includes(`[${key.toLowerCase()}]`);
    });
    if (byKey) {
      applyCitationJumpHighlight(byKey.id);
      matched = true;
    }
  }
  if (!matched && textPrefix.length >= 8) {
    const byText = candidates.find(p => {
      const norm = normalizeCitationMatchText(p.text);
      return norm.startsWith(textPrefix) || norm.includes(textPrefix);
    });
    if (byText) {
      applyCitationJumpHighlight(byText.id);
      matched = true;
    }
  }
  if (!matched && textPrefix.length >= 8) {
    const shorter = textPrefix.slice(0, 40);
    const byShorter = candidates.find(p => normalizeCitationMatchText(p.text).includes(shorter));
    if (byShorter) {
      applyCitationJumpHighlight(byShorter.id);
      matched = true;
    }
  }
  if (!matched) {
    // Fallback: match the raw rendered spans (e.g. if paragraph grouping differs).
    const spans = Array.from(textLayer.querySelectorAll<HTMLElement>('span[data-paragraph-id]'));
    const lowerKey = key?.toLowerCase();
    const span = spans.find(el => {
      const norm = normalizeCitationMatchText(el.textContent || '');
      if (!norm) return false;
      if (lowerKey && (norm === lowerKey || norm === `${lowerKey}.` || norm === `[${lowerKey}]`)) return true;
      return textPrefix.length >= 8 && norm.startsWith(textPrefix);
    });
    if (span) {
      const pid = span.dataset.paragraphId;
      applyCitationJumpHighlight(pid, [span]);
    }
  }
}

const edgePrevBtn = document.getElementById('edge-prev-page') as HTMLButtonElement | null;
const edgeNextBtn = document.getElementById('edge-next-page') as HTMLButtonElement | null;
edgePrevBtn?.addEventListener('click', () => goToPage(currentPage - 1, 'top'));
edgeNextBtn?.addEventListener('click', () => goToPage(currentPage + 1, 'top'));

function updateEdgePageButtons(): void {
  if (edgePrevBtn) edgePrevBtn.disabled = currentPage <= 1;
  if (edgeNextBtn) edgeNextBtn.disabled = totalPages <= 0 || currentPage >= totalPages;
}

function triggerPageTurnAnimation(direction: 'next' | 'prev'): void {
  const targetEl =
    leftViewMode === 'reflow' && reflowContainer
      ? (reflowContainer.querySelector('.reflow-sheet') as HTMLElement | null) ?? reflowContainer
      : wrapper;
  targetEl.classList.remove('page-turn-next', 'page-turn-prev');
  // 强制重排以重新触发同一动画
  void targetEl.offsetWidth;
  targetEl.classList.add(direction === 'next' ? 'page-turn-next' : 'page-turn-prev');
  window.setTimeout(() => {
    targetEl.classList.remove('page-turn-next', 'page-turn-prev');
  }, 180);
}

async function goToPage(n: number, scrollPosition?: 'top' | 'bottom' | 'keep', citationTarget?: CitationJumpTarget) {
  if (!pdfDoc) return;
  const oldPage = currentPage;
  n = Math.max(1, Math.min(totalPages, n));
  const hasCitationTarget = !!(citationTarget && (citationTarget.key || citationTarget.text));
  if (oldPage === n && !hasCitationTarget) return;

  const id = ++navigationId;
  if (scrollPosition !== 'keep') pendingScrollRestore = null;
  if (oldPage !== n) {
    currentPage = n;
    pageInputEl.value = String(n);
    updateEdgePageButtons();
    await renderCurrentPage();
    if (id !== navigationId) return;
    triggerPageTurnAnimation(n > oldPage ? 'next' : 'prev');
    if (n === 1) await extractMetaFromFirstPage();

    if (id !== navigationId) return;
    // Handle scroll positioning on page transition
    const activeScroller = getActiveScrollContainer();
    if (scrollPosition === 'top') {
      activeScroller.scrollTop = 0;
    } else if (scrollPosition === 'bottom') {
      activeScroller.scrollTop = activeScroller.scrollHeight;
    } else if (!scrollPosition) {
      if (n > oldPage) {
        activeScroller.scrollTop = 0;
      } else if (n < oldPage) {
        activeScroller.scrollTop = activeScroller.scrollHeight;
      }
    }
  }

  if (hasCitationTarget) {
    const epochAtJump = renderEpoch;
    await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
    if (id !== navigationId || epochAtJump !== renderEpoch) return;
    locateCitationOnCurrentPage(citationTarget);
  }
}

async function setZoom(newScale: number) {
  scale = Math.max(0.5, Math.min(3.0, newScale));
  const zoomPct = Math.round(scale * 100) + '%';
  zoomLevelEl.textContent = zoomPct;
  if (leftViewMode === 'reflow' && reflowView) {
    reflowView.setFontScale(scale / 1.2);
    return;
  }
  await renderCurrentPage();
}

function fitWidth() {
  if (!pdfDoc) return;
  const containerWidth = container.clientWidth - 32;
  pdfDoc.getPage(currentPage).then(page => {
    const vp = page.getViewport({ scale: 1 });
    setZoom(containerWidth / vp.width);
  });
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function saveEntirePageAsImage(): Promise<void> {
  if (!pdfDoc) return;
  const targetPage = currentPage;
  const page = await pdfDoc.getPage(targetPage);
  const exportScale = 3.0;
  const viewport = page.getViewport({ scale: exportScale });

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = Math.floor(viewport.width);
  tempCanvas.height = Math.floor(viewport.height);

  try {
    const ctx = tempCanvas.getContext('2d');
    if (!ctx) throw new Error(translate('pdf.error.canvasContext'));

    const renderTask = page.render({ canvasContext: ctx, viewport });
    await renderTask.promise;

    const dataUrl = tempCanvas.toDataURL('image/png');

    vscode.postMessage({
      type: 'figure-screenshot-captured',
      pageNumber: targetPage,
      dataUrl,
      bbox: {
        x: 0,
        y: 0,
        width: Math.round(viewport.width),
        height: Math.round(viewport.height)
      }
    });
  } finally {
    tempCanvas.width = 0;
    tempCanvas.height = 0;
  }
}

function cropCanvasDataUrl(rect: Rect, source = canvas): string | null {
  // rect is in CSS pixels (matches paragraph/viewport coords); the canvas
  // backing store may be scaled by devicePixelRatio * renderScale multiplier.
  const cssWidth = parseFloat(source.style.width) || source.clientWidth;
  const cssHeight = parseFloat(source.style.height) || source.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  const scaleX = cssWidth > 0 ? source.width / cssWidth : dpr;
  const scaleY = cssHeight > 0 ? source.height / cssHeight : dpr;
  const sx = Math.max(0, Math.floor(rect.x * scaleX));
  const sy = Math.max(0, Math.floor(rect.y * scaleY));
  const sw = Math.max(1, Math.ceil(rect.width * scaleX));
  const sh = Math.max(1, Math.ceil(rect.height * scaleY));
  if (sx >= source.width || sy >= source.height) return null;
  const cw = Math.min(sw, source.width - sx);
  const ch = Math.min(sh, source.height - sy);
  if (cw < 20 || ch < 20) return null;
  const tmp = document.createElement('canvas');
  tmp.width = cw;
  tmp.height = ch;
  try {
    const ctx = tmp.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, sx, sy, cw, ch, 0, 0, cw, ch);
    return tmp.toDataURL('image/png');
  } finally {
    tmp.width = 0;
    tmp.height = 0;
  }
}

function rectOverlapRatio(inner: Rect, outer: Rect): number {
  const x1 = Math.max(inner.x, outer.x);
  const y1 = Math.max(inner.y, outer.y);
  const x2 = Math.min(inner.x + inner.width, outer.x + outer.width);
  const y2 = Math.min(inner.y + inner.height, outer.y + outer.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  const innerArea = Math.max(1, inner.width * inner.height);
  return ((x2 - x1) * (y2 - y1)) / innerArea;
}

function injectFigureImageSnapshots(
  paragraphs: Paragraph[],
  viewport: PdfViewport,
  imageRects: ImageRect[],
  vectorRects: ImageRect[] = [],
  figureFrames: ImageRect[] = []
): void {
  if (
    (!imageRects || imageRects.length === 0) &&
    (!vectorRects || vectorRects.length === 0) &&
    (!figureFrames || figureFrames.length === 0)
  ) {
    return;
  }

  const resolvedRects = resolveFigureRegions({
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    imageRects: imageRects || [],
    vectorRects: vectorRects || [],
    figureFrames: figureFrames || [],
    paragraphs: paragraphs.map(p => ({
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      text: p.text,
      skipped: p.skipped,
      blockType: p.blockType,
      lineMarker: p.lineMarker,
    })),
  });
  if (resolvedRects.length === 0) return;

  const captionRegex = /^(?:fig(?:ure)?\.?|extended\s+data\s+fig(?:ure)?\.?|supplementary\s+fig(?:ure)?\.?|table|图|表)\s*[sS]?\d+/i;
  const sortedRects = [...resolvedRects].sort((a, b) => a.y - b.y || a.x - b.x);
  const inserted: Array<{ insertBeforeY: number; para: Paragraph }> = [];

  for (let i = 0; i < sortedRects.length; i++) {
    const raw = sortedRects[i];
    const pad = 4;
    const x1 = Math.max(0, raw.x - pad);
    const y1 = Math.max(0, raw.y - pad);
    const x2 = Math.min(viewport.width, raw.x + raw.width + pad);
    const y2 = Math.min(viewport.height, raw.y + raw.height + pad);
    const rect: Rect = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    if (rect.width < viewport.width * 0.16 || rect.height < viewport.height * 0.06) continue;

    const dataUrl = cropCanvasDataUrl(rect);
    if (!dataUrl) continue;

    // Suppress stray axis labels / sub-figure markers / journal corner text that sit
    // inside the figure bitmap, plus chart gridlines recorded as horizontal rules,
    // while keeping Figure N titles and captions translatable.
    for (const p of paragraphs) {
      if (p.lineMarker === 'horizontal-rule') {
        if (p.y >= rect.y - 4 && p.y <= rect.y + rect.height + 4) {
          p.skipped = true;
          p.skipReason = 'figure-image-replaced';
        }
        continue;
      }
      if (p.lineMarker) continue;
      if (p.blockType === 'figure-caption') continue;
      const clean = p.text.replace(/<[^>]+>/g, '').trim();
      if (!clean || captionRegex.test(clean)) continue;
      const overlap = rectOverlapRatio({ x: p.x, y: p.y, width: p.width, height: p.height }, rect);
      if (overlap >= 0.55) {
        p.skipped = true;
        p.skipReason = 'figure-image-replaced';
        if (p.blockType === 'authors' || p.blockType === 'title') {
          p.blockType = 'figure';
        }
      }
    }

    inserted.push({
      insertBeforeY: rect.y,
      para: {
        id: `figure-image-${currentPage}-${Math.round(rect.y)}-${i}`,
        text: '',
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        fontSize: 12,
        section: 'full',
        blockType: 'figure',
        skipped: false,
        lineMarker: 'figure-image',
        imageDataUrl: dataUrl,
        imageAlt: `Figure snapshot page ${currentPage}`
      }
    });
  }

  // Insert from bottom to top so earlier indices remain valid
  for (let k = inserted.length - 1; k >= 0; k--) {
    const { insertBeforeY, para } = inserted[k];
    const idx = paragraphs.findIndex(p => !p.skipped && p.y >= insertBeforeY);
    if (idx >= 0) {
      paragraphs.splice(idx, 0, para);
    } else {
      paragraphs.push(para);
    }
  }
}

function injectTableImageFallback(
  paragraphs: Paragraph[],
  viewport: PdfViewport,
  horizontalRules: HorizontalRule[] = [],
  vectorRects: ImageRect[] = [],
  textItems: TextItem[] = []
): void {
  const existingImages: Rect[] = paragraphs
    .filter(p => p.lineMarker === 'figure-image' || p.lineMarker === 'table-image')
    .map(p => ({ x: p.x, y: p.y, width: p.width, height: p.height }));

  const matches = resolveTableRegions({
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    paragraphs,
    horizontalRules,
    vectorRects,
    existingImageRects: existingImages,
  });
  if (matches.length === 0) return;

  const viewportItems: TableViewportTextItem[] = [];
  if (textItems.length > 0) {
    const util = pdfjs().Util;
    for (const item of textItems) {
      if (!item.str) continue;
      const tx = util.transform(viewport.transform, item.transform);
      if (!tx || isNaN(tx[4]) || isNaN(tx[5])) continue;
      viewportItems.push({
        str: item.str,
        x: tx[4],
        y: tx[5],
        width: item.width * viewport.scale,
        height: item.height * viewport.scale,
      });
    }
  }

  const pendingInsertions: Array<{ insertIdx: number; para: Paragraph }> = [];

  for (let mIdx = 0; mIdx < matches.length; mIdx++) {
    const match = matches[mIdx];
    const dataUrl = cropCanvasDataUrl(match.rect);
    if (!dataUrl) continue;

    for (const idx of match.replaceParagraphIndices) {
      paragraphs[idx].skipped = true;
      paragraphs[idx].skipReason = 'table-image-replaced';
    }
    markTableReplacedHorizontalRules(paragraphs, match.rect);

    const citationHotspots = extractTableCitationHotspots({
      tableRect: match.rect,
      items: viewportItems,
    });

    pendingInsertions.push({
      insertIdx: match.insertIndex,
      para: {
        id: `table-image-${currentPage}-${Math.round(match.rect.y)}-${mIdx}`,
        text: '',
        x: match.rect.x,
        y: match.rect.y,
        width: match.rect.width,
        height: match.rect.height,
        fontSize: Math.max(10, match.fontSize || 12),
        section: 'full',
        blockType: 'table',
        skipped: false,
        lineMarker: 'table-image',
        imageDataUrl: dataUrl,
        imageAlt: `Table snapshot page ${currentPage}`,
        ...(citationHotspots.length > 0 ? { citationHotspots } : {}),
      }
    });
  }

  pendingInsertions.sort((a, b) => b.insertIdx - a.insertIdx);
  for (const item of pendingInsertions) {
    paragraphs.splice(item.insertIdx, 0, item.para);
  }
}

function injectFormulaImageSnapshots(
  paragraphs: Paragraph[],
  viewport: PdfViewport
): void {
  const existingImages: Rect[] = paragraphs
    .filter(p => p.lineMarker === 'figure-image' || p.lineMarker === 'table-image' || p.lineMarker === 'formula-image')
    .map(p => ({ x: p.x, y: p.y, width: p.width, height: p.height }));

  const matches = resolveFormulaRegions({
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    paragraphs,
    existingImageRects: existingImages,
  });
  if (matches.length === 0) return;

  const pendingInsertions: Array<{ insertIdx: number; para: Paragraph }> = [];
  for (let mIdx = 0; mIdx < matches.length; mIdx++) {
    const match = matches[mIdx];
    const dataUrl = cropCanvasDataUrl(match.rect);
    if (!dataUrl) continue;

    for (const idx of match.replaceParagraphIndices) {
      paragraphs[idx].skipped = true;
      paragraphs[idx].skipReason = 'formula-image-replaced';
    }

    pendingInsertions.push({
      insertIdx: match.insertIndex,
      para: {
        id: `formula-image-${currentPage}-${Math.round(match.rect.y)}-${mIdx}`,
        text: '',
        x: match.rect.x,
        y: match.rect.y,
        width: match.rect.width,
        height: match.rect.height,
        fontSize: match.fontSize,
        section: 'full',
        blockType: 'formula',
        skipped: false,
        lineMarker: 'formula-image',
        imageDataUrl: dataUrl,
        imageAlt: `Formula snapshot page ${currentPage}`,
      },
    });
  }

  pendingInsertions.sort((a, b) => b.insertIdx - a.insertIdx);
  for (const item of pendingInsertions) {
    paragraphs.splice(item.insertIdx, 0, item.para);
  }
}

let triageCaptions: TriageCaption[] = [];
let triageMarkerEl: HTMLElement | null = null;
let triageNoticeTimer: number | null = null;

function showViewerNotice(text: string): void {
  let el = document.getElementById('triage-viewer-notice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'triage-viewer-notice';
    el.style.position = 'fixed';
    el.style.left = '50%';
    el.style.bottom = '24px';
    el.style.transform = 'translateX(-50%)';
    el.style.padding = '6px 12px';
    el.style.borderRadius = '6px';
    el.style.background = 'rgba(30, 41, 59, 0.92)';
    el.style.color = '#fff';
    el.style.fontSize = '12px';
    el.style.zIndex = '9999';
    el.style.pointerEvents = 'none';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.style.display = 'block';
  if (triageNoticeTimer !== null) window.clearTimeout(triageNoticeTimer);
  triageNoticeTimer = window.setTimeout(() => {
    const target = document.getElementById('triage-viewer-notice');
    if (target) target.style.display = 'none';
  }, 2400);
}

function clearTriageMarker(): void {
  if (triageMarkerEl) {
    triageMarkerEl.remove();
    triageMarkerEl = null;
  }
}

async function resolveCaptionTarget(query: string): Promise<Pick<TriageCaption, 'pageNumber' | 'label' | 'text' | 'anchor'> | null> {
  const doc = pdfDoc;
  if (!doc) return null;
  const caption = findTriageCaption(triageCaptions, query);
  if (caption) return caption;
  for (const pattern of captionPatterns(query)) {
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      let paragraphs = currentParagraphs;
      if (pageNumber !== currentParagraphsPage) {
        try {
          const page = await doc.getPage(pageNumber);
          const content = pageRichContentCache.get(pageNumber) ?? await getPageText(page);
          if (doc !== pdfDoc) return null;
          paragraphs = buildTextLayer(document.createElement('div'), content, page.getViewport({ scale: 1 }), {
            pageNumber, layoutProfile: resolvedLayoutProfile
          }).paragraphs;
        } catch (error) {
          console.warn('[PDF Viewer] Caption search skipped page', pageNumber, error);
          continue;
        }
      }
      const match = paragraphs.find(p => !p.skipped && matchesCaption(p.text, pattern));
      if (match) {
        const label = normalizeCaptionMatchText(match.text).slice(0, 80);
        return {
          pageNumber, label, text: match.text,
          anchor: { paragraphId: match.id, normalizedPrefix: label, occurrence: 1 }
        };
      }
    }
  }
  return null;
}

async function findAndJumpToCaption(query: string): Promise<void> {
  const doc = pdfDoc;
  if (!doc) return;
  clearPdfCitationHoverTimer();
  hidePdfCitationPopover();
  const id = navigationId;
  const caption = await resolveCaptionTarget(query);
  if (!caption || doc !== pdfDoc || id !== navigationId) return;
  await handleTriageJumpCaption({ pageNumber: caption.pageNumber, label: caption.label, ...caption.anchor });
}

// 同页滚动或点击也结束右栏预览，每次请求只通知一次。
let pendingPreview: FigurePreviewRequest | undefined;
function dismissPagePreview(): void {
  if (!pendingPreview) return;
  const { requestId, pdfUri } = pendingPreview;
  pendingPreview = undefined;
  vscode.postMessage({ type: 'dismiss-page-preview', requestId, pdfUri });
}
document.addEventListener('pointerdown', dismissPagePreview, true);
document.addEventListener('scroll', event => {
  if (pendingPreview && event.target === getActiveScrollContainer()) dismissPagePreview();
}, true);

async function handleRequestFigurePreview(msg: FigurePreviewRequest): Promise<void> {
  const doc = pdfDoc;
  const { pageNumber, query, requestId, pdfUri } = msg;
  const result: FigurePreviewResult = { type: 'figure-preview-result', requestId, query, pdfUri, ok: false };
  try {
    const target = pageNumber === undefined
      ? await resolveCaptionTarget(query)
      : { pageNumber, label: query, text: undefined };
    if (!doc || !target || doc !== pdfDoc || !Number.isInteger(target.pageNumber) ||
        target.pageNumber < 1 || target.pageNumber > totalPages) {
      vscode.postMessage({ ...result, reason: 'not-found' });
      return;
    }
    const page = await doc.getPage(target.pageNumber);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(1.5, 1400 / size.width, 2000 / size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(translate('pdf.error.canvasContext'));
    await page.render({ canvasContext: ctx, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    if (doc !== pdfDoc || dataUrl === 'data:,') throw new Error('Invalid figure preview');
    vscode.postMessage({
      ...result, ok: true, pageNumber: target.pageNumber, label: target.label, text: target.text, dataUrl
    });
  } catch {
    vscode.postMessage({ ...result, reason: 'render-failed' });
  }
}

async function handleTriageJumpCaption(message: {
  paragraphId?: string;
  pageNumber: number;
  label: string;
  normalizedPrefix: string;
  occurrence: number;
  bbox?: { x: number; y: number; width: number; height: number };
}): Promise<void> {
  if (!pdfDoc) return;
  clearPdfCitationHoverTimer();
  hidePdfCitationPopover();
  const targetPage = Math.max(1, Math.min(totalPages, message.pageNumber));
  recordJumpBefore(targetPage);
  const jump = goToPage(targetPage);
  const id = navigationId;
  await jump;
  const epoch = renderEpoch;
  await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
  if (id !== navigationId || epoch !== renderEpoch) return;

  const labelNorm = normalizeCaptionMatchText(message.label);
  const prefixNorm = normalizeCaptionMatchText(message.normalizedPrefix || '');
  const normalize = normalizeCaptionMatchText;
  const visible = currentParagraphs.filter(p => !p.skipped && p.text.trim());
  const matchesLabel = (text: string) => {
    const norm = normalize(text);
    if (!norm) return false;
    return (labelNorm.length > 0 && norm.startsWith(labelNorm)) ||
      (prefixNorm.length >= 8 && norm.startsWith(prefixNorm.slice(0, 80)));
  };
  const occurrence = Math.max(1, message.occurrence || 1);
  const candidates = visible.filter(p => matchesLabel(p.text));
  const prefix = prefixNorm.slice(0, 60);
  const target = candidates.find(p => p.id === message.paragraphId)
    ?? (prefix.length >= 8 ? visible.find(p => normalize(p.text).includes(prefix)) : undefined)
    ?? candidates[Math.min(occurrence, candidates.length) - 1];
  if (target) {
    applyCitationJumpHighlight(target.id);
    return;
  }

  const spans = Array.from(textLayer.querySelectorAll<HTMLElement>('span[data-paragraph-id]'));
  const span = spans.find(el => matchesLabel(el.textContent || ''));
  if (span) {
    applyCitationJumpHighlight(span.dataset.paragraphId, [span]);
    return;
  }

  if (message.bbox && wrapper.clientWidth > 0 && wrapper.clientHeight > 0) {
    clearTriageMarker();
    const marker = document.createElement('div');
    marker.className = 'triage-caption-marker';
    marker.style.position = 'absolute';
    marker.style.left = `${Math.max(0, message.bbox.x) * wrapper.clientWidth}px`;
    marker.style.top = `${Math.max(0, message.bbox.y) * wrapper.clientHeight}px`;
    marker.style.width = `${Math.max(12, message.bbox.width * wrapper.clientWidth)}px`;
    marker.style.height = `${Math.max(12, message.bbox.height * wrapper.clientHeight)}px`;
    marker.style.border = '2px solid var(--accent, #3b82f6)';
    marker.style.background = 'rgba(59, 130, 246, 0.18)';
    marker.style.borderRadius = '4px';
    marker.style.pointerEvents = 'none';
    marker.style.zIndex = '20';
    wrapper.appendChild(marker);
    marker.scrollIntoView({ behavior: 'smooth', block: 'center' });
    triageMarkerEl = marker;
    window.setTimeout(() => {
      if (triageMarkerEl === marker) clearTriageMarker();
    }, 1800);
    return;
  }

  showViewerNotice(translate('triage.jump.notFound'));
}

// Receive messages from extension host
window.addEventListener('message', event => {
  const message = event.data;
  if (!message) return;

  switch (message.type) {
    case 'set-layout-profile': {
      const next = normalizeLayoutProfileId(message.profile);
      layoutProfileSelection = next;
      if (next === 'auto') {
        const detected = detectLayoutProfile(lastDetectedFirstPageMeta);
        resolvedLayoutProfile = detected.profile;
        layoutProfileDetectedBy = detected.reason;
      } else {
        resolvedLayoutProfile = next;
        layoutProfileDetectedBy = 'manual';
      }
      emitLayoutProfileState();
      void renderCurrentPage();
      break;
    }
    case 'ui-language-changed': {
      applyUiLanguage(message.resolvedUiLanguage);
      if (reflowView && leftViewMode === 'reflow') reflowView.render();
      break;
    }
    case 'sync-highlights': {
      if (reflowView && Array.isArray(message.highlights)) {
        reflowView.setHighlights(message.highlights as SelectionHighlight[]);
      }
      break;
    }
    case 'ai-explain-result': {
      if (reflowView && leftViewMode === 'reflow') {
        reflowView.showAiExplainResult(message as ReflowAiResult);
      }
      break;
    }
    case 'selection-translate-result': {
      if (reflowView && leftViewMode === 'reflow') {
        reflowView.showSelectionTranslateResult(message as ReflowAiResult);
      }
      break;
    }
    case 'translate-page-paragraphs-loading': {
      break;
    }
    case 'clear-translations': {
      pageTranslationsCache.clear();
      if (typeof message.languageEpoch === 'number') currentLanguageEpoch = message.languageEpoch;
      if (typeof message.targetLanguage === 'string') currentTargetLanguage = message.targetLanguage;
      break;
    }
    case 'translate-page-paragraphs-result': {
      // 拦截语言切换后的过期回包
      if (typeof message.languageEpoch === 'number' && message.languageEpoch !== currentLanguageEpoch) break;
      if (typeof message.targetLanguage === 'string' && message.targetLanguage !== currentTargetLanguage) break;
      // 流式翻译按批推送，这里必须合并而不是整体替换
      const cacheObj = pageTranslationsCache.get(message.pageNumber) ?? new Map<string, CachedTranslation>();
      for (const item of message.translations) {
        cacheObj.set(item.id, item);
      }
      pageTranslationsCache.set(message.pageNumber, cacheObj);
      break;
    }
    case 'translate-page-paragraphs-error': {
      break;
    }
    case 'trigger-page-text-extract': {
      if (message.layoutConfig) {
        layoutConfig = normalizeLayoutConfig(message.layoutConfig);
      }
      applyTheme(layoutConfig.theme);
      renderCurrentPage();
      break;
    }
    case 'layout-config': {
      const next = normalizeLayoutConfig(message.config);
      const needsRerender =
        layoutConfig.useModel !== next.useModel ||
        layoutConfig.modelEndpoint !== next.modelEndpoint ||
        layoutConfig.timeoutMs !== next.timeoutMs ||
        layoutConfig.renderScale !== next.renderScale;
      layoutConfig = next;
      applyTheme(layoutConfig.theme);
      if (needsRerender) {
        renderCurrentPage();
      }
      break;
    }
    case 'sync-panel-hover': {
      if (message.id) {
        highlightPdfParagraph(message.id);
        if (leftViewMode === 'reflow' && reflowView) {
          reflowView.setActiveParagraph(message.id, message.scroll === true, message.sentenceIndex);
        } else if (message.scroll === true) {
          const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(message.id) : message.id.replace(/"/g, '\\"');
          const firstSpan = textLayer.querySelector(`span[data-paragraph-id="${escapedId}"]`);
          if (firstSpan) {
            firstSpan.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }
      } else {
        clearPdfHighlight();
      }
      break;
    }
    case 'capture-figure-screenshot': {
      saveEntirePageAsImage().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.postMessage({
          type: 'figure-screenshot-error',
          pageNumber: currentPage,
          reason: msg,
        });
      });
      break;
    }
    case 'get-pdf-highlight-quads': {
      const { requestId, highlights } = message as GetPdfHighlightQuadsMessage;
      const doc = pdfDoc;
      void (async () => {
        const result: PdfHighlightQuadsResultMessage = {
          type: 'pdf-highlight-quads-result', requestId, resolvedQuads: Object.create(null)
        };
        const groups = new Map<number, typeof highlights>();
        for (const target of highlights) {
          const group = groups.get(target.pageNumber) ?? [];
          group.push(target);
          groups.set(target.pageNumber, group);
        }
        for (const [pageNumber, group] of groups) {
          if (!doc || pageNumber < 1 || pageNumber > doc.numPages) continue;
          try {
            const page = await doc.getPage(pageNumber);
            const { items } = await page.getTextContent();
            for (const { id, quads } of resolvePageHighlightQuads(items, group)) {
              result.resolvedQuads[id] = { pageNumber, quads };
            }
          } catch {
            // 单页提取失败时仅该页回退为便签。
          }
        }
        vscode.postMessage(result);
      })();
      break;
    }
    case 'get-pdf-pages-text': {
      const requestId = typeof message.requestId === 'number' ? message.requestId : undefined;
      if (requestId === undefined) break;
      (async () => {
        if (!pdfDoc) {
          vscode.postMessage({
            type: 'pdf-pages-text-result',
            requestId, error: 'extraction',
            paragraphs: []
          });
          return;
        }
        let targetPages: number[] = [];
        if (message.scope === 'read') {
          targetPages = Array.from(readPages).sort((a, b) => a - b);
        } else if (message.scope === 'all') {
          targetPages = Array.from({ length: totalPages }, (_, i) => i + 1);
        } else if (message.scope === 'custom') {
          const ranges = parseExportRange(message.customRange ?? '', totalPages);
          if (!ranges) {
            vscode.postMessage({ type: 'pdf-pages-text-result', requestId, paragraphs: [], error: 'range' });
            return;
          }
          const pages = new Set<number>();
          for (const [start, end] of ranges) {
            for (let page = start; page <= end; page++) pages.add(page);
          }
          targetPages = [...pages].sort((a, b) => a - b);
        }
        if (message.pagesOnly) {
          vscode.postMessage({ type: 'pdf-pages-text-result', requestId, paragraphs: [], pages: targetPages });
          return;
        }

        const paragraphs: PdfPagesTextResultMessage['paragraphs'] = [];
        const noise: RepeatNoiseState = { candidatesByPage: new Map(), signaturePages: new Map() };
        const profile = resolvedLayoutProfile;
        // Keep extraction independent of the current page, zoom and foreground canvas.
        let imageBudget = 16 * 1024 * 1024;
        try {
          for (const pageNum of targetPages) {
            const page = await pdfDoc.getPage(pageNum);
            const items = pageRichContentCache.get(pageNum) ?? await getPageText(page);
            pageRichContentCache.set(pageNum, items);
            const viewport = page.getViewport({ scale: 1 });
            const { paragraphs: blocks } = buildTextLayer(document.createElement('div'), items, viewport, {
              pageNumber: pageNum, layoutProfile: profile
            });
            applyRepeatedNoiseSkipsWithState(noise, pageNum, blocks, viewport.width, viewport.height);
            const regions = resolveFormulaRegions({
              pageWidth: viewport.width, pageHeight: viewport.height, paragraphs: blocks
            });
            const formulas = new Map(regions.map(region => [region.insertIndex, region.rect]));
            const replaced = new Set(regions.flatMap(region => region.replaceParagraphIndices));
            const offscreen = document.createElement('canvas');
            offscreen.width = 0;
            try {
              // Negative request IDs are text-only cloud lookups. Never send formula images.
              if (requestId >= 0 && regions.length && imageBudget > 0) {
                const scale = Math.min(3, Math.sqrt(8_000_000 / (viewport.width * viewport.height)));
                const target = page.getViewport({ scale });
                offscreen.width = Math.ceil(target.width);
                offscreen.height = Math.ceil(target.height);
                offscreen.style.width = viewport.width + 'px';
                offscreen.style.height = viewport.height + 'px';
                const ctx = offscreen.getContext('2d');
                if (ctx) {
                  try {
                    await page.render({ canvasContext: ctx, viewport: target }).promise;
                  } catch {
                    offscreen.width = 0;
                  }
                } else offscreen.width = 0;
              }
              for (const [i, p] of blocks.entries()) {
                const rect = formulas.get(i);
                if (requestId >= 0 && (rect || (p.blockType === 'formula' && !p.skipped && !replaced.has(i)))) {
                  const image = rect && offscreen.width && imageBudget > 0 ? cropCanvasDataUrl(rect, offscreen) : null;
                  const formulaImage = image && image.length <= imageBudget ? image : '';
                  imageBudget -= formulaImage.length;
                  paragraphs.push({ id: p.id, text: '', page: pageNum, formulaImage });
                }
                if (p.skipped || replaced.has(i) || p.blockType === 'formula') continue;
                paragraphs.push({ id: p.id, text: p.text, page: pageNum });
              }
            } finally {
              offscreen.width = offscreen.height = 0;
            }
          }
          vscode.postMessage({
            type: 'pdf-pages-text-result',
            requestId, pages: targetPages,
            paragraphs
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error('[PDF Viewer] Background extraction error:', msg);
          vscode.postMessage({
            type: 'pdf-pages-text-result',
            requestId, error: 'extraction',
            paragraphs: []
          });
        }
      })();
      break;
    }
    case 'request-bibliography-extract': {
      extractBibliography(message.extended === true).catch(err => console.error('[PDF Viewer] Manual bibliography extraction error:', err));
      break;
    }
    case 'sync-citations': {
      citationState = message.state ?? null;
      localBibliographyEntries = citationState?.localBibliography ?? [];
      const nextKeys = new Set(localBibliographyEntries.map(e => e.key).filter(key => /^[A-Z]/.test(key)));
      if (nextKeys.size !== letterKeys.size || Array.from(nextKeys).some(k => !letterKeys.has(k))) {
        letterKeys = nextKeys;
        reflowView?.setLetterCitationKeys(letterKeys);
        for (const p of currentParagraphs) {
          if (!/\[[A-Z]/.test(p.text)) continue;
          const spans = textLayer.querySelectorAll<HTMLSpanElement>('span[data-paragraph-id="' + CSS.escape(p.id) + '"]');
          annotateCitationSpans(Array.from(spans), p.text);
        }
      }
      if (pdfCitationPopoverState) renderPdfCitationPopover();
      break;
    }
    case 'citation-llm-result': {
      if (pdfCitationPopoverState && message.key && pdfCitationPopoverState.key !== message.key) {
        break;
      }
      pdfCitationLlmPending = false;
      if (message.ok) {
        pdfCitationLlmNotice = null;
      } else {
        pdfCitationLlmNotice = message.errorCode === 'no-llm'
          ? translate('citation.llmNoLlm')
          : translate('citation.llmFailed', { detail: message.error || '' });
      }
      if (pdfCitationPopoverState) renderPdfCitationPopover();
      break;
    }
    case 'jump-to-page': {
      if (message.pageNumber) {
        jumpToPage(message.pageNumber, {
          key: typeof message.citationKey === 'string' ? message.citationKey : undefined,
          text: typeof message.citationText === 'string' ? message.citationText : undefined
        });
      }
      break;
    }
    case 'triage-jump-caption': {
      void handleTriageJumpCaption({
        pageNumber: Number(message.pageNumber) || 1,
        label: typeof message.label === 'string' ? message.label : '',
        normalizedPrefix: typeof message.normalizedPrefix === 'string' ? message.normalizedPrefix : '',
        occurrence: Number(message.occurrence) || 1,
        bbox: message.bbox && typeof message.bbox === 'object' ? message.bbox : undefined,
      });
      break;
    }
    case 'triage-rescan': {
      void runTriageScan();
      break;
    }
    case 'request-figure-preview':
      pendingPreview = message;
      void handleRequestFigurePreview(message);
      break;
    case 'find-and-jump-to-caption':
      if (message.query) void findAndJumpToCaption(String(message.query));
      break;
  }
});

function renderOutlineNode(items: any[], container: HTMLElement) {
  const ul = document.createElement('ul');
  for (const item of items) {
    const li = document.createElement('li');
    
    const link = document.createElement('a');
    link.className = 'outline-link';
    link.textContent = item.title;
    link.title = item.title;
    
    link.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        let dest = item.dest;
        if (typeof dest === 'string') {
          dest = await pdfDoc!.getDestination(dest);
        }
        if (Array.isArray(dest)) {
          const pageRef = dest[0];
          const pageIndex = await pdfDoc!.getPageIndex(pageRef);
          jumpToPage(pageIndex + 1);
        }
      } catch (err) {
        console.error('[PDF Viewer] Failed to navigate to bookmark:', err);
      }
    });
    
    li.appendChild(link);
    
    if (item.items && item.items.length > 0) {
      renderOutlineNode(item.items, li);
    }
    
    ul.appendChild(li);
  }
  container.appendChild(ul);
}

function waitWhileHidden(): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  return new Promise(resolve => {
    const onVis = () => {
      if (!document.hidden) {
        document.removeEventListener('visibilitychange', onVis);
        resolve();
      }
    };
    document.addEventListener('visibilitychange', onVis);
  });
}

async function startBackgroundScan() {
  if (!pdfDoc || totalPages === 0) return;
  console.log('[PDF Viewer] Starting background scan...');

  // 1. Scan the last 15 pages first (from totalPages down to Math.max(1, totalPages - 14))
  const endPage = totalPages;
  const startPage = Math.max(1, totalPages - 14);

  for (let pageNum = endPage; pageNum >= startPage; pageNum--) {
    await waitWhileHidden();
    if (pageRichContentCache.has(pageNum)) continue;
    try {
      const page = await pdfDoc.getPage(pageNum);
      const items = await getPageText(page, undefined, { skipRules: true });
      pageRichContentCache.set(pageNum, items);
      await new Promise(resolve => setTimeout(resolve, 100));
    } catch (err) {
      console.warn(`[PDF Viewer] Background scan failed for page ${pageNum}:`, err);
    }
  }

  // Extract bibliography once the last 15 pages are loaded
  await waitWhileHidden();
  await extractBibliography();

  // 2. Scan the rest of the pages in the background
  for (let pageNum = 1; pageNum < startPage; pageNum++) {
    await waitWhileHidden();
    if (pageRichContentCache.has(pageNum)) continue;
    try {
      const page = await pdfDoc.getPage(pageNum);
      const items = await getPageText(page, undefined, { skipRules: true });
      pageRichContentCache.set(pageNum, items);
      await new Promise(resolve => setTimeout(resolve, 120));
    } catch (err) {
      console.warn(`[PDF Viewer] Background scan failed for page ${pageNum}:`, err);
    }
  }

  console.log('[PDF Viewer] Background scan completed. All pages cached.');
  await runTriageScan();
}

let triageScanSeq = 0;
let triageScanRunning = false;

function postTriageScanState(
  scanId: string,
  status: 'idle' | 'scanning' | 'paused' | 'complete' | 'partial' | 'failed',
  scannedPages: number,
  totalPages: number,
  failedPages: number[]
): void {
  vscode.postMessage({
    type: 'triage-scan-state',
    scanId,
    status,
    scannedPages,
    totalPages,
    failedPages,
  });
}

async function runTriageScan(): Promise<void> {
  if (!pdfDoc || totalPages === 0 || triageScanRunning) return;
  triageScanRunning = true;
  const scanId = `s${Date.now().toString(36)}-${++triageScanSeq}`;
  const failedPages: number[] = [];
  try {
    postTriageScanState(scanId, 'scanning', 0, totalPages, []);
    const pageParagraphs = new Map<number, Paragraph[]>();
    const pageViewports = new Map<number, { width: number; height: number }>();
    let scanned = 0;

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      if (document.hidden) {
        postTriageScanState(scanId, 'paused', scanned, totalPages, failedPages);
        await waitWhileHidden();
        postTriageScanState(scanId, 'scanning', scanned, totalPages, failedPages);
      }
      try {
        const page = await pdfDoc.getPage(pageNum);
        let items = pageRichContentCache.get(pageNum);
        if (!items) {
          items = await getPageText(page, undefined, { skipRules: true });
          pageRichContentCache.set(pageNum, items);
        }
        const viewport = page.getViewport({ scale: 1.0 });
        const dummyDiv = document.createElement('div');
        const { paragraphs } = buildTextLayer(dummyDiv, items, viewport, {
          pageNumber: pageNum,
        });
        pageParagraphs.set(pageNum, paragraphs);
        pageViewports.set(pageNum, { width: viewport.width, height: viewport.height });
        scanned += 1;
      } catch {
        failedPages.push(pageNum);
      }
      postTriageScanState(scanId, 'scanning', scanned, totalPages, failedPages);
    }

    if (scanned === 0) {
      postTriageScanState(scanId, 'failed', 0, totalPages, failedPages);
      return;
    }

    // Two-pass cross-page repeated-noise filtering with an isolated scan-local state,
    // so concurrent foreground rendering never pollutes the shared signature map.
    const noiseState: RepeatNoiseState = {
      candidatesByPage: new Map(),
      signaturePages: new Map(),
    };
    const orderedPages = Array.from(pageParagraphs.keys()).sort((a, b) => a - b);
    for (const pageNum of orderedPages) {
      const paragraphs = pageParagraphs.get(pageNum)!;
      const viewport = pageViewports.get(pageNum)!;
      applyRepeatedNoiseSkipsWithState(noiseState, pageNum, paragraphs, viewport.width, viewport.height);
    }
    for (const pageNum of orderedPages) {
      const paragraphs = pageParagraphs.get(pageNum)!;
      const viewport = pageViewports.get(pageNum)!;
      applyRepeatedNoiseSkipsWithState(noiseState, pageNum, paragraphs, viewport.width, viewport.height);
    }

    const triageParagraphs: TriageParagraph[] = [];
    for (const pageNum of orderedPages) {
      const paragraphs = pageParagraphs.get(pageNum)!;
      const viewport = pageViewports.get(pageNum)!;
      for (const p of paragraphs) {
        triageParagraphs.push({
          pageNumber: pageNum,
          id: p.id,
          text: p.text,
          blockType: p.blockType,
          skipped: p.skipped,
          skipReason: p.skipReason,
          section: p.section,
          columnIndex: p.columnIndex,
          lineMarker: p.lineMarker,
          x: p.x,
          y: p.y,
          width: p.width,
          height: p.height,
          ...(viewport.width > 0 && viewport.height > 0
            ? {
                bbox: {
                  x: p.x / viewport.width,
                  y: p.y / viewport.height,
                  width: p.width / viewport.width,
                  height: p.height / viewport.height,
                },
              }
            : {}),
        });
      }
    }

    const { captions, skimSource } = extractPaperTriage(triageParagraphs, scanId);
    const status: 'complete' | 'partial' = failedPages.length > 0 ? 'partial' : 'complete';
    triageCaptions = captions;
    postTriageScanState(scanId, status, scanned, totalPages, failedPages);
    vscode.postMessage({
      type: 'triage-scan-result',
      scanId,
      status,
      captions,
      skimSource,
      failedPages,
      scannedPages: scanned,
      totalPages,
    });
  } finally {
    triageScanRunning = false;
  }
}

async function extractBibliography(extended = false) {
  if (!pdfDoc || totalPages === 0) return;

  const startScanPage = extended ? 1 : Math.max(1, totalPages - 14);
  let refStartPage = -1;
  let numberedStart = -1;
  let bracketMode: 'numeric' | 'alpha' | undefined;

  // Scan backwards from totalPages down to startScanPage to find references start page
  for (let pageNum = totalPages; pageNum >= startScanPage; pageNum--) {
    let items = pageRichContentCache.get(pageNum);
    if (!items) {
      try {
        const page = await pdfDoc.getPage(pageNum);
        items = await getPageText(page, undefined, { skipRules: true });
        pageRichContentCache.set(pageNum, items);
      } catch (err) {
        console.warn(`[PDF Viewer] Failed to parse page ${pageNum} during bibliography start search:`, err);
        continue;
      }
    }

    const dummyDiv = document.createElement('div');
    const pageViewport = await pdfDoc.getPage(pageNum).then(p => p.getViewport({ scale: 1.0 }));
    const { paragraphs } = buildTextLayer(dummyDiv, items, pageViewport, {
      pageNumber: pageNum
    });

    if (numberedStart === -1 && bibliography.startsNumberedList(items.items ?? [])) numberedStart = pageNum;
    const hasHeading = paragraphs.some(p => isReferencesHeading(p.text));
    if (hasHeading) {
      refStartPage = pageNum;
      console.log(`[PDF Viewer] Detected references start page at ${pageNum}`);
      break;
    }
  }

  // Long papers with extensive appendices (e.g. 68-page arXiv/NeurIPS papers) often place
  // References in the middle of the PDF. If the tail scan missed it, do a lightweight
  // text-only scan backwards to locate the References heading automatically.
  if (refStartPage === -1 && startScanPage > 2) {
    for (let pageNum = startScanPage - 1; pageNum >= 2; pageNum--) {
      try {
        const page = await pdfDoc.getPage(pageNum);
        const textContent = await page.getTextContent();
        if (numberedStart === -1 && bibliography.startsNumberedList(textContent.items.filter((i): i is TextItem => 'str' in i))) {
          numberedStart = pageNum;
        }
        const hasRefLine = textContent.items.some((item: any) => {
          const s = typeof item?.str === 'string' ? item.str.trim() : '';
          return s.length > 0 && s.length < 50 && isReferencesHeading(s);
        });
        if (hasRefLine) {
          refStartPage = pageNum;
          console.log(`[PDF Viewer] Detected mid-document references start page at ${pageNum}`);
          break;
        }
      } catch {
        continue;
      }
    }
  }

  const bibEntries: Array<{ key: string; text: string; pageNumber: number }> = [];
  let activeEntry: { key: string; text: string; pageNumber: number } | null = null;
  let foundReferencesHeading = false;
  let pendingRefPrefix = '';

  if (numberedStart !== -1 && (refStartPage === -1 || numberedStart === refStartPage)) bracketMode = 'numeric';
  const actualStartPage = refStartPage !== -1 ? refStartPage : numberedStart !== -1 ? numberedStart : Math.max(1, totalPages - 4);
  console.log(`[PDF Viewer] Extracting bibliography starting from page ${actualStartPage}`);

  let reachedPostRefSection = false;
  for (let pageNum = actualStartPage; pageNum <= totalPages && !reachedPostRefSection; pageNum++) {
    let items = pageRichContentCache.get(pageNum);
    if (!items) {
      try {
        const page = await pdfDoc.getPage(pageNum);
        items = await getPageText(page, undefined, { skipRules: true });
        pageRichContentCache.set(pageNum, items);
      } catch (err) {
        console.warn(`[PDF Viewer] Failed to parse page ${pageNum} for references:`, err);
        continue;
      }
    }

    if (bracketMode || pageNum === refStartPage) {
      const fragments = items.items ?? [];
      const heading = fragments.findIndex(item => isReferencesHeading(item.str));
      const entries = bibliography.bracketEntries(
        fragments.slice(heading + 1), pageNum, bracketMode === 'numeric' ? bibEntries.length + 1 : undefined
      );
      if (bracketMode || (heading >= 0 && entries.length >= 3)) {
        if (!entries.length) break;
        bracketMode ??= 'alpha';
        bibEntries.push(...entries);
        continue;
      }
    }

    const dummyDiv = document.createElement('div');
    const pageViewport = await pdfDoc.getPage(pageNum).then(p => p.getViewport({ scale: 1.0 }));
    const { paragraphs } = buildTextLayer(dummyDiv, items, pageViewport, {
      pageNumber: pageNum
    });

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const cleanText = p.text
        .replace(/<\/?(?:i|b|sup|sub)>/gi, '')
        .replace(/(https?:\/\/[^\s]*?)\s+(\.[a-z0-9/._-]+)/gi, '$1$2')
        .trim();
      if (!cleanText) continue;

      // Stop bibliography scan once a post-reference section begins (e.g. Supplemental material, Appendix)
      if (
        foundReferencesHeading &&
        bibEntries.length > 0 &&
        cleanText.length < 60 &&
        (isPostReferencesHeading(cleanText, p.blockType) ||
          /^(?:supplemental\s+material|supplementary\s+(?:material|information|data|figures?|tables?)|supporting\s+information|appendix\b|extended\s+data\b|acknowledg(?:e)?ments?\b|附录|致谢)/i.test(cleanText))
      ) {
        reachedPostRefSection = true;
        break;
      }

      // 补充材料标题常被归入页眉，检查完章节边界后再跳过。
      if (isReferencesHeading(cleanText)) {
        foundReferencesHeading = true;
        continue;
      }

      if (p.skipped) continue;
      if (refStartPage !== -1 && !foundReferencesHeading && pageNum === refStartPage) {
        continue;
      }

      if (foundReferencesHeading && !pendingRefPrefix) {
        if (p.blockType === 'heading' && /(?:^\d+\s+|\s+\d+$)/.test(cleanText)) continue;
        // A hanging second line can contain the year, or even the end of the author list.
        const next = paragraphs[i + 1];
        const wrapped = next && !next.skipped && next.x > p.x + 4 && next.x < p.x + 20 &&
          Math.abs(next.y - p.y - p.height) < 5 && next.blockType !== 'heading';
        const text = wrapped ? cleanText + ' ' + next.text.replace(/<\/?(?:i|b|sup|sub)>/gi, '').trim() : cleanText;
        const dated = bibliography.authorDateEntries(text, pageNum);
        if (dated.length) {
          if (wrapped) i++;
          bibEntries.push(...dated);
          activeEntry = dated[dated.length - 1];
          continue;
        }
      }

      // A standalone hanging-indent number (e.g. "23.", "[23]", "23") must be
      // carried over and prepended to the next real reference entry.
      const standaloneMarker = extractStandaloneReferenceNumber(cleanText);
      if (standaloneMarker) {
        pendingRefPrefix = pendingRefPrefix ? `${pendingRefPrefix} ${standaloneMarker}` : standaloneMarker;
        continue;
      }

      // Match citation start (numbered format): e.g. [17], 17., 17 (naked number followed by space/word)
      const numMatch = cleanText.match(/^\s*\[(\d{1,4})\]\s*(.*)/) || 
                       cleanText.match(/^\s*(\d{1,4})\.\s*(.*)/) ||
                       cleanText.match(/^\s*(\d{1,4})\s+(.*)/);

      if (numMatch) {
        const key = numMatch[1];
        const entryText = pendingRefPrefix ? `${pendingRefPrefix} ${cleanText}` : cleanText;
        pendingRefPrefix = '';
        activeEntry = { key, text: entryText, pageNumber: pageNum };
        bibEntries.push(activeEntry);
        foundReferencesHeading = true; // Auto-activate continuation on first citation start
      } else {
        // Match citation start (author-date Harvard format):
        // Split by the start of each bibliography entry if it is merged.
        const refStartRegex = /\b((?:(?:de|del|della|van|von|der|den|la|le|da|di|du)\s+)*[A-Z][a-zA-Z\u00C0-\u017F'-]+),\s+([A-Z]\.(?:\s*[A-Z]\.)*)/g;
        const matches: Array<{ index: number; author: string; initials: string }> = [];
        let match;
        while ((match = refStartRegex.exec(cleanText)) !== null) {
          const matchIndex = match.index;
          const prefix = cleanText.substring(0, matchIndex).trim();
          
          // 首个年份前仍在作者列表中，包括 H. El Mourabit, J. 这样的复姓。
          const last = matches.at(-1);
          const isCoAuthor =
            (last && !/\b(?:18|19|20)\d{2}[a-z]?\b/i.test(cleanText.slice(last.index, matchIndex))) ||
            prefix.length > 0 &&
            (/(?:^|[\s,])(?:[A-Z]\.)+[,]?\s*$/.test(prefix) ||
              /(?:,|&|\band)\s*$/i.test(prefix));
          
          if (!isCoAuthor) {
            matches.push({
              index: matchIndex,
              author: match[1],
              initials: match[2]
            });
          }
        }

        if (matches.length > 0) {
          foundReferencesHeading = true;
          // Split the paragraph text by the entry starts
          for (let i = 0; i < matches.length; i++) {
            const currentMatch = matches[i];
            const nextMatch = matches[i + 1];
            const startIdx = currentMatch.index;
            const endIdx = nextMatch ? nextMatch.index : cleanText.length;
            
            const rawEntryText = cleanText.substring(startIdx, endIdx).trim();
            const yearMatch = rawEntryText.match(/\b(18\d{2}|19\d{2}|20\d{2})([a-z])?\b/i);
            
            if (yearMatch) {
              const author = currentMatch.author.toLowerCase();
              const year = (yearMatch[1] + (yearMatch[2] || '')).toLowerCase();
              const key = `${author}-${year}`;
              const prefix = i === 0 && pendingRefPrefix ? `${pendingRefPrefix} ` : '';
              const entryText = `${prefix}${rawEntryText}`.trim();
              if (i === 0) pendingRefPrefix = '';
              activeEntry = { key, text: entryText, pageNumber: pageNum };
              bibEntries.push(activeEntry);
            }
          }
        } else if (activeEntry && (foundReferencesHeading || refStartPage !== -1)) {
          // If no new reference start matches in this paragraph, append to the active entry
          if (pendingRefPrefix) {
            activeEntry.text = `${pendingRefPrefix} ${activeEntry.text}`.trim();
            pendingRefPrefix = '';
          }
          // Avoid inserting a space inside a line-broken URL/DOI (e.g. "https://doi" + ".org/...")
          const sep = /https?:\/\/[^\s]*$/i.test(activeEntry.text) && /^\.[a-z0-9/]/i.test(cleanText) ? '' : ' ';
          activeEntry.text += sep + cleanText;
        }
      }
    }
  }

  console.log(`[PDF Viewer] Extracted ${bibEntries.length} bibliography entries (extended=${extended}).`);
  // 空数组也发送，宿主据此清空旧文档的本地参考文献状态
  vscode.postMessage({
    type: 'pdf-bibliography-extracted',
    bibliography: bibEntries,
    ...(extended ? { extended: true } : {})
  });
}

// Early UI language handshake: registered before PDF loading so labels can switch
// even while the document is still loading or failed to load.
applyUiLanguage(resolvedUiLanguage);
vscode.postMessage({ type: 'ui-ready' });
loadPdfDocument();
