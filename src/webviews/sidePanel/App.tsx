import { FunctionComponent } from 'react';
import { useEffect, useCallback } from 'react';
import { onMessage, postMessage } from './vscode';
import { hasTriageState, type ExtToPanelMessage, type InitStateMessage } from '../../types/messages';
import { useStore } from './store';
import { TabBar } from './components/TabBar';
import { TranslationTab } from './components/TranslationTab';
import { JournalTab } from './components/JournalTab';
import { GlossaryTab } from './components/GlossaryTab';
import { SettingsTab } from './components/SettingsTab';
import { CitationPopover } from './components/CitationPanel';

/** 统一校验消息语言快照：epoch 或 targetLanguage 与当前状态不一致即视为过期 */
function isStaleLanguageMessage(msg: { targetLanguage?: string; languageEpoch?: number }): boolean {
  const languageState = useStore.getState();
  if (msg.languageEpoch !== undefined && msg.languageEpoch !== languageState.languageEpoch) return true;
  if (msg.targetLanguage && msg.targetLanguage !== languageState.targetLanguage) return true;
  return false;
}

function routeRestoredPaper(hasContent: boolean): void {
  const state = useStore.getState();
  if (hasContent && state.activePdfUri && !state.tabByPdf[state.activePdfUri] &&
      state.sidePanelDefaultTab === 'journal' && state.activeTab === 'journal') {
    useStore.setState({ activeTab: 'translation' });
  }
}

export const App: FunctionComponent = () => {
  const activeTab = useStore((state) => state.activeTab);
  
  const setCurrentTranslation = useStore((state) => state.setCurrentTranslation);
  const setIsTranslating = useStore((state) => state.setIsTranslating);
  const setTranslationError = useStore((state) => state.setTranslationError);
  const setTranslationHistory = useStore((state) => state.setTranslationHistory);
  const setJournalInfo = useStore((state) => state.setJournalInfo);
  const setEngineStatuses = useStore((state) => state.setEngineStatuses);
  const setTestResultForEngine = useStore((state) => state.setTestResultForEngine);
  const setTestingEngine = useStore((state) => state.setTestingEngine);
  const setEngineModels = useStore((state) => state.setEngineModels);
  const setGlossaryTerms = useStore((state) => state.setGlossaryTerms);
  const setCurrentPageText = useStore((state) => state.setCurrentPageText);
  
  const setEnginePriority = useStore((state) => state.setEnginePriority);
  const setEngineConfigs = useStore((state) => state.setEngineConfigs);
  const setJournalEnabled = useStore((state) => state.setJournalEnabled);
  const setJournalSource = useStore((state) => state.setJournalSource);
  const setAcademicDataConfig = useStore((state) => state.setAcademicDataConfig);
  const setCitationState = useStore((state) => state.setCitationState);
  const setCitationLlmNotice = useStore((state) => state.setCitationLlmNotice);
  const setBibliographyEntries = useStore((state) => state.setBibliographyEntries);
  const setSidePanelAutoOpen = useStore((state) => state.setSidePanelAutoOpen);
  const setSidePanelDefaultTab = useStore((state) => state.setSidePanelDefaultTab);
  const setCacheMaxSize = useStore((state) => state.setCacheMaxSize);
  const setCacheSize = useStore((state) => state.setCacheSize);
  const setLayoutConfig = useStore((state) => state.setLayoutConfig);
  const setMineruConfig = useStore((state) => state.setMineruConfig);
  const hydrateLanguageState = useStore((state) => state.hydrateLanguageState);
  const hydrateUiLanguageState = useStore((state) => state.hydrateUiLanguageState);

  const handleInitState = useCallback((msg: InitStateMessage) => {
    if (msg.glossary) setGlossaryTerms(msg.glossary);
    if (msg.history) setTranslationHistory(msg.history);
    if (msg.engines) setEngineStatuses(msg.engines);
    if (msg.priority) setEnginePriority(msg.priority);
    if (msg.engineConfigs) setEngineConfigs(msg.engineConfigs);
    if (typeof msg.journalEnabled === 'boolean') setJournalEnabled(msg.journalEnabled);
    if (msg.journalSource) setJournalSource(msg.journalSource);
    if (msg.academicDataConfig) setAcademicDataConfig(msg.academicDataConfig);
    if (typeof msg.sidePanelAutoOpen === 'boolean') setSidePanelAutoOpen(msg.sidePanelAutoOpen);
    if (msg.sidePanelDefaultTab === 'journal' || msg.sidePanelDefaultTab === 'translation') {
      setSidePanelDefaultTab(msg.sidePanelDefaultTab);
    }
    if (msg.cacheMaxSize !== undefined && msg.cacheMaxSize !== null) setCacheMaxSize(msg.cacheMaxSize);
    if (msg.cacheSize !== undefined && msg.cacheSize !== null) setCacheSize(msg.cacheSize);
    if (msg.layoutConfig) setLayoutConfig(msg.layoutConfig);
    if (msg.mineruConfig) setMineruConfig(msg.mineruConfig);
    if (msg.targetLanguage) {
      hydrateLanguageState(msg.targetLanguage, msg.languageEpoch ?? 0);
    }
    if (msg.uiLanguage && msg.resolvedUiLanguage) {
      hydrateUiLanguageState(msg.uiLanguage, msg.resolvedUiLanguage);
    }
  }, [
    setGlossaryTerms,
    setTranslationHistory,
    setEngineStatuses,
    setEnginePriority,
    setEngineConfigs,
    setJournalEnabled,
    setJournalSource,
    setAcademicDataConfig,
    setSidePanelAutoOpen,
    setSidePanelDefaultTab,
    setCacheMaxSize,
    setCacheSize,
    setLayoutConfig,
    setMineruConfig,
    hydrateLanguageState,
    hydrateUiLanguageState
  ]);

  const layoutConfig = useStore((state) => state.layoutConfig);

  useEffect(() => {
    const theme = layoutConfig?.theme;
    document.body.classList.toggle('theme-light', theme === 'light');
    document.body.classList.toggle('theme-white', theme === 'white');
    document.body.classList.toggle('theme-dark', theme === 'dark');
  }, [layoutConfig?.theme]);

  const handleMessage = useCallback((msg: ExtToPanelMessage) => {
    switch (msg.type) {
      case 'cloudState':
        useStore.setState({ cloud: msg });
        break;
      case 'init-state':
        handleInitState(msg);
        break;
      case 'translate-result': {
        if (isStaleLanguageMessage(msg)) break;
        if (msg.cacheSize !== undefined && msg.cacheSize !== null) {
          setCacheSize(msg.cacheSize);
        }
        setCurrentTranslation({
          original: msg.original,
          translated: msg.translated,
          engine: msg.engine,
          cached: msg.cached
        });
        setIsTranslating(false);
        setTranslationError('');
        // Add to history
        useStore.setState((state) => ({
          translationHistory: [
            { original: msg.original, translated: msg.translated, engine: msg.engine, timestamp: Date.now() },
            ...state.translationHistory
          ].slice(0, 50)
        }));
        break;
      }
      case 'translate-error': {
        if (isStaleLanguageMessage(msg)) break;
        setIsTranslating(false);
        setTranslationError(msg.message);
        setCurrentTranslation(null);
        break;
      }
      case 'target-language-result':
        useStore.getState().applyTargetLanguageResult(msg);
        break;
      case 'ui-language-changed':
        useStore.getState().applyUiLanguageChanged(msg.uiLanguage, msg.resolvedUiLanguage);
        break;
      case 'ui-language-result':
        useStore.getState().applyUiLanguageResult(msg);
        break;
      case 'layout-profile-state':
        useStore.getState().setLayoutProfileState({
          selection: msg.selection,
          resolved: msg.resolved,
          reason: msg.reason
        });
        break;
      case 'update-journal':
        if (msg.pdfUri !== useStore.getState().activePdfUri) break;
        setJournalInfo(msg.info);
        break;
      case 'update-paper-keywords':
        if (msg.pdfUri !== useStore.getState().activePdfUri) break;
        useStore.getState().setPaperKeywords(Array.isArray(msg.keywords) ? msg.keywords : []);
        break;
      case 'loading':
        setIsTranslating(true);
        setTranslationError('');
        break;
      case 'error':
        setIsTranslating(false);
        setTranslationError(msg.message);
        break;
      case 'clear':
        setCurrentTranslation(null);
        setTranslationError('');
        setIsTranslating(false);
        break;
      case 'engines-status':
        setEngineStatuses(msg.engines);
        break;
      case 'engine-test-result': {
        const key = msg.profileId ? `${msg.engineName}:${msg.profileId}` : msg.engineName;
        setTestResultForEngine(key, {
          success: msg.success,
          message: msg.message,
          translatedText: msg.translatedText,
          modelsCount: msg.modelsCount,
          hint: msg.hint,
          requestUrl: msg.requestUrl,
          elapsedMs: msg.elapsedMs,
          availableModels: msg.availableModels,
          modelListHint: msg.modelListHint
        });
        setTestingEngine(null);
        break;
      }
      case 'engine-models': {
        const key = msg.profileId ? `${msg.engineName}:${msg.profileId}` : msg.engineName;
        setEngineModels(key, {
          ok: msg.ok,
          models: msg.models,
          message: msg.message,
          hint: msg.hint,
          requestUrl: msg.requestUrl
        });
        setTestResultForEngine(key, {
          success: msg.ok,
          message: msg.message,
          modelsCount: msg.models.length,
          hint: msg.hint,
          requestUrl: msg.requestUrl
        });
        setTestingEngine(null);
        break;
      }
      case 'glossary-sync':
        setGlossaryTerms(msg.terms);
        break;
      case 'history-sync':
        setTranslationHistory(msg.history);
        break;
      case 'sync-page-text': {
        if (isStaleLanguageMessage(msg)) break;
        const transRecord: Record<string, string> = {};
        if (msg.translations) {
          for (const item of msg.translations) {
            transRecord[item.id] = item.translatedText;
          }
        }
        routeRestoredPaper(Boolean(msg.translations?.length));
        const prevState = useStore.getState();
        const prevParagraphs = prevState.currentPageText?.paragraphs;
        const preserveStreaming =
          prevState.pageTranslateStreaming !== null &&
          prevState.pageTranslateStreaming.pageNumber === msg.pageNumber &&
          prevParagraphs?.length === msg.paragraphs.length &&
          prevParagraphs.every((p, i) => p.id === msg.paragraphs[i].id && p.text === msg.paragraphs[i].text);
        const prevPageNumber = prevState.currentPageText?.pageNumber;
        const pageChanged = prevPageNumber !== undefined && prevPageNumber !== msg.pageNumber;
        setCurrentPageText({
          pageNumber: msg.pageNumber,
          paragraphs: msg.paragraphs,
          columnsCount: msg.columnsCount,
          pageImageDataUrl: msg.pageImageDataUrl,
          pageWidth: msg.pageWidth,
          pageHeight: msg.pageHeight,
          translations: msg.translations ? transRecord : (preserveStreaming ? prevState.currentPageText?.translations : undefined)
        });
        useStore.setState({
          activeParagraphId: null,
          activeSentence: null,
          ...(pageChanged ? { paragraphScrollRequest: null } : {}),
          ...(preserveStreaming ? {} : { pageTranslateStreaming: null })
        });
        if (pageChanged) {
          document.querySelector('.tab-content')?.scrollTo({ top: 0, behavior: 'auto' });
        }
        if (!preserveStreaming) {
          setIsTranslating(false);
          setTranslationError('');
        }
        break;
      }
      case 'pdf-hover': {
        useStore.setState({
          activeParagraphId: msg.id || null,
          activeSentence:
            msg.id && typeof msg.sentenceIndex === 'number'
              ? { paragraphId: msg.id, index: msg.sentenceIndex }
              : null
        });
        // 仅带滚动请求时才滚动侧边栏，纯悬停只同步高亮；点击 PDF 段落时若停在其他 Tab 则切回翻译页
        if (msg.scroll === true && msg.id) {
          if (useStore.getState().activeTab !== 'translation') {
            useStore.setState({ activeTab: 'translation' });
          }
          useStore.getState().requestParagraphScroll(msg.id, msg.sentenceIndex, msg.anchorY);
        }
        break;
      }
      case 'cache-size-sync': {
        setCacheSize(msg.size);
        break;
      }
      case 'sync-page-translation': {
        if (isStaleLanguageMessage(msg)) break;
        const { activePdfUri, currentPageText } = useStore.getState();
        if (msg.single && msg.single.pdfUri !== activePdfUri) break;
        routeRestoredPaper(msg.translations.length > 0);
        const transRecord: Record<string, string> = {};
        for (const item of msg.translations) {
          transRecord[item.id] = item.translatedText;
        }
        if (msg.single) {
          if (currentPageText?.pageNumber !== msg.pageNumber) break;
          if (msg.single.error) setTranslationError(msg.single.error);
          if (msg.translations.length) {
            setCurrentPageText({
              ...currentPageText,
              translations: { ...currentPageText.translations, ...transRecord }
            });
          }
          break;
        }
        // 增量合并：流式翻译按批推送，不能覆盖已到达的段落
        useStore.getState().mergePageTranslation(msg.pageNumber, transRecord, !!msg.streaming, msg.progress);
        setIsTranslating(false);
        setTranslationError('');
        break;
      }
      case 'sync-bibliography': {
        // 保留完整数组（含重复 key），不再静默覆盖
        setBibliographyEntries(msg.bibliography);
        break;
      }
      case 'topic-search-result': {
        useStore.getState().applyTopicSearchResult(
          msg.requestId,
          msg.query,
          msg.sort,
          msg.papers,
          msg.sources
        );
        break;
      }
      case 'topic-watch-state': {
        useStore.getState().setTopicWatchQueries(msg.queries);
        break;
      }
      case 'retraction-index-status': {
        useStore.getState().setRetractionIndexStatus(msg.meta, msg.error);
        break;
      }
      case 'sync-citations': {
        setCitationState(msg.state);
        break;
      }
      case 'citation-llm-result': {
        setCitationLlmNotice({
          ok: msg.ok,
          key: msg.key,
          index: msg.index,
          error: msg.error,
          errorCode: msg.errorCode
        });
        break;
      }
      case 'export-progress': {
        useStore.setState({ exportProgress: msg.stage === 'reset' ? null : { ...msg, stage: msg.stage } });
        break;
      }
      case 'set-active-pdf': {
        useStore.setState((state) => {
          const docChanged = state.activePdfUri !== msg.pdfUri;
          let nextTab = state.activeTab;
          if (docChanged && msg.pdfUri) {
            const remembered = state.tabByPdf[msg.pdfUri];
            if (remembered) {
              nextTab = remembered;
            } else if (state.sidePanelDefaultTab === 'journal' && msg.isFirstOpen === true) {
              nextTab = 'journal';
            } else {
              nextTab = 'translation';
            }
          }
          return {
            activePdfUri: msg.pdfUri,
            activeTab: nextTab,
            exportProgress: null,
            mineruMarkdown: null,
            mineruStatus: 'idle',
            mineruProgress: 0,
            mineruError: null,
            // 切换文档立即清空旧引文/参考文献状态，随后由 sync-citations / sync-bibliography 回放新文档状态
            citationState: null,
            citationLlmNotice: null,
            bibliographyEntries: [],
            bibliography: {},
            // 真实文档切换时清除旧页状态，避免旧页底图/段落参与新文档的自动翻译
            ...(docChanged ? {
              journalInfo: null,
              paperKeywords: [],
              currentPageText: null,
              pageTranslateStreaming: null,
              activeParagraphId: null,
              isTranslating: false,
              translationError: ''
            } : {})
          };
        });
        useStore.getState().clearTriageState();
        break;
      }
      case 'triage-state': {
        const state = useStore.getState();
        if (state.activePdfUri !== msg.pdfUri) break;
        if (msg.languageEpoch !== undefined && msg.languageEpoch < state.languageEpoch) break;
        if (
          msg.targetLanguage &&
          msg.targetLanguage !== state.targetLanguage &&
          (msg.languageEpoch === undefined || msg.languageEpoch === state.languageEpoch)
        ) break;
        const wasIdentityResolved = state.triageIdentityResolved && state.triagePdfUri === msg.pdfUri;
        state.applyTriageState(msg);
        if (!wasIdentityResolved && msg.identityResolved) {
          routeRestoredPaper(hasTriageState(msg.record));
        }
        break;
      }
      case 'triage-operation-result': {
        const state = useStore.getState();
        if (state.activePdfUri !== msg.pdfUri) break;
        if ((msg.operation === 'generate' || msg.operation === 'translate-caption') && isStaleLanguageMessage(msg)) break;
        state.applyTriageOperationResult(msg);
        break;
      }
      case 'mineru-status': {
        useStore.setState({
          mineruStatus: msg.status,
          mineruProgress: msg.progress ?? 0,
          mineruError: msg.status === 'failed' ? (msg.error ?? '解析出错') : null
        });
        break;
      }
      case 'mineru-complete': {
        useStore.setState({
          mineruStatus: 'done',
          mineruMarkdown: msg.markdown,
          mineruError: null
        });
        break;
      }
      case 'sync-highlights': {
        if (msg.pdfUri !== useStore.getState().activePdfUri) break;
        useStore.setState({ highlights: msg.highlights });
        routeRestoredPaper(msg.highlights.length > 0);
        break;
      }
      case 'ai-explain-result': {
        if (isStaleLanguageMessage(msg)) break;
        useStore.setState({ aiExplainResult: msg });
        break;
      }
    }
  }, [
    handleInitState,
    setCurrentTranslation,
    setIsTranslating,
    setTranslationError,
    setJournalInfo,
    setEngineStatuses,
    setTestResultForEngine,
    setTestingEngine,
    setEngineModels,
    setGlossaryTerms,
    setTranslationHistory,
    setCurrentPageText,
    setCacheSize,
    setBibliographyEntries,
    setCitationState,
    setCitationLlmNotice
  ]);

  useEffect(() => {
    const cleanup = onMessage(handleMessage);
    postMessage({ type: 'request-state' });
    return cleanup;
  }, [handleMessage]);

  return (
    <div className="panel-app flex flex-col h-screen overflow-hidden text-foreground bg-background select-none">
      <CitationPopover />
      <TabBar />
      <div className="tab-content flex-1 overflow-y-auto px-4 py-3">
        {activeTab === 'translation' && <TranslationTab />}
        {activeTab === 'journal' && <JournalTab />}
        {activeTab === 'glossary' && <GlossaryTab />}
        {activeTab === 'settings' && <SettingsTab />}
      </div>
    </div>
  );
};
