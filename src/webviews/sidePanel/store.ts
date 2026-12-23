import { create } from 'zustand';
import { TranslationHistoryEntry, JournalInfo, GlossaryEntry, SelectionHighlight } from '../../types/models';
import { JournalSource, LayoutConfig, MineruConfig, TargetLanguage } from '../../types/config';
import {
  getTargetLanguageDefinition,
  normalizeTargetLanguage
} from '../../services/engines/targetLanguages';
import type { TargetLanguageResultMessage } from '../../types/messages';
export type TabId = 'translation' | 'journal' | 'glossary' | 'settings';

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

  // Target Language State (host epoch isolates stale responses)
  targetLanguage: TargetLanguage;
  languageEpoch: number;
  languageHydrated: boolean;
  pendingTargetLanguage: TargetLanguage | null;
  pendingLanguageRequestId: string | null;
  targetLanguageNotice: string;
  languageResetToken: number;
  suppressAutoTranslate: boolean;
  hydrateLanguageState: (targetLanguage: TargetLanguage, languageEpoch: number) => void;
  beginLanguageSwitch: (targetLanguage: TargetLanguage, requestId: string) => void;
  applyTargetLanguageResult: (msg: TargetLanguageResultMessage) => void;
  clearTargetLanguageNotice: () => void;
  setSuppressAutoTranslate: (suppress: boolean) => void;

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
  currentPageText: {
    pageNumber: number;
    paragraphs: Array<{ id: string; text: string; section?: 'header' | 'left' | 'right' | 'footer' | 'full'; columnIndex?: number; fontSize?: number; height?: number; bold?: boolean; blockType?: string; skipped?: boolean; skipReason?: string; lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image'; ruleX1?: number; ruleX2?: number; imageDataUrl?: string; imageAlt?: string }>;
    columnsCount: number;
    translations?: Record<string, string>;
  } | null;
  setCurrentPageText: (val: {
    pageNumber: number;
    paragraphs: Array<{ id: string; text: string; section?: 'header' | 'left' | 'right' | 'footer' | 'full'; columnIndex?: number; fontSize?: number; height?: number; bold?: boolean; blockType?: string; skipped?: boolean; skipReason?: string; lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image'; ruleX1?: number; ruleX2?: number; imageDataUrl?: string; imageAlt?: string }>;
    columnsCount: number;
    translations?: Record<string, string>;
  } | null) => void;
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
  sidePanelAutoOpen: boolean;
  setSidePanelAutoOpen: (autoOpen: boolean) => void;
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
  layoutMode: 'translation' | 'bilingual' | 'original';
  setLayoutMode: (mode: 'translation' | 'bilingual' | 'original') => void;
  exportProgress: {
    current: number;
    total: number;
    stage: 'extracting' | 'translating' | 'compiling';
    pageNumber?: number;
  } | null;
  setExportProgress: (val: PanelState['exportProgress']) => void;
  bibliography: Record<string, { text: string; pageNumber: number }>;
  setBibliography: (bibliography: Record<string, { text: string; pageNumber: number }>) => void;
  activePdfUri: string | null;
  setActivePdfUri: (uri: string | null) => void;
  highlights: SelectionHighlight[];
  setHighlights: (highlights: SelectionHighlight[]) => void;
  aiExplainResult: { text: string; translation?: string; explanation?: string; notice?: string; error?: string } | null;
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
    currentPageText: state.currentPageText
      ? { ...state.currentPageText, translations: undefined }
      : null,
    suppressAutoTranslate: true,
    languageResetToken: state.languageResetToken + 1
  };
}

export const useStore = create<PanelState>((set) => ({
  // UI State initial
  activeTab: 'translation',
  setActiveTab: (activeTab) => set({ activeTab }),
  activeParagraphId: null,
  setActiveParagraphId: (activeParagraphId) => set({ activeParagraphId }),

  // Target Language State initial
  targetLanguage: 'zh-CN',
  languageEpoch: 0,
  languageHydrated: false,
  pendingTargetLanguage: null,
  pendingLanguageRequestId: null,
  targetLanguageNotice: '',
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
      targetLanguageNotice: '',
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
      let notice = '';
      if (!msg.success) {
        notice = msg.message || `目标语言切换失败，当前为「${getTargetLanguageDefinition(nextLanguage).label}」`;
      } else if (overridden) {
        notice = msg.message || `目标语言切换未生效，当前为「${getTargetLanguageDefinition(nextLanguage).label}」`;
      } else if (msg.message) {
        notice = msg.message;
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
  clearTargetLanguageNotice: () => set({ targetLanguageNotice: '' }),
  setSuppressAutoTranslate: (suppressAutoTranslate) => set({ suppressAutoTranslate }),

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
  sidePanelAutoOpen: true,
  setSidePanelAutoOpen: (sidePanelAutoOpen) => set({ sidePanelAutoOpen }),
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
    renderScale: 'auto'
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
  layoutMode: 'original',
  // 切换视图即离开出错现场：清除翻译错误，否则错误面板会一直盖住原文
  setLayoutMode: (layoutMode) => set({ layoutMode, translationError: '' }),
  exportProgress: null,
  setExportProgress: (exportProgress) => set({ exportProgress }),
  bibliography: {},
  setBibliography: (bibliography) => set({ bibliography }),
  activePdfUri: null,
  setActivePdfUri: (activePdfUri) => set({ activePdfUri }),
  highlights: [],
  setHighlights: (highlights) => set({ highlights }),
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
