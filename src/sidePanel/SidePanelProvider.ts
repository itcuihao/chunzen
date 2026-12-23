import * as vscode from 'vscode';
import { ExtToPanelMessage, PanelToExtMessage } from '../types/messages';
import { JournalInfo } from '../types/models';
import { getNonce } from '../utils/nonce';
import { TranslationService } from '../services/translationService';
import { GlossaryService } from '../services/glossaryService';
import { HistoryService } from '../services/historyService';
import { ConfigService } from '../services/configService';
import { HighlightService } from '../services/highlightService';
import { LayoutConfig, UiLanguage, ResolvedUiLanguage } from '../types/config';
import { normalizeUiLanguage } from '../services/uiLanguage';
import { MineruCoordinator } from './mineruCoordinator';
import { buildExplainSystemPrompt, parseExplainOutput } from '../services/engines/llmPrompt';
import { getEngines } from '../services/engines/registry';
import {
  normalizeTargetLanguage,
  type TargetLanguage
} from '../services/engines/targetLanguages';
import type { AiExplainResultMessage, TargetLanguageResultMessage, UiLanguageResultMessage } from '../types/messages';
import {
  type DocumentSession,
  DocumentSessionStore,
  isExportRequestValid,
  mergePageTextWithPreservedTranslations,
  SessionBibliography,
  SessionPageText,
} from '../services/documentSessionStore';

type AiExplainPayload = Pick<
  AiExplainResultMessage,
  'translation' | 'explanation' | 'notice' | 'noticeCode' | 'noticeDetail'
>;
export interface LanguageSnapshot {
  targetLanguage: TargetLanguage;
  languageEpoch: number;
}

const EMPTY_PAGE_TEXT: SessionPageText = {
  pageNumber: 1,
  paragraphs: [],
  columnsCount: 1,
  translations: [],
  targetLanguage: 'zh-CN',
  languageEpoch: 0
};

export class SidePanelProvider {
  public static readonly viewType = 'chunzen.sidePanel';
  private panel: vscode.WebviewPanel | undefined;
  private context: vscode.ExtensionContext;
  private translationService: TranslationService;
  private glossaryService: GlossaryService;
  private historyService: HistoryService;
  private configService: ConfigService;
  private highlightService: HighlightService;
  private sessionStore: DocumentSessionStore;
  private layoutTerminal: vscode.Terminal | undefined;
  private mineru: MineruCoordinator;

  public onTranslatePageRequested?: (pageNumber: number, paragraphs: Array<{ id: string; text: string }>, pdfUri?: string) => Promise<void>;
  public onGetPdfPagesTextRequested?: (pdfUri: string, requestId: number, scope: 'read' | 'all' | 'custom', customRange?: string) => void;
  public onRefreshPageTextRequested?: () => Promise<void>;
  public onPanelHoverRequested?: (id?: string, scroll?: boolean) => Promise<void>;
  public onLayoutConfigChanged?: (layoutConfig: LayoutConfig) => Promise<void> | void;
  public onJumpToPageRequested?: (pageNumber: number) => void;
  public onFindAndJumpToCaptionRequested?: (query: string) => void;
  /** 目标语言有效值变更时通知 PDF 侧：失效旧页任务并清空所有 viewer 页缓存 */
  public onTargetLanguageChanged?: (snapshot: LanguageSnapshot) => void;

  private targetLanguage: TargetLanguage;
  private languageEpoch = 0;
  private displayedExportTask: { uri: string; requestId: number } | null = null;
  private exportRequestSeq = 0;

  constructor(
    context: vscode.ExtensionContext,
    translationService: TranslationService,
    glossaryService: GlossaryService,
    historyService: HistoryService,
    configService: ConfigService,
    sessionStore: DocumentSessionStore = new DocumentSessionStore()
  ) {
    this.context = context;
    this.translationService = translationService;
    this.glossaryService = glossaryService;
    this.historyService = historyService;
    this.configService = configService;
    this.sessionStore = sessionStore;
    this.targetLanguage = configService.getTranslationConfig().targetLanguage;
    this.highlightService = new HighlightService(context);
    this.mineru = new MineruCoordinator(
      () => this.configService.getMineruConfig(),
      msg => this.postMessage(msg),
      () => this.sessionStore.getActivePdf()
    );

    vscode.window.onDidCloseTerminal((terminal) => {
      if (this.layoutTerminal === terminal) {
        this.layoutTerminal = undefined;
      }
    }, undefined, this.context.subscriptions);
  }

  getLanguageSnapshot(): LanguageSnapshot {
    return {
      targetLanguage: this.targetLanguage,
      languageEpoch: this.languageEpoch
    };
  }

  getTargetLanguage(): TargetLanguage {
    return this.targetLanguage;
  }

  getLanguageEpoch(): number {
    return this.languageEpoch;
  }

  isLanguageSnapshotCurrent(snapshot: LanguageSnapshot): boolean {
    return snapshot.languageEpoch === this.languageEpoch
      && snapshot.targetLanguage === this.targetLanguage;
  }

  /** 面板选择目标语言：校验保存后读取实际生效值，再走统一协调路径 */
  private async handleSetTargetLanguage(requested: unknown, requestId: string): Promise<void> {
    const requestedLanguage = normalizeTargetLanguage(requested);
    let effective: TargetLanguage;
    let success = true;
    let message: string | undefined;
    try {
      effective = await this.configService.saveTargetLanguage(requestedLanguage);
    } catch (err) {
      success = false;
      message = err instanceof Error ? err.message : String(err);
      effective = this.configService.getTranslationConfig().targetLanguage;
    }
    if (success && effective !== requestedLanguage) {
      success = false;
      message = undefined;
      this.applyEffectiveTargetLanguage(effective, {
        requestId,
        success,
        errorCode: 'overridden',
        actualTargetLanguage: effective
      });
      return;
    }
    this.applyEffectiveTargetLanguage(effective, {
      requestId,
      success,
      ...(success ? {} : { errorCode: 'save-failed' as const, message })
    });
  }

  /** 界面语言同步（完全独立于目标语言与翻译 epoch） */
  getUiLanguageState(): { uiLanguage: UiLanguage; resolvedUiLanguage: ResolvedUiLanguage } {
    return {
      uiLanguage: this.configService.getUiLanguage(),
      resolvedUiLanguage: this.configService.getResolvedUiLanguage()
    };
  }

  /** 向侧边栏下发当前界面语言（不触碰任何翻译状态） */
  syncUiLanguageState(): void {
    this.postMessage({ type: 'ui-language-changed', ...this.getUiLanguageState() });
  }

  /** VS Code 面包屑开关：决定侧边栏顶栏是否需要 22px 高度对齐补偿 */
  getBreadcrumbsEnabled(): boolean {
    return vscode.workspace.getConfiguration('breadcrumbs').get<boolean>('enabled', true);
  }

  /** 仅广播面包屑开关，不触碰翻译/目标语言/界面语言状态 */
  syncBreadcrumbsState(): void {
    this.postMessage({ type: 'breadcrumbs-changed', enabled: this.getBreadcrumbsEnabled() });
  }

  /** 面板选择界面语言：保存到全局设置后回传实际生效值；不清空译文也不重置目标语言 */
  private async handleSetUiLanguage(requested: unknown, requestId: string): Promise<void> {
    const requestedLanguage = normalizeUiLanguage(requested);
    let success = true;
    let errorCode: 'save-failed' | 'overridden' | undefined;
    try {
      const saved = await this.configService.saveUiLanguage(requestedLanguage);
      if (saved.uiLanguage !== requestedLanguage) {
        success = false;
        errorCode = 'overridden';
      }
    } catch (err) {
      success = false;
      errorCode = 'save-failed';
      console.error('[SidePanel] Failed to save ui language:', err);
    }
    const state = this.getUiLanguageState();
    const result: UiLanguageResultMessage = {
      type: 'ui-language-result',
      requestId,
      ...state,
      success,
      ...(errorCode ? { errorCode } : {})
    };
    this.postMessage(result);
    this.postMessage({ type: 'ui-language-changed', ...state });
  }

  /** VS Code 外部 settings.json 变更：与面板切换走同一协调路径 */
  handleExternalTargetLanguageChange(): void {
    const effective = this.configService.getTranslationConfig().targetLanguage;
    if (effective === this.targetLanguage) return;
    this.applyEffectiveTargetLanguage(effective, { requestId: '', success: true });
  }

  /**
   * 应用主机侧有效目标语言：
   * 有效值变更时递增 epoch、失效所有文档会话旧页任务、清空所有会话译文与所有 PDF viewer 页缓存，
   * 最后才向面板回复确认。
   */
  private applyEffectiveTargetLanguage(
    effectiveRaw: TargetLanguage,
    options: {
      requestId: string;
      success: boolean;
      message?: string;
      errorCode?: 'save-failed' | 'overridden';
      actualTargetLanguage?: TargetLanguage;
    }
  ): void {
    const effective = normalizeTargetLanguage(effectiveRaw);
    let changed = false;
    if (effective !== this.targetLanguage) {
      this.targetLanguage = effective;
      this.languageEpoch += 1;
      changed = true;
    }

    if (changed) {
      this.sessionStore.clearAllTranslationsForLanguageSwitch(
        this.targetLanguage,
        this.languageEpoch
      );
      this.onTargetLanguageChanged?.({
        targetLanguage: this.targetLanguage,
        languageEpoch: this.languageEpoch
      });
    }

    const result: TargetLanguageResultMessage = {
      type: 'target-language-result',
      requestId: options.requestId,
      targetLanguage: this.targetLanguage,
      languageEpoch: this.languageEpoch,
      success: options.success,
      ...(options.message ? { message: options.message } : {}),
      ...(options.errorCode ? { errorCode: options.errorCode } : {}),
      ...(options.actualTargetLanguage ? { actualTargetLanguage: options.actualTargetLanguage } : {})
    };
    this.postMessage(result);

    if (changed) {
      const activeUri = this.sessionStore.getActivePdf();
      const pageText = activeUri ? this.sessionStore.get(activeUri)?.lastPageText : undefined;
      if (pageText) {
        // 保持原文，清空当前页译文
        this.postMessage({
          type: 'sync-page-text',
          pageNumber: pageText.pageNumber,
          paragraphs: pageText.paragraphs,
          columnsCount: pageText.columnsCount,
          translations: undefined,
          targetLanguage: this.targetLanguage,
          languageEpoch: this.languageEpoch
        });
      }
    }
  }

  setActivePdf(uri?: vscode.Uri | string): void {
    const uriStr = typeof uri === 'string' ? (uri || undefined) : uri?.toString();
    const prevUri = this.sessionStore.getActivePdf();
    if (prevUri !== uriStr) {
      // 若上一文档仍在展示导出进度，重载侧栏 Webview 以避免进度条残留到新文档
      const shouldReloadPanel =
        Boolean(this.panel) &&
        this.displayedExportTask !== null &&
        this.displayedExportTask.uri !== uriStr;
      if (shouldReloadPanel) {
        this.displayedExportTask = null;
      }

      this.sessionStore.setActivePdf(uriStr);
      const session = uriStr ? this.sessionStore.getOrCreate(uriStr) : undefined;

      if (shouldReloadPanel && this.panel) {
        this.panel.webview.html = this.getHtml(this.panel.webview);
      } else {
        this.syncDocumentState(uriStr);
      }

      if (uriStr && session && session.pendingExport !== null) {
        const pending = session.pendingExport;
        session.pendingExport = null;
        if (session.lastExportRequestId === pending.requestId) {
          void this.openExportedContent(uriStr, session, pending.requestId, pending.content);
        }
      }
    }
  }

  private async openExportedContent(
    uri: string,
    session: ReturnType<DocumentSessionStore['getOrCreate']>,
    requestId: number,
    content: string
  ): Promise<void> {
    try {
      const doc = await vscode.workspace.openTextDocument({
        content,
        language: 'markdown'
      });
      if (
        this.sessionStore.get(uri) !== session ||
        session.lastExportRequestId !== requestId
      ) {
        return;
      }
      if (!this.sessionStore.isActive(uri)) {
        session.pendingExport = { requestId, content };
        return;
      }
      await vscode.window.showTextDocument(doc, { preserveFocus: false });
    } catch (err) {
      console.error('Failed to open exported document:', err);
      if (
        this.sessionStore.get(uri) === session &&
        session.lastExportRequestId === requestId
      ) {
        session.pendingExport = { requestId, content };
        const message = err instanceof Error ? err.message : String(err);
        vscode.window.showWarningMessage(`打开导出文档失败：${message}`);
      }
    }
  }

  setDocumentFingerprint(uri: string, fingerprint: string): void {
    const fp = fingerprint.trim();
    if (!fp) return;
    const session = this.sessionStore.getOrCreate(uri);
    if (session.fingerprint === fp) return;
    session.fingerprint = fp;
    if (this.sessionStore.isActive(uri)) {
      this.syncHighlights(uri);
    }
  }

  syncDocumentState(uri?: string): void {
    const targetUri = uri || undefined;
    const session = targetUri ? this.sessionStore.get(targetUri) : undefined;

    this.postMessage({
      type: 'set-active-pdf',
      pdfUri: targetUri ?? ''
    });

    const pageText = session?.lastPageText ?? EMPTY_PAGE_TEXT;
    this.postMessage({
      type: 'sync-page-text',
      pageNumber: pageText.pageNumber,
      paragraphs: pageText.paragraphs,
      columnsCount: pageText.columnsCount,
      translations: pageText.translations ?? [],
      targetLanguage: this.targetLanguage,
      languageEpoch: this.languageEpoch
    });

    this.postMessage({
      type: 'update-journal',
      info: session?.lastJournalInfo ?? null
    });

    this.postMessage({
      type: 'sync-bibliography',
      bibliography: session?.lastBibliography ?? []
    });

    this.syncHighlights(targetUri);

    if (targetUri) {
      this.mineru.parse(targetUri);
    }
  }

  syncHighlights(uri?: string): void {
    const activeUri = this.sessionStore.getActivePdf();
    const targetUri = uri !== undefined ? (uri || undefined) : activeUri;
    // 非活跃文档不推送，避免污染当前侧栏高亮视图
    if (targetUri && activeUri && targetUri !== activeUri) {
      return;
    }
    if (!targetUri) {
      this.postMessage({
        type: 'sync-highlights',
        pdfUri: '',
        highlights: []
      });
      return;
    }
    const fingerprint = this.sessionStore.get(targetUri)?.fingerprint;
    this.postMessage({
      type: 'sync-highlights',
      pdfUri: targetUri,
      highlights: this.highlightService.getForPdf(targetUri, fingerprint)
    });
  }

  show(): void {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Two, true);
      return;
    }

    this.panel = vscode.window.createWebviewPanel(
      SidePanelProvider.viewType,
      '春蝉 — 翻译 & 期刊信息',
      { viewColumn: vscode.ViewColumn.Two, preserveFocus: true },
      {
        enableScripts: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.context.extensionUri, 'dist')
        ],
        retainContextWhenHidden: true
      }
    );

    const iconUri = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon.png');
    this.panel.iconPath = { light: iconUri, dark: iconUri };
    this.panel.webview.html = this.getHtml(this.panel.webview);

    this.panel.webview.onDidReceiveMessage(
      (msg: PanelToExtMessage) => this.handleMessage(msg),
      undefined,
      this.context.subscriptions
    );

    this.panel.onDidDispose(() => {
      this.panel = undefined;
    });
  }

  private async handleMessage(msg: PanelToExtMessage): Promise<void> {
    switch (msg.type) {
      case 'toggle-panel-fullscreen':
        if (this.panel) {
          this.panel.reveal(vscode.ViewColumn.Two);
          await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
        }
        break;
      case 'request-state':
        this.sendInitState();
        break;
      case 'add-term':
        this.glossaryService.add(msg.source, msg.target, msg.category, msg.targetLang ?? this.targetLanguage);
        this.syncGlossary();
        break;
      case 'update-term':
        this.glossaryService.update(msg.id, msg.source, msg.target, msg.category, msg.targetLang);
        this.syncGlossary();
        break;
      case 'delete-term':
        this.glossaryService.delete(msg.id);
        this.syncGlossary();
        break;
      case 'clear-cache':
        this.translationService.clearCache();
        this.syncCacheSize();
        break;
      case 'clear-history':
        this.historyService.clear();
        this.syncHistory();
        break;
      case 'test-engine':
        await this.handleTestEngine(msg.engineName, msg.config);
        break;
      case 'list-engine-models':
        await this.handleListEngineModels(msg.engineName, msg.config);
        break;
      case 'set-engine-priority':
        await this.configService.saveEnginePriority(msg.priority);
        break;
      case 'set-target-language':
        await this.handleSetTargetLanguage(msg.targetLanguage, msg.requestId);
        break;
      case 'set-ui-language':
        await this.handleSetUiLanguage(msg.uiLanguage, msg.requestId);
        break;
      case 'set-engine-enabled':
        await this.configService.saveEngineEnabled(msg.engineName, msg.enabled);
        this.syncSettingsState();
        break;
      case 'save-engine-config':
        await this.configService.saveEngineConfig(msg.engineName, msg.config);
        // 回传实际写入的值（保存时会 trim/校验），表单才能反映真实生效的配置
        this.syncSettingsState();
        break;
      case 'save-general-settings':
        await this.configService.saveGeneralSettings(msg.settings);
        if (typeof msg.settings.cacheMaxSize === 'number') {
          this.translationService.trimCache();
        }
        this.syncSettingsState();
        if (msg.settings.layout && typeof msg.settings.layout.useModel === 'boolean') {
          if (this.configService.getLayoutConfig().useModel) {
            await this.ensureLayoutEndpointStarted();
          } else {
            this.stopLayoutEndpoint();
          }
        }
        if (msg.settings.layout) {
          await this.onLayoutConfigChanged?.(this.configService.getLayoutConfig());
        }
        break;
      case 'trigger-mineru-parse': {
        if (msg.pdfUri) {
          this.mineru.parse(msg.pdfUri, true);
        }
        break;
      }
      case 'import-glossary':
        await this.handleImportGlossary(msg.defaultCategory);
        break;
      case 'restore-default-glossary':
        this.glossaryService.restoreDefaults();
        this.syncGlossary();
        vscode.window.showInformationMessage('已成功恢复默认学术常用术语库');
        break;
      case 'export-translations':
        await this.handleExport(msg.format);
        break;
      case 'export-doc': {
        const activeUri = this.sessionStore.getActivePdf();
        if (!activeUri) {
          vscode.window.showWarningMessage('未检测到活动的 PDF 文档，请先打开一篇 PDF。');
          break;
        }
        const session = this.sessionStore.getOrCreate(activeUri);
        const requestId = ++this.exportRequestSeq;
        const snapshot = this.getLanguageSnapshot();
        session.exportConfig = {
          untranslatedPolicy: msg.untranslatedPolicy,
          format: msg.format,
          documentName: msg.documentName,
          targetLanguage: snapshot.targetLanguage,
          languageEpoch: snapshot.languageEpoch
        };
        session.exportRequestId = requestId;
        session.lastExportRequestId = requestId;
        session.pendingExport = null;
        this.displayedExportTask = { uri: activeUri, requestId };
        this.postMessage({
          type: 'export-progress',
          current: 0,
          total: 100,
          stage: 'extracting'
        });
        this.onGetPdfPagesTextRequested?.(activeUri, requestId, msg.scope, msg.customRange);
        break;
      }
      case 'translate-page':
        await this.onTranslatePageRequested?.(msg.pageNumber, msg.paragraphs, msg.pdfUri);
        break;
      case 'refresh-page-text':
        await this.onRefreshPageTextRequested?.();
        break;
      case 'add-highlight': {
        const activeUri = this.sessionStore.getActivePdf();
        const targetUri = msg.pdfUri || activeUri || '';
        const fingerprint = targetUri ? this.sessionStore.get(targetUri)?.fingerprint : undefined;
        this.highlightService.add({
          id: msg.id,
          pdfUri: targetUri,
          pdfFingerprint: fingerprint,
          pageNumber: msg.pageNumber,
          paragraphId: msg.paragraphId,
          text: msg.text,
          color: msg.color,
          note: msg.note
        });
        this.syncHighlights();
        break;
      }
      case 'delete-highlight': {
        const activeUri = this.sessionStore.getActivePdf();
        const session = activeUri ? this.sessionStore.get(activeUri) : undefined;
        if (!activeUri || !session) break;
        this.highlightService.delete(msg.id, activeUri, session.fingerprint);
        this.syncHighlights();
        break;
      }
      case 'update-highlight-note': {
        const activeUri = this.sessionStore.getActivePdf();
        const session = activeUri ? this.sessionStore.get(activeUri) : undefined;
        if (!activeUri || !session) break;
        this.highlightService.updateNote(msg.id, msg.note, activeUri, session.fingerprint);
        this.syncHighlights();
        break;
      }
      case 'ai-explain': {
        const snapshot = this.getLanguageSnapshot();
        try {
          const payload = await this.handleAiExplain(msg.text, snapshot);
          if (!this.isLanguageSnapshotCurrent(snapshot)) break;
          this.postMessage({
            type: 'ai-explain-result',
            text: msg.text,
            ...payload,
            targetLanguage: snapshot.targetLanguage,
            languageEpoch: snapshot.languageEpoch
          });
        } catch (err) {
          if (!this.isLanguageSnapshotCurrent(snapshot)) break;
          const coded = err as { userErrorCode?: 'no-llm-and-mt'; userErrorDetail?: string };
          this.postMessage({
            type: 'ai-explain-result',
            text: msg.text,
            error: err instanceof Error ? err.message : String(err),
            ...(coded?.userErrorCode ? { errorCode: coded.userErrorCode } : {}),
            ...(coded?.userErrorDetail ? { errorDetail: coded.userErrorDetail } : {}),
            targetLanguage: snapshot.targetLanguage,
            languageEpoch: snapshot.languageEpoch
          });
        }
        break;
      }
      case 'panel-hover':
        console.log('[Extension] SidePanelProvider received panel-hover from side panel webview with id:', msg.id);
        await this.onPanelHoverRequested?.(msg.id, msg.scroll);
        break;
      case 'jump-to-page':
        this.onJumpToPageRequested?.(msg.pageNumber);
        break;
      case 'find-and-jump-to-caption':
        this.onFindAndJumpToCaptionRequested?.(msg.query);
        break;
    }
  }

  isVisible(): boolean {
    return !!this.panel;
  }

  postMessage(msg: ExtToPanelMessage): void {
    if (msg.type === 'pdf-hover') {
      console.log('[Extension] SidePanelProvider postMessage (pdf-hover): forwarding to sidePanel webview panel with id:', msg.id);
    }
    if (this.panel) {
      this.panel.webview.postMessage(msg);
    } else {
      console.warn(`[Extension] SidePanelProvider postMessage: panel is undefined. Message type: ${msg.type} was not posted.`);
    }
  }

  updateTranslation(
    original: string,
    translated: string,
    engine: string,
    cached: boolean,
    snapshot: LanguageSnapshot = this.getLanguageSnapshot()
  ): void {
    if (!this.isLanguageSnapshotCurrent(snapshot)) return;
    this.postMessage({
      type: 'translate-result',
      original,
      translated,
      engine,
      cached,
      cacheSize: this.translationService.getCacheSize(),
      targetLanguage: snapshot.targetLanguage,
      languageEpoch: snapshot.languageEpoch
    });
  }

  syncCacheSize(): void {
    const size = this.translationService.getCacheSize();
    this.postMessage({ type: 'cache-size-sync', size });
  }

  updateJournal(uri: string, info: JournalInfo | null): void {
    const session = this.sessionStore.get(uri);
    if (!session) return;
    session.lastJournalInfo = info;
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({ type: 'update-journal', info });
    }
  }

  syncPageText(uri: string, data: SessionPageText): void {
    const session = this.sessionStore.get(uri);
    if (!session) return;

    const snapshot = this.getLanguageSnapshot();
    const dataMatchesLanguage =
      (data.targetLanguage ?? snapshot.targetLanguage) === snapshot.targetLanguage &&
      (data.languageEpoch ?? snapshot.languageEpoch) === snapshot.languageEpoch;
    const normalizedData: SessionPageText = {
      ...data,
      targetLanguage: snapshot.targetLanguage,
      languageEpoch: snapshot.languageEpoch,
      translations: dataMatchesLanguage ? data.translations : undefined
    };
    const nextData = mergePageTextWithPreservedTranslations(session.lastPageText, normalizedData);
    session.lastPageText = nextData;
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({
        type: 'sync-page-text',
        pageNumber: nextData.pageNumber,
        paragraphs: nextData.paragraphs,
        columnsCount: nextData.columnsCount,
        translations: nextData.translations,
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch
      });
    }
  }

  syncPageTranslation(
    uri: string,
    pageNumber: number,
    translations: NonNullable<SessionPageText['translations']>,
    streaming?: boolean,
    progress?: { current: number; total: number },
    snapshot: LanguageSnapshot = this.getLanguageSnapshot()
  ): void {
    // 过期回包直接拦截
    if (!this.isLanguageSnapshotCurrent(snapshot)) return;
    const session = this.sessionStore.get(uri);
    if (!session) return;
    // 合并进该文档的 lastPageText，面板重建或切回该文档时能拿回已完成的译文
    if (session.lastPageText && session.lastPageText.pageNumber === pageNumber) {
      const sameLanguage =
        (session.lastPageText.targetLanguage ?? snapshot.targetLanguage) === snapshot.targetLanguage &&
        (session.lastPageText.languageEpoch ?? snapshot.languageEpoch) === snapshot.languageEpoch;
      const merged = new Map<string, string>();
      if (sameLanguage) {
        for (const t of session.lastPageText.translations ?? []) {
          merged.set(t.id, t.translatedText);
        }
      }
      for (const t of translations) {
        merged.set(t.id, t.translatedText);
      }
      session.lastPageText = {
        ...session.lastPageText,
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch,
        translations: [...merged].map(([id, translatedText]) => ({ id, translatedText }))
      };
    }
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({
        type: 'sync-page-translation',
        pageNumber,
        translations,
        streaming,
        progress,
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch
      });
    }
  }

  syncBibliography(uri: string, bibliography: SessionBibliography): void {
    const session = this.sessionStore.get(uri);
    if (!session) return;
    session.lastBibliography = bibliography;
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({
        type: 'sync-bibliography',
        bibliography
      });
    }
  }


  showLoading(message: string): void {
    this.postMessage({ type: 'loading', message });
  }

  showError(message: string): void {
    this.postMessage({ type: 'error', message });
  }

  clear(): void {
    this.postMessage({ type: 'clear' });
  }

  syncSettingsState(): void {
    const journalCfg = this.configService.getJournalConfig();
    this.postMessage({
      type: 'init-state',
      glossary: this.glossaryService.getAll(),
      history: this.historyService.getAll(),
      engines: this.configService.getEngineStatuses(),
      priority: this.configService.getTranslationConfig().priority,
      engineConfigs: this.configService.getEngineConfigs(),
      journalEnabled: journalCfg.enabled,
      journalSource: { type: journalCfg.source },
      sidePanelAutoOpen: this.configService.getSidePanelConfig().autoOpen,
      cacheMaxSize: this.configService.getCacheConfig().maxSize,
      cacheSize: this.translationService.getCacheSize(),
      layoutConfig: this.configService.getLayoutConfig(),
      mineruConfig: this.configService.getMineruConfig(),
      targetLanguage: this.targetLanguage,
      languageEpoch: this.languageEpoch,
      breadcrumbsEnabled: this.getBreadcrumbsEnabled(),
      ...this.getUiLanguageState()
    });
  }

  sendInitState(): void {
    this.syncSettingsState();
    this.syncDocumentState(this.sessionStore.getActivePdf());
  }

  syncGlossary(): void {
    this.postMessage({
      type: 'glossary-sync',
      terms: this.glossaryService.getAll()
    });
  }

  syncHistory(): void {
    this.postMessage({
      type: 'history-sync',
      history: this.historyService.getAll()
    });
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private async handleTestEngine(engineName: string, tempConfig?: Record<string, string>): Promise<void> {
    const startedAt = Date.now();
    try {
      const result = await this.translationService.translateWithEngine(
        engineName,
        'test sentence',
        tempConfig,
        this.targetLanguage
      );
      this.postMessage({
        type: 'engine-test-result',
        engineName,
        profileId: tempConfig?.profileId,
        success: true,
        message: '',
        translatedText: result,
        elapsedMs: Date.now() - startedAt
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 请求地址与处置建议来自引擎的结构化错误，直接透传给设置页
      const requestUrl = (err as { requestUrl?: string })?.requestUrl;
      const hint = (err as { hint?: string })?.hint;
      const status = (err as { status?: number })?.status;

      // 翻译失败且判像是模型名的问题时，主动去拉一次真实模型列表。
      // 模型 ID 带大小写、版本号、中转前缀（zai-org/GLM-5.3-Flash），
      // 让用户照文档手抄必错；这里直接把可用名字端到设置页上。
      const availableModels = await this.fetchModelsForModelError(engineName, status, msg, tempConfig);

      this.postMessage({
        type: 'engine-test-result',
        engineName,
        profileId: tempConfig?.profileId,
        success: false,
        message: msg,
        hint,
        requestUrl,
        elapsedMs: Date.now() - startedAt,
        availableModels: availableModels.length > 0 ? availableModels : undefined,
        modelListHint: availableModels.length > 0
          ? `模型名可能不对，该服务当前可用 ${availableModels.length} 个模型，点一下即可填入`
          : undefined
      });
    }
  }

  /**
   * 翻译报错后补一次模型列表。只在这条错误确实指向模型名时发起，
   * 避免用户配错地址时又白等一次 20s 的 /models 请求。
   */
  private async fetchModelsForModelError(
    engineName: string,
    status: number | undefined,
    detail: string | undefined,
    tempConfig?: Record<string, string>
  ): Promise<string[]> {
    try {
      const engine = getEngines().find((e) => e.name === engineName);
      if (!engine?.diagnose || !engine.isModelNameError?.(status, detail)) {
        return [];
      }
      const rawTimeout = tempConfig?.timeoutMs;
      const timeoutMs = rawTimeout !== undefined && rawTimeout !== '' && Number.isFinite(Number(rawTimeout))
        ? Math.min(Number(rawTimeout), 20000)
        : 20000;
      const result = await engine.diagnose(tempConfig?.baseUrl, tempConfig?.apiKey, timeoutMs);
      return result.ok ? result.models ?? [] : [];
    } catch {
      return [];
    }
  }

  private async handleListEngineModels(engineName: string, tempConfig?: Record<string, string>): Promise<void> {
    const engine = getEngines().find((e) => e.name === engineName);
    if (!engine?.diagnose) {
      this.postMessage({
        type: 'engine-models',
        engineName,
        ok: false,
        models: [],
        message: '该引擎不支持拉取模型列表'
      });
      return;
    }
    const rawTimeout = tempConfig?.timeoutMs;
    const timeoutMs = rawTimeout !== undefined && rawTimeout !== '' && Number.isFinite(Number(rawTimeout))
      ? Number(rawTimeout)
      : undefined;
    const result = await engine.diagnose(tempConfig?.baseUrl, tempConfig?.apiKey, timeoutMs);
    this.postMessage({
      type: 'engine-models',
      engineName,
      profileId: tempConfig?.profileId,
      ok: result.ok,
      models: result.models ?? [],
      message: result.message,
      hint: result.hint,
      requestUrl: result.requestUrl
    });
  }

  private async handleExport(format: 'markdown' | 'bilingual'): Promise<void> {
    const history = this.historyService.getAll();
    if (history.length === 0) {
      vscode.window.showInformationMessage('没有可导出的翻译记录');
      return;
    }

    let content: string;
    if (format === 'markdown') {
      content = history.map(h =>
        `**原文** — ${h.engine}\n\n> ${h.original}\n\n${h.translated}\n\n---\n`
      ).join('\n');
    } else {
      content = history.map(h =>
        `${h.original}\n${h.translated}\n\n`
      ).join('');
    }

    const doc = await vscode.workspace.openTextDocument({
      content,
      language: format === 'markdown' ? 'markdown' : 'plaintext'
    });
    await vscode.window.showTextDocument(doc);
  }

  private async handleImportGlossary(defaultCategory?: string): Promise<void> {
    let category = defaultCategory;
    if (!category) {
      const selected = await vscode.window.showQuickPick(
        ['计算机与人工智能', '生物医学', '化学', '物理学', '通用学术', '其他'],
        {
          placeHolder: '选择导入术语的默认学科分类'
        }
      );
      if (!selected) {
        return; // Cancelled
      }
      category = selected;
    }

    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: '选择数据表文件',
      filters: {
        '数据表文件 (*.csv, *.txt, *.tsv, *.json)': ['csv', 'txt', 'tsv', 'json']
      }
    });

    if (uris && uris.length > 0) {
      try {
        const count = await this.glossaryService.importFromFile(uris[0].fsPath, category, this.targetLanguage);
        this.syncGlossary();
        vscode.window.showInformationMessage(`成功导入 ${count} 条术语到分类「${category}」！`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`导入失败: ${msg}`);
      }
    }
  }

  private async ensureLayoutEndpointStarted(): Promise<void> {
    if (this.layoutTerminal) {
      this.layoutTerminal.show(true);
      return;
    }
    const scriptUri = vscode.Uri.joinPath(this.context.extensionUri, 'scripts', 'start_layout_endpoint.sh');
    const scriptPath = scriptUri.fsPath;
    const normalizedPath = scriptPath.replace(/\\/g, '/');
    const workspaceCwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const terminal = vscode.window.createTerminal({
      name: '春蝉版面服务',
      cwd: workspaceCwd
    });
    this.layoutTerminal = terminal;
    terminal.show(true);
    terminal.sendText(`bash "${normalizedPath}"`, true);
    vscode.window.showInformationMessage('已启动本地版面服务。首次安装依赖可能需要几分钟。');
  }

  private stopLayoutEndpoint(): void {
    if (!this.layoutTerminal) return;
    this.layoutTerminal.dispose();
    this.layoutTerminal = undefined;
    vscode.window.showInformationMessage('已停止本地版面服务。');
  }

  public async handlePdfPagesTextResult(
    uri: string,
    paragraphs: Array<{ id: string; text: string; page: number }>,
    requestId: number
  ): Promise<void> {
    const pending = this.sessionStore.get(uri);
    if (!isExportRequestValid(pending, requestId)) return;

    const expectedRequestId = requestId;
    const { untranslatedPolicy, format, targetLanguage } = pending.exportConfig;
    const session: DocumentSession = pending;
    session.exportConfig = null;

    const isStillValid = () =>
      this.sessionStore.get(uri) === session &&
      session.exportRequestId === expectedRequestId;

    const isDisplayedTask = () =>
      this.displayedExportTask !== null &&
      this.displayedExportTask.uri === uri &&
      this.displayedExportTask.requestId === expectedRequestId;

    const clearDisplayedTask = () => {
      if (isDisplayedTask()) {
        this.displayedExportTask = null;
      }
    };

    const resetDisplayedProgress = () => {
      if (isDisplayedTask()) {
        this.displayedExportTask = null;
        if (this.panel) {
          this.panel.webview.html = this.getHtml(this.panel.webview);
        }
      }
    };

    const postProgress = (
      current: number,
      total: number,
      stage: 'extracting' | 'translating' | 'compiling',
      pageNumber?: number
    ) => {
      if (!isStillValid() || !this.sessionStore.isActive(uri)) return;
      if (expectedRequestId !== null) {
        this.displayedExportTask = { uri, requestId: expectedRequestId };
      }
      this.postMessage({
        type: 'export-progress',
        current,
        total,
        stage,
        pageNumber
      });
    };

    try {
      const total = paragraphs.length;
      if (total === 0) {
        resetDisplayedProgress();
        return;
      }

      postProgress(0, total, 'translating');

      const compiledParagraphs: Array<{ original: string; translated: string; page: number }> = [];

      for (let i = 0; i < paragraphs.length; i++) {
        if (!isStillValid()) {
          return;
        }
        const para = paragraphs[i];
        let translatedText = '';

        if (para.text.trim()) {
          const cached = this.translationService.getCachedTranslation(para.text, targetLanguage);
          if (cached) {
            translatedText = cached;
          } else if (untranslatedPolicy === 'translate') {
            try {
              const res = await this.translationService.translate(para.text, targetLanguage);
              if (!isStillValid()) {
                return;
              }
              translatedText = res.text;
              if (!res.cached) {
                await new Promise(resolve => setTimeout(resolve, 200));
              }
            } catch (err) {
              console.error(`Export translation error for: ${para.text}`, err);
            }
          }
        }

        if (!isStillValid()) {
          return;
        }

        compiledParagraphs.push({
          original: para.text,
          translated: translatedText,
          page: para.page
        });

        postProgress(i + 1, total, 'translating', para.page);
      }

      if (!isStillValid()) {
        return;
      }
      postProgress(total, total, 'compiling');

      let content = '';
      let lastPage = -1;
      for (const para of compiledParagraphs) {
        if (para.page !== lastPage) {
          lastPage = para.page;
          content += `\n\n<!-- Page ${lastPage} -->\n\n`;
        }

        const orig = para.original.trim();
        const trans = para.translated.trim();

        if (!orig) continue;

        if (format === 'bilingual') {
          if (trans) {
            content += `${orig}\n\n${trans}\n\n`;
          } else {
            content += `${orig}\n\n`;
          }
        } else if (format === 'chinese') {
          if (trans) {
            const hashMatch = orig.match(/^(#+)\s+/);
            if (hashMatch) {
              const hashes = hashMatch[1];
              const cleanTrans = trans.replace(/^#+\s+/, '');
              content += `${hashes} ${cleanTrans}\n\n`;
            } else {
              content += `${trans}\n\n`;
            }
          } else {
            content += `${orig}\n\n`;
          }
        } else { // 'markdown' (Bilingual with quotes)
          if (trans) {
            content += `**原文**:\n> ${orig.replace(/\n/g, '\n> ')}\n\n**译文**:\n${trans}\n\n---\n\n`;
          } else {
            content += `**原文**:\n> ${orig.replace(/\n/g, '\n> ')}\n\n`;
          }
        }
      }

      if (!isStillValid()) {
        return;
      }

      const trimmedContent = content.trim();
      clearDisplayedTask();

      if (!this.sessionStore.isActive(uri)) {
        session.pendingExport = { requestId: expectedRequestId, content: trimmedContent };
        return;
      }

      await this.openExportedContent(uri, session, expectedRequestId, trimmedContent);
    } catch (err) {
      console.error('Export failed:', err);
      resetDisplayedProgress();
    } finally {
      clearDisplayedTask();
      if (session.exportRequestId === expectedRequestId) {
        session.exportRequestId = null;
        session.exportConfig = null;
      }
    }
  }

  private async handleAiExplain(text: string, snapshot: LanguageSnapshot): Promise<AiExplainPayload> {
    let llmError: unknown;
    try {
      const glossary = this.glossaryService.getMatchingTerms(text, snapshot.targetLanguage);
      const prompt = buildExplainSystemPrompt(glossary, snapshot.targetLanguage);
      const explainProfileId = this.configService.getTranslationConfig().openai.explainProfileId;
      const raw = await this.translationService.completeWithLlm(
        prompt,
        text,
        explainProfileId ? { profileId: explainProfileId } : undefined
      );
      if (!this.isLanguageSnapshotCurrent(snapshot)) {
        throw new Error('目标语言已切换');
      }
      if (raw) {
        const parsed = parseExplainOutput(raw);
        if (parsed.translation || parsed.explanation) return parsed;
      }
    } catch (err) {
      llmError = err;
    }

    if (!this.isLanguageSnapshotCurrent(snapshot)) {
      throw new Error('目标语言已切换');
    }

    // 无可用大模型或调用失败：降级到机器翻译，只给译文，并单独给出提示。
    // 降级翻译使用同一语言快照，避免中途切换语言造成混语。
    try {
      const transResult = await this.translationService.translate(text, snapshot.targetLanguage);
      if (!this.isLanguageSnapshotCurrent(snapshot)) {
        throw new Error('目标语言已切换');
      }
      if (llmError) {
        const detail = llmError instanceof Error ? llmError.message : String(llmError);
        return {
          translation: transResult.text,
          notice: `大模型调用失败（${detail}），请检查 Base URL、API Key 与网络/代理设置。已降级为机器翻译。`,
          noticeCode: 'llm-failed',
          noticeDetail: detail
        };
      }
      return {
        translation: transResult.text,
        notice: '未配置大模型接口，仅提供机器翻译。在设置中配置 OpenAI 兼容接口后可获得学术释义。',
        noticeCode: 'no-llm'
      };
    } catch (transErr) {
      if (!this.isLanguageSnapshotCurrent(snapshot)) {
        throw new Error('目标语言已切换');
      }
      const detail = transErr instanceof Error ? transErr.message : String(transErr);
      if (llmError) throw llmError;
      const err = new Error('未配置大模型接口，且机器翻译不可用: ' + detail) as Error & {
        userErrorCode?: 'no-llm-and-mt';
        userErrorDetail?: string;
      };
      err.userErrorCode = 'no-llm-and-mt';
      err.userErrorDetail = detail;
      throw err;
    }
  }


  private getHtml(webview: vscode.Webview): string {
    const panelJsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'panel.js')
    );
    const panelCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'panel.css')
    );
    const nonce = getNonce();

    return /* html */ `<!DOCTYPE html>
<html lang="${this.configService.getResolvedUiLanguage()}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
             style-src ${webview.cspSource} 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net;
             font-src https://fonts.gstatic.com https://cdn.jsdelivr.net;
             img-src ${webview.cspSource} blob: data: https:;
             script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="${panelCssUri}">
  <!--
    KaTeX 与 Inter 都用 media="print" + load 事件切成 all 的方式加载：
    <link rel="stylesheet"> 会阻塞首次渲染，而 webview 里这两个请求常常要
    1–3 秒（国内访问 Google Fonts 更久）。media="print" 让浏览器判定为不渲染
    的样式表从而不阻塞，加载完成后再切回 all；失败就保持 media="print"，
    公式退化成普通文本而不是白屏。
  -->
  <link id="katex-link" rel="stylesheet" media="print"
        href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css">
  <link id="font-link" rel="stylesheet" media="print"
        href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&amp;family=Noto+Serif+SC:wght@400;500&amp;display=swap">
  <title>${this.configService.getResolvedUiLanguage() === 'en' ? 'ChunZen Panel' : '春蝉面板'}</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}">
    // 同 PdfEditorProvider：media="print" 不阻塞首帧，下载完再切 all。
    ['katex-link', 'font-link'].forEach(function (id) {
      var link = document.getElementById(id);
      if (!link) return;
      // 缓存命中时 load 可能已错过；link.sheet 非 null 表示已解析完成。
      var done = false;
      var flip = function () { if (!done) { done = true; link.media = 'all'; } };
      if (link.sheet) { flip(); return; }
      link.addEventListener('load', flip);
    });
  </script>
  <script nonce="${nonce}" src="${panelJsUri}"></script>
</body>
</html>`;
  }
}
