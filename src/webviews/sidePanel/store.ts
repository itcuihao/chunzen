import type { CloudState } from '../../types/messages';
import { create } from 'zustand';
import type { LayoutProfileId, ResolvedLayoutProfileId } from '../pdfViewer/layoutProfiles';
import type {
  TranslationHistoryEntry,
  JournalInfo,
  GlossaryEntry,
  SelectionHighlight,
  CitationDocumentState,
  LocalBibliographyEntry,
  PaperTriageRecord,
  TriageCaption,
  TriageErrorCode,
  TriageScanState,
  TopicPaper,
  TopicSearchSort,
  TopicWatchQuery,
  RetractionIndexMeta
} from '../../types/models';
import type { AcademicDataConfig, JournalSource, LayoutConfig, MineruConfig, SidePanelDefaultTab, TargetLanguage, UiLanguage, ResolvedUiLanguage } from '../../types/config';
import { normalizeTargetLanguage } from '../../services/engines/targetLanguages';
import { normalizeUiLanguage } from '../../services/uiLanguage';
import type {
  TargetLanguageResultMessage,
  UiLanguageResultMessage,
  TriageStateMessage,
  TriageOperationResultMessage,
  TriageCaptionTranslationState,
  SyncPageTextMessage,
  TopicSearchSourceStatus,
} from '../../types/messages';

export type PageTextParagraph = SyncPageTextMessage['paragraphs'][number];
export type PageTextState = Omit<
  SyncPageTextMessage,
  'type' | 'targetLanguage' | 'languageEpoch' | 'translations'
> & {
  translations?: Record<string, string>;
};
export type TabId = 'translation' | 'journal' | 'glossary' | 'settings';

/** 目标语言切换提示：保存为结构化数据，由界面按当前界面语言渲染 */
export type TargetLanguageNotice =
  | { kind: 'raw'; message: string }
  | { kind: 'save-failed'; language: TargetLanguage }
  | { kind: 'overridden'; language: TargetLanguage };

/** 界面语言切换失败提示（语言无关，渲染时按当前界面语言取词） */
export type UiLanguageNotice =
  | { kind: 'save-failed'; detail?: string }
  | { kind: 'overridden' };

export type TriageNoticeCode = TriageErrorCode | 'generic';

export interface TriageNotice {
  scope: 'generate' | 'update' | 'caption' | 'jump';
  code: TriageNoticeCode;
  captionId?: string;
  requestId?: string;
}

export type EngineStatus = {
  name: string;
  displayName: string;
  configured: boolean;
  enabled?: boolean;
};

export interface EngineConfigFields {
  apiKey?: string;
  appId?: string;
  secretKey?: string;
  baseUrl?: string;
  model?: string;
  systemPrompt?: string;
  profiles?: string;
  explainProfileId?: string;
  freeApi?: boolean;
  timeoutMs?: string;
  url?: string;
  headers?: string;
  bodyTemplate?: string;
  responsePath?: string;
}

export type EngineTestResult = {
  success: boolean;
  message: string;
  translatedText?: string;
  modelsCount?: number;
  hint?: string;
  requestUrl?: string;
  elapsedMs?: number;
  /** 模型名报错时顺带拉回的真实可用模型，点了直接填进输入框 */
  availableModels?: string[];
  modelListHint?: string;
};

interface PanelState {
  // UI State
  activeTab: TabId;
  setActiveTab: (tab: TabId) => void;
  activeParagraphId: string | null;
  setActiveParagraphId: (id: string | null) => void;
  activeSentence: { paragraphId: string; index: number } | null;
  setActiveSentence: (val: { paragraphId: string; index: number } | null) => void;
  /** 高频翻译触发方式：auto 翻页自动译整页；click 按需点击单段翻译 */
  translationTrigger: 'auto' | 'click';
  setTranslationTrigger: (mode: 'auto' | 'click') => void;
  /** 被动激活时的滚动请求：仅当消息显式要求滚动才递增 token，避免悬停抢滚动条 */
  paragraphScrollRequest: { id: string; sentenceIndex?: number; anchorY?: number; token: number } | null;
  requestParagraphScroll: (id: string, sentenceIndex?: number, anchorY?: number) => void;

  // Target Language State (host epoch isolates stale responses)
  targetLanguage: TargetLanguage;
  languageEpoch: number;
  languageHydrated: boolean;
  pendingTargetLanguage: TargetLanguage | null;
  pendingLanguageRequestId: string | null;
  targetLanguageNotice: TargetLanguageNotice | null;
  languageResetToken: number;
  suppressAutoTranslate: boolean;
  hydrateLanguageState: (targetLanguage: TargetLanguage, languageEpoch: number) => void;
  beginLanguageSwitch: (targetLanguage: TargetLanguage, requestId: string) => void;
  applyTargetLanguageResult: (msg: TargetLanguageResultMessage) => void;
  clearTargetLanguageNotice: () => void;
  setSuppressAutoTranslate: (suppress: boolean) => void;

  // UI Language State（与翻译目标语言完全独立，不触碰译文与 epoch）
  uiLanguage: UiLanguage;
  resolvedUiLanguage: ResolvedUiLanguage;
  uiLanguageHydrated: boolean;
  pendingUiLanguageRequestId: string | null;
  uiLanguageNotice: UiLanguageNotice | null;
  hydrateUiLanguageState: (uiLanguage: UiLanguage, resolvedUiLanguage: ResolvedUiLanguage) => void;
  beginUiLanguageSwitch: (uiLanguage: UiLanguage, requestId: string) => void;
  applyUiLanguageResult: (msg: UiLanguageResultMessage) => void;
  applyUiLanguageChanged: (uiLanguage: UiLanguage, resolvedUiLanguage: ResolvedUiLanguage) => void;
  clearUiLanguageNotice: () => void;

  // Translation State
  currentTranslation: {
    original: string;
    translated: string;
    engine: string;
    cached: boolean;
  } | null;
  setCurrentTranslation: (val: PanelState['currentTranslation']) => void;
  translationHistory: TranslationHistoryEntry[];
  setTranslationHistory: (history: TranslationHistoryEntry[]) => void;
  isTranslating: boolean;
  setIsTranslating: (isTranslating: boolean) => void;
  translationError: string;
  setTranslationError: (err: string) => void;
  currentPageText: PageTextState | null;
  setCurrentPageText: (val: PageTextState | null) => void;
  /** 整页流式翻译状态：进行中时段落逐个浮现，而不是整页 spinner */
  pageTranslateStreaming: { pageNumber: number; current: number; total: number } | null;
  mergePageTranslation: (
    pageNumber: number,
    batch: Record<string, string>,
    streaming: boolean,
    progress?: { current: number; total: number }
  ) => void;

  // Journal State
  journalInfo: JournalInfo | null;
  setJournalInfo: (info: JournalInfo | null) => void;
  paperKeywords: string[];
  setPaperKeywords: (keywords: string[]) => void;

  // Glossary State
  glossaryTerms: GlossaryEntry[];
  setGlossaryTerms: (terms: GlossaryEntry[]) => void;
  glossaryFilter: string;
  setGlossaryFilter: (filter: string) => void;
  editingTermId: string | null;
  setEditingTermId: (id: string | null) => void;

  // Settings State
  engineStatuses: EngineStatus[];
  setEngineStatuses: (statuses: EngineStatus[]) => void;
  enginePriority: string[];
  setEnginePriority: (priority: string[]) => void;
  engineConfigs: Record<string, EngineConfigFields>;
  setEngineConfigs: (configs: Record<string, EngineConfigFields>) => void;
  journalEnabled: boolean;
  setJournalEnabled: (enabled: boolean) => void;
  journalSource: JournalSource;
  setJournalSource: (source: JournalSource) => void;
  academicDataConfig: AcademicDataConfig;
  setAcademicDataConfig: (config: AcademicDataConfig) => void;
  sidePanelAutoOpen: boolean;
  setSidePanelAutoOpen: (autoOpen: boolean) => void;
  sidePanelDefaultTab: SidePanelDefaultTab;
  setSidePanelDefaultTab: (tab: SidePanelDefaultTab) => void;
  /** Remembers the last manually chosen tab per PDF URI in this webview session */
  tabByPdf: Record<string, TabId>;
  cacheMaxSize: number;
  setCacheMaxSize: (size: number) => void;
  cacheSize: number;
  setCacheSize: (size: number) => void;
  layoutConfig: LayoutConfig;
  setLayoutConfig: (config: LayoutConfig) => void;
  testResults: Record<string, EngineTestResult | null>;
  setTestResults: (results: PanelState['testResults']) => void;
  setTestResultForEngine: (engineName: string, result: EngineTestResult) => void;
  clearTestResultForEngine: (engineName: string) => void;
  testingEngine: string | null;
  setTestingEngine: (engineName: string | null) => void;
  engineModels: Record<string, { ok: boolean; models: string[]; message: string; hint?: string; requestUrl?: string }>;
  setEngineModels: (engineName: string, result: PanelState['engineModels'][string]) => void;
  layoutMode: 'translation' | 'bilingual' | 'original' | 'overlay';
  setLayoutMode: (mode: 'translation' | 'bilingual' | 'original' | 'overlay') => void;
  layoutProfileState: {
    selection: LayoutProfileId;
    resolved: ResolvedLayoutProfileId;
    reason?: 'doi' | 'journal' | 'cjk' | 'geometry' | 'default' | 'manual';
  };
  setLayoutProfileState: (state: PanelState['layoutProfileState']) => void;
  exportProgress: {
    current: number;
    total: number;
    stage: 'extracting' | 'translating' | 'compiling' | 'done';
    pageNumber?: number;
  } | null;
  setExportProgress: (val: PanelState['exportProgress']) => void;
  bibliography: Record<string, { text: string; pageNumber: number }>;
  setBibliography: (bibliography: Record<string, { text: string; pageNumber: number }>) => void;
  /** 原始 PDF.js 参考文献数组（保留重复 key，不静默覆盖） */
  bibliographyEntries: LocalBibliographyEntry[];
  setBibliographyEntries: (entries: Array<{ key: string; text: string; pageNumber: number }>) => void;
  /** 每文档引文状态（由宿主 sync-citations 下发） */
  citationState: CitationDocumentState | null;
  setCitationState: (state: CitationDocumentState | null) => void;
  citationLlmNotice: {
    ok: boolean;
    key: string;
    index?: number;
    error?: string;
    errorCode?: 'no-llm' | 'llm-failed';
  } | null;
  setCitationLlmNotice: (notice: PanelState['citationLlmNotice']) => void;
  cloud: CloudState;
  activePdfUri: string | null;
  setActivePdfUri: (uri: string | null) => void;
  highlights: SelectionHighlight[];
  setHighlights: (highlights: SelectionHighlight[]) => void;
  // ── Paper triage & skim ──
  triagePdfUri: string | null;
  triageIdentityResolved: boolean;
  triageScan: TriageScanState | null;
  triageCaptions: TriageCaption[];
  triageRecord: PaperTriageRecord | null;
  triageCaptionTranslations: Record<string, TriageCaptionTranslationState>;
  triageGenerating: boolean;
  triageNotice: TriageNotice | null;
  applyTriageState: (msg: TriageStateMessage) => void;
  applyTriageOperationResult: (msg: TriageOperationResultMessage) => void;
  clearTriageState: () => void;
  clearTriageLanguageState: () => void;
  // ── Module A: Topic tracker & Retraction Watch offline index ──
  topicWatchQueries: TopicWatchQuery[];
  setTopicWatchQueries: (queries: TopicWatchQuery[]) => void;
  topicSearchQuery: string;
  startTopicSearch: (requestId: number, query: string, sort: TopicSearchSort) => void;
  topicSearchSort: TopicSearchSort;
  setTopicSearchSort: (sort: TopicSearchSort) => void;
  topicSearchLoading: boolean;
  topicSearchRequestId: number;
  topicSearchPapers: TopicPaper[];
  topicSearchSources: TopicSearchSourceStatus[];
  applyTopicSearchResult: (requestId: number, query: string, sort: TopicSearchSort, papers: TopicPaper[], sources: TopicSearchSourceStatus[]) => void;
  retractionIndexMeta: RetractionIndexMeta;
  retractionIndexError: string | null;
  setRetractionIndexStatus: (meta: RetractionIndexMeta, error?: string) => void;
  aiExplainResult: {
    text: string;
    translation?: string;
    explanation?: string;
    notice?: string;
    noticeCode?: 'no-llm' | 'llm-failed';
    noticeDetail?: string;
    error?: string;
    errorCode?: 'no-llm-and-mt';
    errorDetail?: string;
  } | null;
  setAiExplainResult: (result: PanelState['aiExplainResult']) => void;
  mineruConfig: MineruConfig;
  setMineruConfig: (config: MineruConfig) => void;
  mineruMarkdown: string | null;
  setMineruMarkdown: (md: string | null) => void;
  mineruStatus: 'idle' | 'parsing' | 'done' | 'failed';
  setMineruStatus: (status: 'idle' | 'parsing' | 'done' | 'failed') => void;
  mineruProgress: number;
  setMineruProgress: (progress: number) => void;
  mineruError: string | null;
  setMineruError: (error: string | null) => void;
}

/** 语言切换时清空旧译文、释义、进度与打字机状态，并抑制自动整页翻译 */
function clearTranslationState(state: PanelState): Partial<PanelState> {
  return {
    currentTranslation: null,
    translationError: '',
    isTranslating: false,
    pageTranslateStreaming: null,
    aiExplainResult: null,
    triageCaptionTranslations: {},
    triageGenerating: false,
    triageNotice: null,
    currentPageText: state.currentPageText
      ? { ...state.currentPageText, translations: undefined }
      : null,
    suppressAutoTranslate: true,
    languageResetToken: state.languageResetToken + 1
  };
}

let paragraphScrollToken = 0;

export const useStore = create<PanelState>((set) => ({
  // UI State initial
  activeTab: 'translation',
  setActiveTab: (activeTab) =>
    set((state) => ({
      activeTab,
      ...(state.activePdfUri
        ? { tabByPdf: { ...state.tabByPdf, [state.activePdfUri]: activeTab } }
        : {})
    })),
  activeParagraphId: null,
  setActiveParagraphId: (activeParagraphId) => set({ activeParagraphId }),
  activeSentence: null,
  setActiveSentence: (activeSentence) => set({ activeSentence }),
  translationTrigger: 'click',
  setTranslationTrigger: (translationTrigger) => set({ translationTrigger }),
  paragraphScrollRequest: null,
  requestParagraphScroll: (id, sentenceIndex, anchorY) => set({ paragraphScrollRequest: { id, sentenceIndex, anchorY, token: ++paragraphScrollToken } }),

  // Target Language State initial
  targetLanguage: 'zh-CN',
  languageEpoch: 0,
  languageHydrated: false,
  pendingTargetLanguage: null,
  pendingLanguageRequestId: null,
  targetLanguageNotice: null,
  languageResetToken: 0,
  suppressAutoTranslate: false,
  hydrateLanguageState: (targetLanguage, languageEpoch) =>
    set((state) => {
      const nextLanguage = normalizeTargetLanguage(targetLanguage);
      if (!state.languageHydrated) {
        return {
          targetLanguage: nextLanguage,
          languageEpoch,
          languageHydrated: true
        };
      }
      if (state.languageEpoch === languageEpoch && state.targetLanguage === nextLanguage) {
        return state;
      }
      return {
        targetLanguage: nextLanguage,
        languageEpoch,
        languageHydrated: true,
        ...clearTranslationState(state)
      };
    }),
  beginLanguageSwitch: (targetLanguage, requestId) =>
    set((state) => ({
      pendingTargetLanguage: normalizeTargetLanguage(targetLanguage),
      pendingLanguageRequestId: requestId,
      targetLanguageNotice: null,
      ...clearTranslationState(state)
    })),
  applyTargetLanguageResult: (msg) =>
    set((state) => {
      // 过期请求回包：requestId 与当前待确认请求不一致时忽略（外部变更 requestId 为空串）
      if (msg.requestId && state.pendingLanguageRequestId !== msg.requestId) {
        return state;
      }
      const nextLanguage = normalizeTargetLanguage(msg.targetLanguage);
      const epochChanged = state.languageEpoch !== msg.languageEpoch;
      const requested = state.pendingTargetLanguage;
      const overridden = !!requested && requested !== nextLanguage;
      let notice: TargetLanguageNotice | null = null;
      const actual = msg.actualTargetLanguage ? normalizeTargetLanguage(msg.actualTargetLanguage) : nextLanguage;
      if (!msg.success) {
        notice = msg.errorCode === 'overridden' || overridden
          ? { kind: 'overridden', language: actual }
          : { kind: 'save-failed', language: nextLanguage };
      } else if (overridden) {
        notice = { kind: 'overridden', language: nextLanguage };
      } else if (msg.message) {
        notice = { kind: 'raw', message: msg.message };
      }
      const shouldClear = epochChanged || !msg.success || overridden;
      return {
        targetLanguage: nextLanguage,
        languageEpoch: msg.languageEpoch,
        languageHydrated: true,
        pendingTargetLanguage: null,
        pendingLanguageRequestId: null,
        targetLanguageNotice: notice,
        ...(shouldClear ? clearTranslationState(state) : {})
      };
    }),
  clearTargetLanguageNotice: () => set({ targetLanguageNotice: null }),
  setSuppressAutoTranslate: (suppressAutoTranslate) => set({ suppressAutoTranslate }),

  // UI Language State initial（hydration 前为安全占位，不触发任何翻译重置）
  uiLanguage: 'auto',
  resolvedUiLanguage: 'zh-CN',
  uiLanguageHydrated: false,
  pendingUiLanguageRequestId: null,
  uiLanguageNotice: null,
  hydrateUiLanguageState: (uiLanguage, resolvedUiLanguage) =>
    set({
      uiLanguage: normalizeUiLanguage(uiLanguage),
      resolvedUiLanguage: resolvedUiLanguage === 'en' ? 'en' : 'zh-CN',
      uiLanguageHydrated: true
    }),
  beginUiLanguageSwitch: (uiLanguage, requestId) =>
    set({
      pendingUiLanguageRequestId: requestId,
      uiLanguageNotice: null
    }),
  applyUiLanguageResult: (msg) =>
    set((state) => {
      if (msg.requestId && state.pendingUiLanguageRequestId !== msg.requestId) {
        return state;
      }
      const actualLanguage = msg.resolvedUiLanguage === 'en' ? 'en' : 'zh-CN';
      let notice: UiLanguageNotice | null = null;
      if (!msg.success) {
        notice = msg.errorCode === 'overridden'
          ? { kind: 'overridden' }
          : { kind: 'save-failed' };
      }
      return {
        uiLanguage: normalizeUiLanguage(msg.uiLanguage),
        resolvedUiLanguage: actualLanguage,
        uiLanguageHydrated: true,
        pendingUiLanguageRequestId: null,
        uiLanguageNotice: notice
      };
    }),
  applyUiLanguageChanged: (uiLanguage, resolvedUiLanguage) =>
    set({
      uiLanguage: normalizeUiLanguage(uiLanguage),
      resolvedUiLanguage: resolvedUiLanguage === 'en' ? 'en' : 'zh-CN',
      uiLanguageHydrated: true
    }),
  clearUiLanguageNotice: () => set({ uiLanguageNotice: null }),

  // Translation State initial
  currentTranslation: null,
  setCurrentTranslation: (currentTranslation) => set({ currentTranslation }),
  translationHistory: [],
  setTranslationHistory: (translationHistory) => set({ translationHistory }),
  isTranslating: false,
  setIsTranslating: (isTranslating) => set({ isTranslating }),
  translationError: '',
  setTranslationError: (translationError) => set({ translationError }),
  currentPageText: null,
  setCurrentPageText: (currentPageText) => set({ currentPageText }),
  pageTranslateStreaming: null,
  mergePageTranslation: (pageNumber, batch, streaming, progress) =>
    set((state) => {
      // 页码不匹配的批次直接丢弃（翻页后迟到的旧页结果）
      if (!state.currentPageText || state.currentPageText.pageNumber !== pageNumber) {
        return state;
      }
      return {
        currentPageText: {
          ...state.currentPageText,
          translations: { ...state.currentPageText.translations, ...batch }
        },
        pageTranslateStreaming: streaming
          ? { pageNumber, current: progress?.current ?? 0, total: progress?.total ?? 0 }
          : null
      };
    }),

  // Journal State initial
  journalInfo: null,
  setJournalInfo: (journalInfo) => set({ journalInfo }),
  paperKeywords: [],
  setPaperKeywords: (paperKeywords) => set({ paperKeywords }),

  // Glossary State initial
  glossaryTerms: [],
  setGlossaryTerms: (glossaryTerms) => set({ glossaryTerms }),
  glossaryFilter: '',
  setGlossaryFilter: (glossaryFilter) => set({ glossaryFilter }),
  editingTermId: null,
  setEditingTermId: (editingTermId) => set({ editingTermId }),

  // Settings State initial
  engineStatuses: [],
  setEngineStatuses: (engineStatuses) => set({ engineStatuses }),
  enginePriority: [],
  setEnginePriority: (enginePriority) => set({ enginePriority }),
  engineConfigs: {},
  setEngineConfigs: (engineConfigs) => set({ engineConfigs }),
  journalEnabled: true,
  setJournalEnabled: (journalEnabled) => set({ journalEnabled }),
  journalSource: { type: 'ablesci' },
  setJournalSource: (journalSource) => set({ journalSource }),
  academicDataConfig: { openalexApiKey: '', semanticScholarApiKey: '' },
  setAcademicDataConfig: (academicDataConfig) => set({ academicDataConfig }),
  sidePanelAutoOpen: true,
  setSidePanelAutoOpen: (sidePanelAutoOpen) => set({ sidePanelAutoOpen }),
  sidePanelDefaultTab: 'journal',
  setSidePanelDefaultTab: (sidePanelDefaultTab) => set({ sidePanelDefaultTab }),
  tabByPdf: {},
  cacheMaxSize: 500,
  setCacheMaxSize: (cacheMaxSize) => set({ cacheMaxSize }),
  cacheSize: 0,
  setCacheSize: (cacheSize) => set({ cacheSize }),
  layoutConfig: {
    useModel: false,
    modelEndpoint: '',
    timeoutMs: 3500,
    hoverHighlightStyle: 'overlay',
    theme: 'auto',
    renderScale: 'auto',
    experimentalOverlay: false
  },
  setLayoutConfig: (layoutConfig) => set({ layoutConfig }),
  testResults: {},
  setTestResults: (testResults) => set({ testResults }),
  setTestResultForEngine: (engineName, result) =>
    set((state) => ({
      testResults: {
        ...state.testResults,
        [engineName]: result
      }
    })),
  clearTestResultForEngine: (engineName) =>
    set((state) => ({
      testResults: { ...state.testResults, [engineName]: null }
    })),
  testingEngine: null,
  setTestingEngine: (testingEngine) => set({ testingEngine }),
  engineModels: {},
  setEngineModels: (engineName, result) =>
    set((state) => ({
      engineModels: { ...state.engineModels, [engineName]: result }
    })),
  layoutMode: 'translation',
  // 切换视图即离开出错现场：清除翻译错误，否则错误面板会一直盖住原文
  setLayoutMode: (layoutMode) => set({ layoutMode, translationError: '' }),
  layoutProfileState: { selection: 'auto', resolved: 'biomed-2col', reason: 'default' },
  setLayoutProfileState: (layoutProfileState) => set({ layoutProfileState }),
  exportProgress: null,
  setExportProgress: (exportProgress) => set({ exportProgress }),
  bibliography: {},
  setBibliography: (bibliography) => set({ bibliography }),
  bibliographyEntries: [],
  setBibliographyEntries: (entries) => set(() => {
    const normalized: LocalBibliographyEntry[] = entries.map((entry, index) => ({
      key: String(entry.key),
      text: String(entry.text || ''),
      pageNumber: Number(entry.pageNumber) || 1,
      index
    }));
    const record: Record<string, { text: string; pageNumber: number }> = {};
    // 重复 key 不再静默覆盖：首个条目保留给内联跳转，完整数组保存在 bibliographyEntries
    for (const entry of normalized) {
      if (!(entry.key in record)) {
        record[entry.key] = { text: entry.text, pageNumber: entry.pageNumber };
      }
    }
    return { bibliographyEntries: normalized, bibliography: record };
  }),
  citationState: null,
  setCitationState: (citationState) => set({ citationState }),
  citationLlmNotice: null,
  setCitationLlmNotice: (citationLlmNotice) => set({ citationLlmNotice }),
  cloud: { enabled: false, hasKey: false, loading: false },
  activePdfUri: null,
  setActivePdfUri: (activePdfUri) => set({ activePdfUri }),
  highlights: [],
  setHighlights: (highlights) => set({ highlights }),
  triagePdfUri: null,
  triageIdentityResolved: false,
  triageScan: null,
  triageCaptions: [],
  triageRecord: null,
  triageCaptionTranslations: {},
  triageGenerating: false,
  triageNotice: null,
  applyTriageState: (msg) => set((state) => {
    if (state.activePdfUri !== msg.pdfUri) return state;
    return {
      triagePdfUri: msg.pdfUri,
      triageIdentityResolved: msg.identityResolved,
      triageScan: msg.scan,
      triageCaptions: msg.captions,
      triageRecord: msg.record,
      triageCaptionTranslations: msg.captionTranslations || {},
      triageGenerating: msg.generating,
    };
  }),
  applyTriageOperationResult: (msg) => set((state) => {
    if (state.activePdfUri !== msg.pdfUri) return state;
    const next: Partial<PanelState> = {};
    if (msg.record) next.triageRecord = msg.record;
    if (msg.operation === 'generate') {
      next.triageGenerating = false;
      if (msg.ok && msg.skim && msg.targetLanguage && !next.triageRecord) {
        const base = state.triageRecord ?? {
          pdfUri: msg.pdfUri,
          decision: null,
          comment: '',
          skims: {},
          updatedAt: Date.now(),
        };
        next.triageRecord = {
          ...base,
          skims: { ...base.skims, [msg.targetLanguage]: msg.skim },
          updatedAt: Date.now(),
        };
      }
      if (msg.ok && msg.skim && msg.targetLanguage) {
        const base = (next.triageRecord ?? state.triageRecord)!;
        next.triageRecord = {
          ...base,
          skims: { ...base.skims, [msg.targetLanguage]: msg.skim },
          updatedAt: Date.now(),
        };
      }
      if (!msg.ok) {
        next.triageNotice = { scope: 'generate', code: msg.errorCode ?? 'generic', requestId: msg.requestId };
      } else if (state.triageNotice?.scope === 'generate') {
        next.triageNotice = null;
      }
    } else if (msg.operation === 'update') {
      if (!msg.ok) {
        next.triageNotice = { scope: 'update', code: msg.errorCode ?? 'generic', requestId: msg.requestId };
      } else if (state.triageNotice?.scope === 'update') {
        next.triageNotice = null;
      }
    } else if (msg.operation === 'translate-caption' && msg.captionId) {
      if (!msg.ok) {
        next.triageNotice = { scope: 'caption', code: msg.errorCode ?? 'generic', captionId: msg.captionId, requestId: msg.requestId };
      } else {
        const prev = state.triageCaptionTranslations[msg.captionId];
        if (msg.translatedText !== undefined && prev) {
          next.triageCaptionTranslations = {
            ...state.triageCaptionTranslations,
            [msg.captionId]: {
              ...prev,
              status: 'done',
              text: msg.translatedText,
            },
          };
        }
        if (state.triageNotice?.scope === 'caption' && state.triageNotice.captionId === msg.captionId) {
          next.triageNotice = null;
        }
      }
    } else if (msg.operation === 'jump') {
      if (!msg.ok) {
        next.triageNotice = { scope: 'jump', code: msg.errorCode ?? 'generic', requestId: msg.requestId };
      } else if (state.triageNotice?.scope === 'jump') {
        next.triageNotice = null;
      }
    }
    return next;
  }),
  clearTriageState: () => set({
    triagePdfUri: null,
    triageIdentityResolved: false,
    triageScan: null,
    triageCaptions: [],
    triageRecord: null,
    triageCaptionTranslations: {},
    triageGenerating: false,
    triageNotice: null,
  }),
  clearTriageLanguageState: () => set({
    triageCaptionTranslations: {},
    triageGenerating: false,
    triageNotice: null,
  }),
  topicWatchQueries: [],
  setTopicWatchQueries: (topicWatchQueries) => set({ topicWatchQueries }),
  topicSearchQuery: '',
  startTopicSearch: (topicSearchRequestId, topicSearchQuery, topicSearchSort) => set({
    topicSearchRequestId, topicSearchQuery, topicSearchSort,
    topicSearchLoading: true,
    topicSearchSources: [],
    topicSearchPapers: []
  }),
  topicSearchSort: 'newest',
  setTopicSearchSort: (topicSearchSort) => set({ topicSearchSort }),
  topicSearchLoading: false,
  topicSearchRequestId: 0,
  topicSearchPapers: [],
  topicSearchSources: [],
  applyTopicSearchResult: (requestId, query, sort, papers, sources) => set((state) => {
    if (requestId !== state.topicSearchRequestId) return state;
    return {
      topicSearchQuery: query,
      topicSearchSort: sort,
      topicSearchPapers: papers,
      topicSearchSources: sources,
      topicSearchLoading: false
    };
  }),
  retractionIndexMeta: {
    loaded: false,
    entryCount: 0,
    retractedCount: 0,
    concernCount: 0,
    correctedCount: 0
  },
  retractionIndexError: null,
  setRetractionIndexStatus: (retractionIndexMeta, error) => set({
    retractionIndexMeta,
    retractionIndexError: error || null
  }),
  aiExplainResult: null,
  setAiExplainResult: (aiExplainResult) => set({ aiExplainResult }),
  mineruConfig: {
    enable: false,
    apiType: 'agent',
    token: ''
  },
  setMineruConfig: (mineruConfig) => set({ mineruConfig }),
  mineruMarkdown: null,
  setMineruMarkdown: (mineruMarkdown) => set({ mineruMarkdown }),
  mineruStatus: 'idle',
  setMineruStatus: (mineruStatus) => set({ mineruStatus }),
  mineruProgress: 0,
  setMineruProgress: (mineruProgress) => set({ mineruProgress }),
  mineruError: null,
  setMineruError: (mineruError) => set({ mineruError })
}));
