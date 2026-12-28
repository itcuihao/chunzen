import type { panelFeatures } from '../telemetry/schema';
import type { Candidate, CloudStatus, FigureAnalysis, FigureInput, Recommendation } from '../services/cloudService';
// All message types for webview ↔ extension host communication

import type { LayoutProfileId, ResolvedLayoutProfileId } from '../webviews/pdfViewer/layoutProfiles';
import type { TableCitationHotspot } from '../webviews/pdfViewer/tableRegions';
import type {
  GlossaryEntry,
  JournalInfo,
  TranslationHistoryEntry,
  SelectionHighlight,
  CitationDocumentState,
  PaperSkim,
  PaperTriageRecord,
  PaperSkimSource,
  TriageCaption,
  TriageCaptionBBox,
  TriageDecision,
  TriageErrorCode,
  TriageScanState,
  DownloadSettings,
  DownloadSourceConfig,
  DownloadTaskState,
  HomeTabId,
  LocalPaperEntry,
  TopicAutoCheckInterval,
  TopicFeedEntry,
  TopicSearchFilters,
  TopicPaper,
  TopicPaperSource,
  TopicSearchSort,
  TopicWatchAuthor,
  TopicWatchKind,
  TopicWatchQuery,
  RetractionIndexMeta,
} from './models';
import type { AcademicDataConfig, GeneralSettings, JournalSource, LayoutConfig, MineruConfig, SidePanelDefaultTab, TargetLanguage, UiLanguage, ResolvedUiLanguage, UiLanguageState } from './config';

// ── PDF Viewer → Extension ──

export interface ReadyMessage { type: 'ready'; }

export interface PdfFingerprintMessage {
  type: 'pdf-fingerprint';
  fingerprint: string;
}

export interface DoiFoundMessage {
  type: 'doi-found';
  doi?: string;
  arxivId?: string;
  issn?: string;
  journal?: string;
  keywords?: string[];
}

export interface TranslatePageParagraphsMessage {
  type: 'translate-page-paragraphs';
  pageNumber: number;
  paragraphs: Array<{ id: string; text: string }>;
}

export interface PdfHoverMessage {
  type: 'pdf-hover';
  id?: string;
  /** 仅当为 true 时侧边栏才滚动定位到该段落（悬停默认不滚动） */
  scroll?: boolean;
  /** 可选：当前悬停句子的索引（用于左右句级双向联动高亮） */
  sentenceIndex?: number;
  /** 可选：左侧点击锚点在视口中的 top 像素位置，用于左右水平对齐滚动 */
  anchorY?: number;
}

export interface PageParagraphBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageTextLoadedMessage {
  type: 'page-text-loaded';
  pageNumber: number;
  targetLanguage?: TargetLanguage;
  languageEpoch?: number;
  /** 当前页 JPEG 底图（由已渲染 canvas 直接导出，仅用于原版面覆层） */
  pageImageDataUrl?: string;
  /** 生成段落坐标时的 viewport CSS 宽度 */
  pageWidth?: number;
  /** 生成段落坐标时的 viewport CSS 高度 */
  pageHeight?: number;
  paragraphs: Array<{
    id: string;
    text: string;
    section?: 'header' | 'left' | 'right' | 'footer' | 'full';
    columnIndex?: number;
    sentences?: Array<{ id: string; text: string }>;
    fontSize?: number;
    height?: number;
    bold?: boolean;
    blockType?: string;
    skipped?: boolean;
    skipReason?: string;
    lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image' | 'formula-image';
    ruleX1?: number;
    ruleX2?: number;
    imageDataUrl?: string;
    imageAlt?: string;
    citationHotspots?: TableCitationHotspot[];
    /** 相对 viewport 的归一化坐标（0..1） */
    bbox?: PageParagraphBBox;
    /** 原始视口字号 / viewport.width，用于 cqw 字号换算 */
    fontSizeRatio?: number;
  }>;
  columnsCount: number;
  translations?: Array<{ id: string; translatedText: string }>;
}

export interface FigureScreenshotCapturedMessage {
  type: 'figure-screenshot-captured';
  pageNumber: number;
  dataUrl: string;
  bbox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface FigureScreenshotErrorMessage {
  type: 'figure-screenshot-error';
  pageNumber: number;
  reason: string;
}

export interface PageImageCapturedMessage {
  type: 'page-image-captured';
  pageNumber: number;
  dataUrl: string;
}

export type HighlightQuadMap = Record<string, { pageNumber: number; quads: number[][] }>;

export interface FigurePreviewRequest {
  type: 'request-figure-preview';
  requestId: number;
  query: string;
  pageNumber?: number;
  pdfUri?: string;
}

export interface DismissPagePreviewMessage {
  type: 'dismiss-page-preview';
  requestId: number;
  pdfUri?: string;
}

export interface FigurePreviewResult extends Omit<FigurePreviewRequest, 'type'> {
  type: 'figure-preview-result';
  ok: boolean;
  label?: string;
  text?: string;
  dataUrl?: string;
  reason?: string;
}

export interface GetPdfHighlightQuadsMessage {
  type: 'get-pdf-highlight-quads';
  requestId: number;
  highlights: Pick<SelectionHighlight, 'id' | 'pageNumber' | 'text'>[];
}

export interface PdfHighlightQuadsResultMessage {
  type: 'pdf-highlight-quads-result';
  requestId: number;
  resolvedQuads: HighlightQuadMap;
}

export interface PdfPagesTextResultMessage {
  type: 'pdf-pages-text-result';
  pages?: number[];
  error?: 'range' | 'extraction';
  requestId: number;
  paragraphs: Array<{ id: string; text: string; page: number }>;
}

export interface PdfBibliographyExtractedMessage {
  type: 'pdf-bibliography-extracted';
  bibliography: Array<{ key: string; text: string; pageNumber: number }>;
  /** True when triggered by an explicit extended scan request. */
  extended?: boolean;
}

export interface TriageIdentityResolvedMessage {
  type: 'triage-identity-resolved';
  fingerprint?: string;
}

export interface TriageScanStateMessage {
  type: 'triage-scan-state';
  scanId: string;
  status: TriageScanState['status'];
  scannedPages: number;
  totalPages: number;
  failedPages: number[];
}

export interface TriageScanResultMessage {
  type: 'triage-scan-result';
  scanId: string;
  status: 'complete' | 'partial';
  captions: TriageCaption[];
  skimSource: PaperSkimSource;
  failedPages: number[];
  scannedPages: number;
  totalPages: number;
}

export type PdfViewerToExtMessage =
  | FigurePreviewResult
  | ReadyMessage
  /** PDF webview 初始化完成（不依赖 PDF 加载成功）：宿主回发当前界面语言 */
  | { type: 'ui-ready' }
  | PdfFingerprintMessage
  | LayoutProfileStateMessage
  | TriageIdentityResolvedMessage
  | TriageScanStateMessage
  | TriageScanResultMessage
  | DoiFoundMessage
  | TranslatePageParagraphsMessage
  | PageTextLoadedMessage
  | FigureScreenshotCapturedMessage
  | FigureScreenshotErrorMessage
  | PageImageCapturedMessage
  | PdfHoverMessage
  | DismissPagePreviewMessage
  | PdfHighlightQuadsResultMessage
  | PdfPagesTextResultMessage
  | PdfBibliographyExtractedMessage
  | CopyTextMessage
  | OpenExternalUrlMessage
  | ResolveLocalCitationMessage
  | ExtendBibliographyScanMessage
  | { type: 'toggle-pdf-fullscreen'; fullscreen?: boolean }
  | { type: 'open-side-panel' }
  | { type: 'open-home' };

// ── Extension → Side Panel ──

export interface TranslateResultMessage {
  type: 'translate-result';
  original: string;
  translated: string;
  engine: string;
  cached: boolean;
  cacheSize?: number;
  targetLanguage: TargetLanguage;
  languageEpoch: number;
}

export interface TranslateErrorMessage {
  type: 'translate-error';
  message: string;
  targetLanguage?: TargetLanguage;
  languageEpoch?: number;
}

export interface UpdateJournalMessage {
  type: 'update-journal';
  pdfUri: string;
  info: JournalInfo | null;
}

export interface UpdatePaperKeywordsMessage {
  type: 'update-paper-keywords';
  pdfUri: string;
  keywords: string[];
}

export interface InitStateMessage {
  type: 'init-state';
  glossary: GlossaryEntry[];
  history: TranslationHistoryEntry[];
  engines: Array<{ name: string; displayName: string; configured: boolean; enabled: boolean }>;
  priority: string[];
  journalEnabled?: boolean;
  journalSource: JournalSource;
  sidePanelAutoOpen?: boolean;
  sidePanelDefaultTab?: SidePanelDefaultTab;
  cacheMaxSize: number;
  cacheSize?: number;
  layoutConfig: LayoutConfig;
  mineruConfig?: MineruConfig;
  academicDataConfig?: AcademicDataConfig;
  engineConfigs: Record<string, Record<string, string>>;
  targetLanguage: TargetLanguage;
  languageEpoch: number;
  uiLanguage?: UiLanguage;
  resolvedUiLanguage?: ResolvedUiLanguage;
}

export interface UiLanguageChangedMessage extends UiLanguageState {
  type: 'ui-language-changed';
}

export interface LayoutProfileStateMessage {
  type: 'layout-profile-state';
  selection: LayoutProfileId;
  resolved: ResolvedLayoutProfileId;
  reason?: 'doi' | 'journal' | 'cjk' | 'geometry' | 'default' | 'manual';
}

export interface SetLayoutProfileMessage {
  type: 'set-layout-profile';
  profile: LayoutProfileId;
}

/** 宿主 → PDF 阅读器：侧边栏段落联动（始终高亮，仅 scroll 为 true 时滚动定位） */
export interface SyncPanelHoverMessage {
  type: 'sync-panel-hover';
  id?: string;
  scroll?: boolean;
  sentenceIndex?: number;
}

export interface TriageJumpCaptionToViewerMessage {
  type: 'triage-jump-caption';
  scanId: string;
  captionId: string;
  pageNumber: number;
  label: string;
  normalizedPrefix: string;
  occurrence: number;
  bbox?: TriageCaptionBBox;
}

/** 宿主 → PDF 阅读器消息联合类型 */
export type ExtToPdfMessage =
  | FigurePreviewRequest
  | UiLanguageChangedMessage
  | SyncPanelHoverMessage
  | SyncCitationsMessage
  | CitationLlmResultMessage
  | { type: 'clear-translations'; targetLanguage?: TargetLanguage; languageEpoch?: number }
  | { type: 'layout-config'; config: unknown }
  | { type: 'request-bibliography-extract'; extended?: boolean }
  | SetLayoutProfileMessage
  | { type: 'translate-page-paragraphs-loading'; pageNumber: number }
  | {
      type: 'translate-page-paragraphs-result';
      pageNumber: number;
      translations: Array<{ id: string; translatedText: string; sourceText: string }>;
      targetLanguage?: TargetLanguage;
      languageEpoch?: number;
    }
  | { type: 'translate-page-paragraphs-error'; pageNumber: number; message: string }
  | { type: 'trigger-page-text-extract'; layoutConfig?: unknown }
  | { type: 'jump-to-page'; pageNumber: number; citationKey?: string; citationText?: string }
  | { type: 'find-and-jump-to-caption'; query: string }
  | TriageJumpCaptionToViewerMessage
  | { type: 'triage-rescan' }
  | { type: 'capture-figure-screenshot' }
  | GetPdfHighlightQuadsMessage
  | { type: 'get-pdf-pages-text'; pagesOnly?: boolean; requestId?: number; scope?: 'read' | 'all' | 'custom'; customRange?: string };

export interface EnginesStatusMessage {
  type: 'engines-status';
  engines: Array<{ name: string; displayName: string; configured: boolean; enabled: boolean }>;
}

export interface EngineTestResultMessage {
  type: 'engine-test-result';
  engineName: string;
  profileId?: string;
  success: boolean;
  message: string;
  /** 测试成功时引擎返回的译文；由界面按当前界面语言拼接成功提示 */
  translatedText?: string;
  /** 拉取模型数量；由界面按当前界面语言拼接数量后缀 */
  modelsCount?: number;
  /** 可执行的下一步建议（Key 无效、路径不对、模型不存在等） */
  hint?: string;
  /** 实际请求的地址，便于用户核对 Base URL */
  requestUrl?: string;
  elapsedMs?: number;
  /**
   * 失败原因是模型名不对时，顺手带回来的真实可用模型名。
   * 模型 ID 会带大小写、版本号、中转前缀（zai-org/GLM-5.3-Flash），
   * 让人手抄必错，所以测试失败就直接给可点的列表。
   */
  availableModels?: string[];
  /** 用于预填模型名输入框的提示，如 "模型名可能不对，以下 12 个可用" */
  modelListHint?: string;
}

export interface EngineModelsMessage {
  type: 'engine-models';
  engineName: string;
  profileId?: string;
  ok: boolean;
  models: string[];
  message: string;
  hint?: string;
  requestUrl?: string;
}

export interface GlossarySyncMessage {
  type: 'glossary-sync';
  terms: GlossaryEntry[];
}

export interface HistorySyncMessage {
  type: 'history-sync';
  history: TranslationHistoryEntry[];
}

export interface SyncPageTextMessage {
  type: 'sync-page-text';
  pageNumber: number;
  targetLanguage: TargetLanguage;
  languageEpoch: number;
  pageImageDataUrl?: string;
  pageWidth?: number;
  pageHeight?: number;
  paragraphs: Array<{
    id: string;
    text: string;
    section?: 'header' | 'left' | 'right' | 'footer' | 'full';
    columnIndex?: number;
    sentences?: Array<{ id: string; text: string }>;
    fontSize?: number;
    height?: number;
    bold?: boolean;
    blockType?: string;
    skipped?: boolean;
    skipReason?: string;
    lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image' | 'formula-image';
    ruleX1?: number;
    ruleX2?: number;
    imageDataUrl?: string;
    imageAlt?: string;
    citationHotspots?: TableCitationHotspot[];
    bbox?: PageParagraphBBox;
    fontSizeRatio?: number;
  }>;
  columnsCount: number;
  translations?: Array<{ id: string; translatedText: string }>;
}

export interface SyncPageTranslationMessage {
  type: 'sync-page-translation';
  single?: { pdfUri: string; paragraphId: string; error?: string };
  pageNumber: number;
  translations: Array<{ id: string; translatedText: string }>;
  /** 整页流式翻译进行中：面板按段增量渲染而不是整页 spinner */
  streaming?: boolean;
  /** 流式进度（已处理/总数，含失败段落） */
  progress?: { current: number; total: number };
  targetLanguage: TargetLanguage;
  languageEpoch: number;
}

export interface ExportProgressMessage {
  type: 'export-progress';
  current: number;
  total: number;
  stage: 'extracting' | 'translating' | 'compiling' | 'done' | 'reset';
  pageNumber?: number;
}

export interface SyncBibliographyMessage {
  type: 'sync-bibliography';
  bibliography: Array<{ key: string; text: string; pageNumber: number }>;
}

export interface SyncCitationsMessage {
  type: 'sync-citations';
  state: CitationDocumentState | null;
}

export interface CitationLlmResultMessage {
  type: 'citation-llm-result';
  ok: boolean;
  key: string;
  index?: number;
  error?: string;
  errorCode?: 'no-llm' | 'llm-failed';
}

export interface AddHighlightMessage {
  type: 'add-highlight';
  id?: string;
  pdfUri: string;
  pageNumber: number;
  paragraphId: string;
  text: string;
  color: 'yellow' | 'green' | 'blue' | 'purple' | 'none';
  note?: string;
}

export interface DeleteHighlightMessage {
  type: 'delete-highlight';
  id: string;
}

export interface UpdateHighlightNoteMessage {
  type: 'update-highlight-note';
  id: string;
  note: string;
}

export interface SyncHighlightsMessage {
  type: 'sync-highlights';
  pdfUri: string;
  highlights: SelectionHighlight[];
}

export interface SetActivePdfMessage {
  type: 'set-active-pdf';
  pdfUri: string;
  /** True when the PDF has no prior translations, highlights, or triage state */
  isFirstOpen?: boolean;
}

export interface AiExplainMessage {
  type: 'ai-explain';
  text: string;
}

export interface AiExplainResultMessage {
  type: 'ai-explain-result';
  text: string;
  /** 原文的目标语言译文 */
  translation?: string;
  /** 术语/句子的学术解释 */
  explanation?: string;
  /** 降级、未配置等非致命提示 */
  notice?: string;
  /** 可本地化的提示码（side panel 按界面语言渲染，优先于 notice） */
  noticeCode?: 'no-llm' | 'llm-failed';
  noticeDetail?: string;
  error?: string;
  /** 可本地化的错误码（side panel 按界面语言渲染，优先于 error） */
  errorCode?: 'no-llm-and-mt';
  errorDetail?: string;
  targetLanguage?: TargetLanguage;
  languageEpoch?: number;
}

export interface TargetLanguageResultMessage {
  type: 'target-language-result';
  requestId: string;
  targetLanguage: TargetLanguage;
  languageEpoch: number;
  success: boolean;
  message?: string;
  /** 可本地化的失败原因；side panel 按当前界面语言渲染，优先于 message */
  errorCode?: 'save-failed' | 'overridden';
  /** errorCode === 'overridden' 时的实际生效语言 */
  actualTargetLanguage?: TargetLanguage;
}

export interface UiLanguageResultMessage {
  type: 'ui-language-result';
  requestId: string;
  uiLanguage: UiLanguage;
  resolvedUiLanguage: ResolvedUiLanguage;
  success: boolean;
  errorCode?: 'save-failed' | 'overridden';
}

export interface TriageCaptionTranslationState {
  status: 'loading' | 'done' | 'error';
  text?: string;
  errorCode?: TriageErrorCode;
  targetLanguage: TargetLanguage;
  languageEpoch: number;
}

export function hasTriageState(record?: PaperTriageRecord | null): boolean {
  return Boolean(record?.decision || record?.comment?.trim() || Object.keys(record?.skims ?? {}).length);
}

export interface TriageStateMessage {
  type: 'triage-state';
  pdfUri: string;
  identityResolved: boolean;
  fingerprint?: string;
  scan: TriageScanState | null;
  captions: TriageCaption[];
  record: PaperTriageRecord | null;
  captionTranslations: Record<string, TriageCaptionTranslationState>;
  generating: boolean;
  targetLanguage: TargetLanguage;
  languageEpoch: number;
}

export interface TriageOperationResultMessage {
  type: 'triage-operation-result';
  pdfUri: string;
  requestId?: string;
  operation: 'update' | 'translate-caption' | 'generate' | 'jump' | 'rescan';
  ok: boolean;
  errorCode?: TriageErrorCode;
  targetLanguage?: TargetLanguage;
  languageEpoch?: number;
  captionId?: string;
  translatedText?: string;
  skim?: PaperSkim;
  cached?: boolean;
  record?: PaperTriageRecord;
}

export interface CloudState {
  enabled: boolean;
  hasKey: boolean;
  loading: boolean;
  status?: Pick<CloudStatus, 'active' | 'expired' | 'exhausted' | 'remaining_percent' | 'activated_at' | 'expires_at'>;
  error?: string;
}

export type CloudSettingsRequest =
  | { type: 'cloudGetState' }
  | { type: 'cloudSaveKey'; key: string }
  | { type: 'cloudClearKey' }
  | { type: 'cloudSetEnabled'; enabled: boolean }
  | { type: 'cloudRedeemOrder'; orderNo: string; renew?: boolean };

interface CloudContext { pdfUri: string; requestId: string }
export type CloudTaskRequest = CloudContext & { forceRefresh?: boolean } & (
  | ({ type: 'cloudFigureAnalyze'; page?: number; cacheOnly?: boolean } & FigureInput)
  | {
      type: 'cloudPaperQA';
      question: string;
      localContext?: { selectedText?: string; surroundingParagraphs?: string[]; pageNumber?: number };
    }
  | { type: 'cloudRelatedRecommend' }
);
export interface CloudEvidence { id: string; page: number; snippet: string }
export interface CloudAnswer { answer: string; evidence: CloudEvidence[]; insufficient_evidence: boolean }
export type CloudPaper = Recommendation & Omit<Candidate, 'abstract'> & { url: string; doi?: string };
export type CloudTaskResult = CloudContext & { error?: string; cached?: boolean } & (
  | { type: 'cloudFigureAnalyzeResult'; result?: FigureAnalysis }
  | { type: 'cloudPaperQAResult'; result?: CloudAnswer }
  | { type: 'cloudRelatedRecommendResult'; result?: CloudPaper[] }
);

export type ExtToPanelMessage =
  | ({ type: 'cloudState' } & CloudState)
  | CloudTaskResult
  | FigurePreviewResult
  | TranslateResultMessage
  | TranslateErrorMessage
  | UpdateJournalMessage
  | UpdatePaperKeywordsMessage
  | InitStateMessage
  | EnginesStatusMessage
  | EngineTestResultMessage
  | EngineModelsMessage
  | GlossarySyncMessage
  | HistorySyncMessage
  | SyncPageTextMessage
  | SyncPageTranslationMessage
  | PdfHoverMessage
  | DismissPagePreviewMessage
  | { type: 'ollama-detect-result'; ok: boolean; models: string[]; openaiBaseUrl: string }
  | ExportProgressMessage
  | SyncBibliographyMessage
  | SyncCitationsMessage
  | CitationLlmResultMessage
  | SyncHighlightsMessage
  | SetActivePdfMessage
  | AiExplainResultMessage
  | TargetLanguageResultMessage
  | UiLanguageChangedMessage
  | UiLanguageResultMessage
  | LayoutProfileStateMessage
  | TriageStateMessage
  | TriageOperationResultMessage
  | TopicSearchResultMessage
  | TopicWatchStateMessage
  | RetractionIndexStatusMessage
  | { type: 'mineru-status'; status: 'idle' | 'parsing' | 'done' | 'failed'; progress?: number; message?: string; error?: string }
  | { type: 'mineru-complete'; markdown: string }
  | { type: 'cache-size-sync'; size: number }
  | { type: 'loading'; message: string }
  | { type: 'error'; message: string }
  | { type: 'clear' };

// ── Side Panel → Extension ──

export interface SetTargetLanguageMessage {
  type: 'set-target-language';
  targetLanguage: TargetLanguage;
  requestId: string;
}

export interface SetUiLanguageMessage {
  type: 'set-ui-language';
  uiLanguage: UiLanguage;
  requestId: string;
}

export interface SaveEngineConfigMessage {
  type: 'save-engine-config';
  engineName: string;
  config: Record<string, string>;
}

export interface TestEngineMessage {
  type: 'test-engine';
  engineName: string;
  config?: Record<string, string>;
}

/** 拉取服务商可用模型列表（仅 OpenAI 兼容类引擎实现） */
export interface ListEngineModelsMessage {
  type: 'list-engine-models';
  engineName: string;
  config?: Record<string, string>;
}

export interface SetEnginePriorityMessage {
  type: 'set-engine-priority';
  priority: string[];
}

export interface SetEngineEnabledMessage {
  type: 'set-engine-enabled';
  engineName: string;
  enabled: boolean;
}

export interface SaveGeneralSettingsMessage {
  type: 'save-general-settings';
  settings: GeneralSettings;
}

export interface SaveAcademicDataConfigMessage {
  type: 'save-academic-data-config';
  config: Partial<AcademicDataConfig>;
}

export interface RequestCitationsMessage {
  type: 'request-citations';
}

export interface ResolveLocalCitationMessage {
  type: 'resolve-local-citation';
  key: string;
  index?: number;
}

export interface ExtendBibliographyScanMessage {
  type: 'extend-bibliography-scan';
}

export interface OpenExternalUrlMessage {
  type: 'open-external-url';
  url: string;
}

export interface CopyTextMessage {
  type: 'copy-text';
  text: string;
}

export interface AddTermMessage {
  type: 'add-term';
  source: string;
  target: string;
  category?: string;
  targetLang?: TargetLanguage;
}

export interface UpdateTermMessage {
  type: 'update-term';
  id: string;
  source: string;
  target: string;
  category?: string;
  targetLang?: TargetLanguage;
}

export interface DeleteTermMessage {
  type: 'delete-term';
  id: string;
}

export interface ImportGlossaryMessage {
  type: 'import-glossary';
  defaultCategory?: string;
}

export interface RestoreDefaultGlossaryMessage {
  type: 'restore-default-glossary';
}

export interface ExportTranslationsMessage {
  type: 'export-translations';
  format: 'markdown' | 'bilingual';
}

export interface TranslateParagraphMessage {
  type: 'translate-paragraph';
  pdfUri: string;
  pageNumber: number;
  paragraph: { id: string; text: string };
}

export interface TranslatePageMessage {
  type: 'translate-page';
  pageNumber: number;
  paragraphs: Array<{ id: string; text: string }>;
  pdfUri?: string;
}

export interface PanelHoverMessage {
  type: 'panel-hover';
  id?: string;
  /** 点击段落触发：要求左侧 PDF 居中平滑滚动定位；悬停时不带此字段 */
  scroll?: boolean;
  /** 可选：当前悬停句子的索引（用于左右句级双向联动高亮） */
  sentenceIndex?: number;
}

export type PaperActionMessage = { type: 'sidecar-export' | 'sidecar-import' | 'ai-handoff-copy' | 'ai-handoff-open' | 'zotero-save-current'; pdfUri: string };

export interface ExportDocMessage {
  type: 'export-doc';
  includeBacklinks?: boolean;
  scope: 'read' | 'all' | 'custom';
  customRange?: string;
  untranslatedPolicy: 'english' | 'skip' | 'translate';
  format: 'markdown' | 'chinese' | 'bilingual' | 'notes' | 'pdf';
  includeOriginal?: boolean;
  includeMetadataAndSkim?: boolean;
  includeHighlights?: boolean;
  includeGlossary?: boolean;
  documentName?: string;
}

export interface TriageUpdateMessage {
  type: 'triage-update';
  pdfUri: string;
  requestId: string;
  patch: {
    decision?: TriageDecision | null;
    comment?: string;
  };
  fieldSeq?: {
    decision?: number;
    comment?: number;
  };
}

export interface TriageTranslateCaptionMessage {
  type: 'triage-translate-caption';
  pdfUri: string;
  scanId: string;
  captionId: string;
  requestId: string;
}

export interface TriageGenerateMessage {
  type: 'triage-generate';
  pdfUri: string;
  requestId: string;
  force?: boolean;
}

export interface TriageJumpCaptionRequestMessage {
  type: 'triage-jump-caption';
  pdfUri: string;
  scanId: string;
  captionId: string;
  requestId: string;
}

export interface TriageRescanRequestMessage {
  type: 'triage-rescan';
  pdfUri: string;
}

export interface TopicSearchRequestMessage {
  type: 'topic-search';
  requestId: number;
  query: string;
  sort: TopicSearchSort;
}

export interface TopicWatchAddMessage {
  type: 'topic-watch-add';
  addOnly?: boolean;
  query: string;
  label?: string;
  keywords?: string[];
  sort: TopicSearchSort;
  resultCount?: number;
}

export interface TopicWatchRemoveMessage {
  type: 'topic-watch-remove';
  id: string;
}

export interface RetractionIndexImportMessage {
  type: 'retraction-index-import';
}

export interface TopicSearchSourceStatus {
  source: TopicPaperSource;
  status: 'ok' | 'skipped' | 'rate-limited' | 'network' | 'timeout';
  count: number;
}

export interface TopicSearchResultMessage {
  type: 'topic-search-result';
  requestId: number;
  query: string;
  sort: TopicSearchSort;
  papers: TopicPaper[];
  sources: TopicSearchSourceStatus[];
}

export interface TopicWatchStateMessage {
  type: 'topic-watch-state';
  queries: TopicWatchQuery[];
}

export interface RetractionIndexStatusMessage {
  type: 'retraction-index-status';
  meta: RetractionIndexMeta;
  error?: string;
}

export type PanelToExtMessage =
  | CloudSettingsRequest
  | CloudTaskRequest
  | { type: 'open-home'; query?: string }
  | FigurePreviewRequest
  | TopicSearchRequestMessage
  | TopicWatchAddMessage
  | TopicWatchRemoveMessage
  | RetractionIndexImportMessage
  | SetTargetLanguageMessage
  | SetUiLanguageMessage
  | SetLayoutProfileMessage
  | SaveEngineConfigMessage
  | TestEngineMessage
  | ListEngineModelsMessage
  | SetEnginePriorityMessage
  | SetEngineEnabledMessage
  | SaveGeneralSettingsMessage
  | SaveAcademicDataConfigMessage
  | RequestCitationsMessage
  | ResolveLocalCitationMessage
  | ExtendBibliographyScanMessage
  | OpenExternalUrlMessage
  | CopyTextMessage
  | AddTermMessage
  | UpdateTermMessage
  | DeleteTermMessage
  | ImportGlossaryMessage
  | RestoreDefaultGlossaryMessage
  | ExportTranslationsMessage
  | TranslateParagraphMessage
  | TranslatePageMessage
  | PanelHoverMessage
  | { type: 'ollama-detect' | 'zotero-ping' }
  | PaperActionMessage
  | ExportDocMessage
  | AddHighlightMessage
  | DeleteHighlightMessage
  | UpdateHighlightNoteMessage
  | AiExplainMessage
  | TriageUpdateMessage
  | TriageTranslateCaptionMessage
  | TriageGenerateMessage
  | TriageJumpCaptionRequestMessage
  | TriageRescanRequestMessage
  | { type: 'clear-cache' }
  | { type: 'clear-history' }
  | { type: 'telemetry'; event: 'key_config_open' | 'cloud_cta_click'; props?: never }
  | { type: 'telemetry'; event: 'feature_use'; props: { feature: typeof panelFeatures[number] } }
  | { type: 'request-state' }
  | { type: 'refresh-page-text' }
  | { type: 'jump-to-page'; pageNumber: number; citationKey?: string; citationText?: string }
  | { type: 'find-and-jump-to-caption'; query: string }
  | { type: 'trigger-mineru-parse'; pdfUri: string }
  | { type: 'toggle-panel-fullscreen' };

// ── Home ↔ Extension ──

export type HomeToExtMessage =
  | { type: 'home-request-state' }
  | { type: 'home-topic-search'; requestId: number; query: string; sort: TopicSearchSort; filters?: TopicSearchFilters;
      kind?: TopicWatchKind; keywords?: string[]; excludeTerms?: string[]; issns?: string[]; authors?: TopicWatchAuthor[] }
  | { type: 'home-watch-add'; query: string; sort: TopicSearchSort; autoCheck?: TopicAutoCheckInterval;
      label?: string; kind?: TopicWatchKind; keywords?: string[]; excludeTerms?: string[]; issns?: string[]; authors?: TopicWatchAuthor[];
      addOnly?: boolean; knownPaperIds?: string[] }
  | { type: 'home-watch-update'; id: string; patch: Partial<Pick<TopicWatchQuery, 'query' | 'label' | 'kind' | 'keywords' | 'excludeTerms' | 'issns' | 'authors' | 'sort' | 'autoCheck' | 'pinned'>> }
  | { type: 'home-watch-remove' | 'home-watch-toggle-pin' | 'home-watch-mark-read'; id: string }
  | { type: 'home-watch-refresh-all' }
  | { type: 'home-feed-request' }
  | { type: 'home-feed-mark-paper-read'; entryId: string }
  | { type: 'home-feed-mark-all-read'; throughRevision?: number }
  | { type: 'home-download-paper'; paper: TopicPaper; topic?: string; openAfterDownload?: boolean }
  | { type: 'home-download-cancel' | 'home-open-auth-url'; paperId: string }
  | { type: 'home-save-download-settings'; settings: DownloadSettings; secretHeaders?: Record<string, Record<string, string> | null> }
  | { type: 'home-pick-download-dir' }
  | { type: 'home-test-download-source'; source: DownloadSourceConfig; secretHeaders?: Record<string, string> }
  | { type: 'home-library-scan' | 'home-open-local-pdf-dialog' | 'home-return-to-reader' | 'home-toggle-fullscreen' }
  | { type: 'home-open-pdf' | 'home-reveal-file'; filePath: string }
  | { type: 'home-open-folder'; folderTag?: string }
  | { type: 'home-set-triage-decision'; filePath: string; decision: TriageDecision | null; comment?: string }
  | { type: 'home-open-external-url'; url: string };

export interface HomeOptions { tab?: HomeTabId; query?: string; openSettings?: boolean }

export type ExtToHomeMessage =
  | ({ type: 'home-navigate' } & HomeOptions)
  | { type: 'home-directory-picked'; downloadDir: string }
  | { type: 'home-refresh-state'; refreshing: boolean; failed: number }
  | { type: 'home-operation-failed' }
  | { type: 'home-local-matches'; requestId: number; paths: Record<string, string> }
  | { type: 'home-init-state'; language: ResolvedUiLanguage; tab: HomeTabId; theme: LayoutConfig['theme']; queries: TopicWatchQuery[];
      settings: DownloadSettings; defaultCheckInterval: TopicAutoCheckInterval; downloads: DownloadTaskState[] }
  | { type: 'home-theme-changed'; theme: LayoutConfig['theme'] }
  | ({ type: 'home-topic-search-result'; errorMessage?: string } & Omit<TopicSearchResultMessage, 'type'>)
  | { type: 'home-watch-state'; queries: TopicWatchQuery[]; totalUnreadCount: number; todayCount?: number; revision?: number }
  | { type: 'home-feed-state'; revision: number; entries: TopicFeedEntry[]; totalUnreadCount: number; todayCount: number }
  | { type: 'home-download-state'; task: DownloadTaskState }
  | { type: 'home-download-source-test-result'; sourceId: string; ok: boolean; errorMessage?: string }
  | { type: 'home-download-settings-saved'; settings: DownloadSettings; errorMessage?: string }
  | { type: 'home-library-state'; recent: string[]; entries: LocalPaperEntry[]; folderCounts: Record<string, number>; errorMessage?: string };
