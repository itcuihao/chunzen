import { CloudCoordinator } from './cloudCoordinator';
import { randomUUID } from 'node:crypto';
import { buildAiHandoffPrompt } from '../services/aiHandoffService';
import { detectLocalOllama } from '../services/ollamaService';
import { buildSidecarPath, parseSidecar, serializeSidecar } from '../services/sidecarService';
import { pingZoteroLocal, saveItemToZotero } from '../services/zoteroBridgeService';
import { open, lstat, unlink, stat, readFile, writeFile, mkdir, rename } from 'fs/promises';
import * as path from 'path';
import { MAX_RETRACTION_CSV_BYTES, RetractionWatchService, buildRetractionWatchIndexFromCsv, type RetractionIndexSnapshot } from '../services/retractionWatchService';
import { TopicWatchService } from '../services/topicWatchService';
import { TopicTrackerService } from '../services/topicTrackerService';
import { buildAnnotatedPdfFileName, exportAnnotatedPdf, PdfExportEncryptedError, type HighlightQuadMap } from '../services/pdfAnnotateExportService';
import type { SelectionHighlight } from '../types/models';
import { createTranslator } from '../webviews/sidePanel/i18n/dictionary';
import { parseExportRange } from '../services/exportPageRange';
import { buildExportFileName, compileHighlightsOnlyMarkdown, compilePaperMarkdown, toUntitledPath } from '../services/markdownExportService';
import { track, trackEngineSuccess, trackPanelEvent } from '../telemetry';
import * as vscode from 'vscode';
import {
  hasTriageState,
  type ExtToPanelMessage,
  type PanelToExtMessage,
  type PaperActionMessage,
  type PdfPagesTextResultMessage,
  type TopicSearchResultMessage,
  type TranslateParagraphMessage,
  type SyncPageTranslationMessage
} from '../types/messages';
import {
  CitationDocumentState,
  CitationWork,
  JournalInfo,
  PaperSkimSource,
  TriageCaption,
  TriageDecision,
} from '../types/models';
import { getNonce } from '../utils/nonce';
import { TranslationService } from '../services/translationService';
import { GlossaryService } from '../services/glossaryService';
import { HistoryService } from '../services/historyService';
import { ConfigService } from '../services/configService';
import { HighlightService } from '../services/highlightService';
import { LayoutConfig, UiLanguage, ResolvedUiLanguage } from '../types/config';
import { normalizeUiLanguage } from '../services/uiLanguage';
import { normalizeLayoutProfileId, type LayoutProfileId, type ResolvedLayoutProfileId } from '../webviews/pdfViewer/layoutProfiles';
import { MineruCoordinator } from './mineruCoordinator';
import { buildExplainSystemPrompt, parseExplainOutput } from '../services/engines/llmPrompt';
import { getEngines } from '../services/engines/registry';
import { CitationService } from '../services/citationService';
import { buildReferenceEntries, indexLocalBibliography, sanitizeHttpsPdfUrl } from '../services/citationHelpers';
import { DoiExtractor } from '../services/doiExtractor';
import { redactSensitiveText } from '../utils/fetch';
import {
  normalizeTargetLanguage,
  type TargetLanguage
} from '../services/engines/targetLanguages';
import type {
  FigurePreviewRequest,
  FigurePreviewResult,
  AiExplainResultMessage,
  TargetLanguageResultMessage,
  TriageCaptionTranslationState,
  TriageOperationResultMessage,
  TriageScanResultMessage,
  TriageScanStateMessage,
  TriageStateMessage,
  TriageUpdateMessage,
  TriageTranslateCaptionMessage,
  TriageGenerateMessage,
  TriageJumpCaptionRequestMessage,
  TriageRescanRequestMessage,
  UiLanguageResultMessage,
} from '../types/messages';
import {
  type DocumentSession,
  DocumentSessionStore,
  isExportRequestValid,
  resolveExportTranslation,
  mergePageTextWithPreservedTranslations,
  SessionBibliography,
  SessionPageText,
} from '../services/documentSessionStore';
import { PaperTriageService, type TriageIdentity } from '../services/paperTriageService';
import {
  buildSkimRequest,
  normalizeTriageComment,
  parseSkimResponse,
} from '../services/paperTriageExtractor';

type AiExplainPayload = Pick<
  AiExplainResultMessage,
  'translation' | 'explanation' | 'notice' | 'noticeCode' | 'noticeDetail'
>;
export interface LanguageSnapshot {
  targetLanguage: TargetLanguage;
  languageEpoch: number;
}

function parseLocalReferenceJson(raw: string): {
  title?: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
} | null {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const title = typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : undefined;
    const authors = Array.isArray(parsed.authors)
      ? parsed.authors.filter((a: unknown): a is string => typeof a === 'string' && a.trim().length > 0).map((a: string) => a.trim())
      : undefined;
    let year: number | undefined;
    if (typeof parsed.year === 'number' && Number.isFinite(parsed.year)) year = Math.round(parsed.year);
    else if (typeof parsed.year === 'string' && /^\d{4}$/.test(parsed.year.trim())) year = Number(parsed.year.trim());
    const venue = typeof parsed.venue === 'string' && parsed.venue.trim() ? parsed.venue.trim() : undefined;
    const doi = typeof parsed.doi === 'string' && parsed.doi.trim() ? parsed.doi.trim() : undefined;
    const arxivId = typeof parsed.arxivId === 'string' && parsed.arxivId.trim() ? parsed.arxivId.trim() : undefined;
    if (!title && !authors && !year && !venue && !doi && !arxivId) return null;
    return { title, authors, year, venue, doi, arxivId };
  } catch {
    return null;
  }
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
  private paperTriageService: PaperTriageService;
  private triageSkimCoordinator = new Map<string, number>();
  private layoutTerminal: vscode.Terminal | undefined;
  private cloud: CloudCoordinator;
  private mineru: MineruCoordinator;

  public onTranslateParagraphRequested?: (msg: TranslateParagraphMessage) => Promise<void>;
  public onTranslatePageRequested?: (pageNumber: number, paragraphs: Array<{ id: string; text: string }>, pdfUri?: string) => Promise<void>;
  public onGetPdfHighlightQuadsRequested?: (uri: string, requestId: number, highlights: SelectionHighlight[]) => Promise<HighlightQuadMap>;
  public onGetPdfPagesTextRequested?: (pdfUri: string, requestId: number, scope: 'read' | 'all' | 'custom', customRange?: string, pagesOnly?: boolean) => Thenable<boolean>;
  public onRefreshPageTextRequested?: () => Promise<void>;
  public onPanelHoverRequested?: (id?: string, scroll?: boolean, sentenceIndex?: number) => Promise<void>;
  public onLayoutConfigChanged?: (layoutConfig: LayoutConfig) => Promise<void> | void;
  public onLayoutProfileRequested?: (profile: LayoutProfileId) => void;
  public onJumpToPageRequested?: (request: { pageNumber: number; citationKey?: string; citationText?: string }) => void;
  public onFigurePreviewRequested?: (request: FigurePreviewRequest) => Promise<FigurePreviewResult>;
  public onFindAndJumpToCaptionRequested?: (query: string) => void;
  /** 目标语言有效值变更时通知 PDF 侧：失效旧页任务并清空所有 viewer 页缓存 */
  public onTargetLanguageChanged?: (snapshot: LanguageSnapshot) => void;
  /** 引文状态变化时同步给对应 PDF 阅读器（Inline Citation Popover 使用） */
  public onCitationStateChanged?: (uri: string, state: CitationDocumentState | null) => void;
  /** 用户点击扩展扫描时通知 PDF 侧重新扫描全部页面 */
  public onExtendBibliographyScanRequested?: () => void;
  /** LLM 解析本地条目结果同步给 PDF 阅读器 Popover */
  public onCitationLlmResult?: (
    uri: string,
    result: { ok: boolean; key: string; index?: number; error?: string; errorCode?: 'no-llm' | 'llm-failed' }
  ) => void;
  /** 高亮变化时同步给对应 PDF 阅读器（左侧精读原文模式共用同一份划线/想法数据） */
  public onHighlightsSynced?: (uri: string, highlights: SelectionHighlight[]) => void;
  /** 点击图例卡片时向对应 PDF 阅读器发送定向高亮跳转 */
  public onTriageJumpCaptionRequested?: (
    uri: string,
    payload: {
      scanId: string;
      captionId: string;
      pageNumber: number;
      label: string;
      normalizedPrefix: string;
      occurrence: number;
      bbox?: { x: number; y: number; width: number; height: number };
    }
  ) => boolean;
  /** 重试全篇图表扫描 */
  public onTriageRescanRequested?: (uri: string) => void;

  private targetLanguage: TargetLanguage;
  private languageEpoch = 0;
  private displayedExportTask: { uri: string; requestId: number } | null = null;
  private exportRequestSeq = 0;
  private retractionWatchService = new RetractionWatchService();
  private retractionIndexLoadPromise: Promise<void> | null = null;
  private importingRetractionIndex = false;
  private readonly topicWatches: TopicWatchService;
  private topicSearchSequence = 0;
  private lastTopicSearch?: TopicSearchResultMessage;
  private static readonly RETRACTION_INDEX_FILE = 'retraction-watch-index.json';

  constructor(
    context: vscode.ExtensionContext,
    translationService: TranslationService,
    glossaryService: GlossaryService,
    historyService: HistoryService,
    configService: ConfigService,
    sessionStore: DocumentSessionStore = new DocumentSessionStore(),
    paperTriageService?: PaperTriageService,
    topicWatches?: TopicWatchService
  ) {
    this.topicWatches = topicWatches ?? new TopicWatchService(context.globalState);
    if (!topicWatches) this.topicWatches.onDidChange = () => this.syncTopicWatches();
    this.context = context;
    this.translationService = translationService;
    this.glossaryService = glossaryService;
    this.historyService = historyService;
    this.configService = configService;
    this.sessionStore = sessionStore;
    this.paperTriageService = paperTriageService ?? new PaperTriageService(context.globalState);
    this.targetLanguage = configService.getTranslationConfig().targetLanguage;
    this.highlightService = new HighlightService(context);
    this.cloud = new CloudCoordinator(configService, sessionStore, msg => this.postMessage(msg),
      (...args) => this.onGetPdfPagesTextRequested?.(...args), () => this.targetLanguage, context.globalState);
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
          pageImageDataUrl: pageText.pageImageDataUrl,
          pageWidth: pageText.pageWidth,
          pageHeight: pageText.pageHeight,
          translations: undefined,
          targetLanguage: this.targetLanguage,
          languageEpoch: this.languageEpoch
        });
      }
      this.syncTriageState();
    }
  }

  setActivePdf(uri?: vscode.Uri | string): void {
    const uriStr = typeof uri === 'string' ? (uri || undefined) : uri?.toString();
    const prevUri = this.sessionStore.getActivePdf();
    if (prevUri !== uriStr) {
      if (this.displayedExportTask !== null && this.displayedExportTask.uri !== uriStr) {
        this.displayedExportTask = null;
      }

      this.sessionStore.setActivePdf(uriStr);
      const session = uriStr ? this.sessionStore.getOrCreate(uriStr) : undefined;
      this.syncDocumentState(uriStr);

      if (uriStr && session && session.pendingExport !== null) {
        const pending = session.pendingExport;
        session.pendingExport = null;
        if (session.lastExportRequestId === pending.requestId) {
          void this.openExportedContent(uriStr, session, pending.requestId, pending.content, pending.fileName);
        }
      }
    }
  }

  private async openExportedContent(
    uri: string,
    session: ReturnType<DocumentSessionStore['getOrCreate']>,
    requestId: number,
    content: string,
    fileName: string
  ): Promise<boolean> {
    const current = () => this.sessionStore.get(uri) === session && session.lastExportRequestId === requestId;
    const canOpen = () => {
      if (!current()) return false;
      if (this.sessionStore.isActive(uri)) return true;
      session.pendingExport = { requestId, content, fileName };
      return false;
    };
    try {
      let doc: vscode.TextDocument;
      let needsInsert = true;
      try {
        // Never append to a previous unsaved export.
        let target = vscode.Uri.from({ scheme: 'untitled', path: toUntitledPath(fileName) });
        for (let n = 2; vscode.workspace.textDocuments.some(d => d.uri.toString() === target.toString()); n++) {
          target = target.with({ path: toUntitledPath(fileName, n) });
        }
        doc = await vscode.workspace.openTextDocument(target);
      } catch {
        if (!canOpen()) return false;
        doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
        needsInsert = false;
      }
      if (!canOpen()) return false;
      if (needsInsert) {
        if (doc.isDirty || doc.getText()) throw new Error('Export destination is in use');
        const edit = new vscode.WorkspaceEdit();
        edit.insert(doc.uri, new vscode.Position(0, 0), content);
        if (!await vscode.workspace.applyEdit(edit)) throw new Error('Markdown insertion failed');
        if (!canOpen()) return false;
      }
      await vscode.window.showTextDocument(doc, { preview: false });
      return true;
    } catch (err) {
      console.error('Failed to open exported document:', err);
      if (current()) {
        session.pendingExport = null;
        vscode.window.showWarningMessage(createTranslator(this.configService.getResolvedUiLanguage())('export.failed'));
      }
      return false;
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

  /** Viewer 明确报告文档身份解析完成（有/无指纹） */
  setTriageIdentityResolved(uri: string, fingerprint?: string): void {
    const session = this.sessionStore.getOrCreate(uri);
    const fp = fingerprint?.trim() || undefined;
    session.triageIdentityResolved = true;
    if (fp) {
      session.fingerprint = fp;
      if (this.sessionStore.isActive(uri)) {
        this.syncHighlights(uri);
      }
    }
    void this.resolveTriageIdentity(uri, session, fp);
  }

  private async resolveTriageIdentity(
    uri: string,
    session: DocumentSession,
    fp: string | undefined
  ): Promise<void> {
    if (fp) {
      const result = await this.paperTriageService.resolveFingerprint(uri, fp);
      if (this.sessionStore.get(uri) !== session) return;
      if (result.record) session.triageRecord = result.record;
      else session.triageRecord = this.paperTriageService.get(uri, fp) ?? null;
    } else {
      session.triageRecord = this.paperTriageService.get(uri) ?? null;
    }

    const pending = session.triagePendingPatch;
    session.triagePendingPatch = null;
    if (pending && (('decision' in pending) || ('comment' in pending))) {
      const patch: { decision?: TriageDecision | null; comment?: string } = {};
      if ('decision' in pending) patch.decision = pending.decision;
      if ('comment' in pending) patch.comment = pending.comment;
      const saved = await this.paperTriageService.updateTriage({ pdfUri: uri, fingerprint: fp }, patch);
      if (this.sessionStore.get(uri) !== session) return;
      if (saved.record) session.triageRecord = saved.record;
      if (!saved.ok && this.sessionStore.isActive(uri)) {
        this.postMessage({
          type: 'triage-operation-result',
          pdfUri: uri,
          operation: 'update',
          ok: false,
          errorCode: 'save-failed',
          record: session.triageRecord ?? undefined,
        });
      }
    }
    if (this.sessionStore.isActive(uri)) {
      this.syncTriageState(uri);
    }
  }

  updateTriageScanState(uri: string, msg: TriageScanStateMessage): void {
    const session = this.sessionStore.getOrCreate(uri);
    const prevScanId = session.triageScan?.scanId;
    if (prevScanId !== msg.scanId) {
      session.triageCaptions = [];
      session.triageSkimSource = null;
      session.triageCaptionRuns = {};
      session.triageCaptionTranslations = {};
      session.triageCaptionRunId += 1;
    }
    session.triageScan = {
      scanId: msg.scanId,
      status: msg.status,
      scannedPages: msg.scannedPages,
      totalPages: msg.totalPages,
      failedPages: [...msg.failedPages],
    };
    if (this.sessionStore.isActive(uri)) {
      this.syncTriageState(uri);
    }
  }

  updateTriageScanResult(uri: string, msg: TriageScanResultMessage): void {
    const session = this.sessionStore.getOrCreate(uri);
    if (session.triageScan && session.triageScan.scanId !== msg.scanId) {
      return;
    }
    const prevScanId = session.triageScan?.scanId;
    if (prevScanId && prevScanId !== msg.scanId) {
      session.triageCaptionRuns = {};
      session.triageCaptionTranslations = {};
      session.triageCaptionRunId += 1;
    }
    session.triageScan = {
      scanId: msg.scanId,
      status: msg.status,
      scannedPages: msg.scannedPages,
      totalPages: msg.totalPages,
      failedPages: [...msg.failedPages],
    };
    session.triageCaptions = msg.captions;
    session.triageSkimSource = msg.skimSource;
    if (this.sessionStore.isActive(uri)) {
      this.syncTriageState(uri);
    }
  }

  syncTriageState(uri?: string): void {
    const activeUri = this.sessionStore.getActivePdf();
    const targetUri = uri ?? activeUri;
    if (uri && activeUri && uri !== activeUri) return;
    const session = targetUri ? this.sessionStore.get(targetUri) : undefined;
    const snapshot = this.getLanguageSnapshot();
    const msg: TriageStateMessage = {
      type: 'triage-state',
      pdfUri: targetUri ?? '',
      identityResolved: session?.triageIdentityResolved ?? false,
      ...(session?.fingerprint ? { fingerprint: session.fingerprint } : {}),
      scan: session?.triageScan ?? null,
      captions: session?.triageCaptions ?? [],
      record: session?.triageRecord ?? null,
      captionTranslations: session?.triageCaptionTranslations ?? {},
      generating: session?.triageGenerating ?? false,
      targetLanguage: snapshot.targetLanguage,
      languageEpoch: snapshot.languageEpoch,
    };
    this.postMessage(msg);
  }

  private triageIdentityFor(uri: string, session: DocumentSession): TriageIdentity {
    return {
      pdfUri: uri,
      fingerprint: session.triageIdentityResolved ? session.fingerprint : undefined,
    };
  }

  private async handleTriageUpdate(msg: TriageUpdateMessage): Promise<void> {
    const active = this.sessionStore.getActivePdf();
    const session = this.sessionStore.get(msg.pdfUri);
    if (!active || active !== msg.pdfUri || !session) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'update',
        ok: false,
        errorCode: 'stale',
      });
      return;
    }
    if (msg.fieldSeq?.decision !== undefined) {
      if (msg.fieldSeq.decision <= session.triageFieldSeq.decision) return;
      session.triageFieldSeq.decision = msg.fieldSeq.decision;
    }
    if (msg.fieldSeq?.comment !== undefined) {
      if (msg.fieldSeq.comment <= session.triageFieldSeq.comment) return;
      session.triageFieldSeq.comment = msg.fieldSeq.comment;
    }

    const patch: { decision?: TriageDecision | null; comment?: string } = {};
    if ('decision' in msg.patch) patch.decision = msg.patch.decision ?? null;
    if ('comment' in msg.patch) patch.comment = normalizeTriageComment(msg.patch.comment ?? '');

    if (!session.triageIdentityResolved) {
      const pending = session.triagePendingPatch || {};
      if ('decision' in patch && (msg.fieldSeq?.decision === undefined || msg.fieldSeq.decision >= (pending.decisionSeq ?? 0))) {
        pending.decision = patch.decision;
        pending.decisionSeq = msg.fieldSeq?.decision;
      }
      if ('comment' in patch && (msg.fieldSeq?.comment === undefined || msg.fieldSeq.comment >= (pending.commentSeq ?? 0))) {
        pending.comment = patch.comment;
        pending.commentSeq = msg.fieldSeq?.comment;
      }
      session.triagePendingPatch = pending;
      const base = session.triageRecord ?? {
        pdfUri: msg.pdfUri,
        decision: null,
        comment: '',
        skims: {},
        updatedAt: Date.now(),
      };
      session.triageRecord = {
        ...base,
        ...('decision' in patch ? { decision: patch.decision ?? null, decisionExplicit: true } : {}),
        ...('comment' in patch ? { comment: patch.comment ?? '', commentExplicit: true } : {}),
        updatedAt: Date.now(),
      };
      if (this.sessionStore.isActive(msg.pdfUri)) {
        this.syncTriageState(msg.pdfUri);
      }
      return;
    }

    const saved = await this.paperTriageService.updateTriage(
      this.triageIdentityFor(msg.pdfUri, session),
      patch
    );
    if (this.sessionStore.get(msg.pdfUri) !== session) return;
    if (saved.record) session.triageRecord = saved.record;
    if (!this.sessionStore.isActive(msg.pdfUri)) return;
    this.syncTriageState(msg.pdfUri);
    this.postMessage({
      type: 'triage-operation-result',
      pdfUri: msg.pdfUri,
      requestId: msg.requestId,
      operation: 'update',
      ok: saved.ok,
      ...(saved.ok ? {} : { errorCode: 'save-failed' as const }),
      record: session.triageRecord ?? undefined,
    });
  }

  private async handleTriageTranslateCaption(msg: TriageTranslateCaptionMessage): Promise<void> {
    const active = this.sessionStore.getActivePdf();
    const session = this.sessionStore.get(msg.pdfUri);
    if (!active || active !== msg.pdfUri || !session) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'translate-caption',
        ok: false,
        errorCode: 'stale',
        captionId: msg.captionId,
      });
      return;
    }
    if (!session.triageScan || session.triageScan.scanId !== msg.scanId) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'translate-caption',
        ok: false,
        errorCode: 'stale',
        captionId: msg.captionId,
      });
      return;
    }
    const caption = session.triageCaptions.find(c => c.id === msg.captionId);
    if (!caption) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'translate-caption',
        ok: false,
        errorCode: 'not-found',
        captionId: msg.captionId,
      });
      return;
    }

    const snapshot = this.getLanguageSnapshot();
    const runId = this.sessionStore.nextTriageCaptionRunId(msg.pdfUri, msg.captionId);
    const setState = (state: TriageCaptionTranslationState) => {
      session.triageCaptionTranslations = {
        ...session.triageCaptionTranslations,
        [msg.captionId]: state,
      };
    };
    setState({ status: 'loading', targetLanguage: snapshot.targetLanguage, languageEpoch: snapshot.languageEpoch });
    if (this.sessionStore.isActive(msg.pdfUri)) this.syncTriageState(msg.pdfUri);

    const isValid = () =>
      this.sessionStore.get(msg.pdfUri) === session &&
      session.triageScan?.scanId === msg.scanId &&
      this.sessionStore.isCurrentTriageCaptionRun(msg.pdfUri, msg.captionId, runId) &&
      this.isLanguageSnapshotCurrent(snapshot);

    try {
      const result = await this.translationService.translate(caption.text, snapshot.targetLanguage);
      if (!isValid()) return;
      setState({
        status: 'done',
        text: result.text,
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch,
      });
      if (!this.sessionStore.isActive(msg.pdfUri)) return;
      this.syncTriageState(msg.pdfUri);
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'translate-caption',
        ok: true,
        captionId: msg.captionId,
        translatedText: result.text,
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch,
      });
    } catch {
      if (!isValid()) return;
      setState({
        status: 'error',
        errorCode: 'translate-failed',
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch,
      });
      if (!this.sessionStore.isActive(msg.pdfUri)) return;
      this.syncTriageState(msg.pdfUri);
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'translate-caption',
        ok: false,
        errorCode: 'translate-failed',
        captionId: msg.captionId,
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch,
      });
    }
  }

  private async handleTriageGenerate(msg: TriageGenerateMessage): Promise<void> {
    const active = this.sessionStore.getActivePdf();
    const session = this.sessionStore.get(msg.pdfUri);
    if (!active || active !== msg.pdfUri || !session) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'generate',
        ok: false,
        errorCode: 'stale',
      });
      return;
    }
    const scan = session.triageScan;
    const source: PaperSkimSource | null = session.triageSkimSource;
    if (!scan || !source) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'generate',
        ok: false,
        errorCode: 'insufficient-source',
      });
      return;
    }

    const snapshot = this.getLanguageSnapshot();
    const identity = this.triageIdentityFor(msg.pdfUri, session);

    if (!msg.force) {
      const record = session.triageIdentityResolved
        ? this.paperTriageService.get(msg.pdfUri, identity.fingerprint)
        : session.triageRecord;
      const cached = record?.skims?.[snapshot.targetLanguage];
      if (cached) {
        if (record) session.triageRecord = record;
        if (this.sessionStore.isActive(msg.pdfUri)) {
          this.syncTriageState(msg.pdfUri);
          this.postMessage({
            type: 'triage-operation-result',
            pdfUri: msg.pdfUri,
            requestId: msg.requestId,
            operation: 'generate',
            ok: true,
            skim: cached,
            cached: true,
            targetLanguage: snapshot.targetLanguage,
            languageEpoch: snapshot.languageEpoch,
            record: session.triageRecord ?? undefined,
          });
        }
        return;
      }
    }

    const request = buildSkimRequest(source, snapshot.targetLanguage);
    if (!request.ok) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'generate',
        ok: false,
        errorCode: 'insufficient-source',
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch,
      });
      return;
    }

    const runId = this.sessionStore.nextTriageSkimRunId(msg.pdfUri);
    const coordKey = `${identity.fingerprint ?? msg.pdfUri}::${snapshot.targetLanguage}`;
    const coordToken = (this.triageSkimCoordinator.get(coordKey) ?? 0) + 1;
    this.triageSkimCoordinator.set(coordKey, coordToken);

    session.triageGenerating = true;
    if (this.sessionStore.isActive(msg.pdfUri)) this.syncTriageState(msg.pdfUri);

    const isValid = () =>
      this.sessionStore.get(msg.pdfUri) === session &&
      this.sessionStore.isCurrentTriageSkimRun(msg.pdfUri, runId) &&
      session.triageScan?.scanId === scan.scanId &&
      this.isLanguageSnapshotCurrent(snapshot) &&
      this.triageSkimCoordinator.get(coordKey) === coordToken;

    const fail = (errorCode: TriageOperationResultMessage['errorCode']) => {
      if (!isValid()) return;
      session.triageGenerating = false;
      if (!this.sessionStore.isActive(msg.pdfUri)) return;
      this.syncTriageState(msg.pdfUri);
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'generate',
        ok: false,
        errorCode,
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch,
      });
    };

    let raw: string | undefined;
    try {
      raw = await this.translationService.cloudText('skim', request.userText, snapshot.targetLanguage)
        ?? await this.translationService.completeWithLlm(request.systemPrompt, request.userText);
    } catch {
      fail('llm-failed');
      return;
    }
    if (!isValid()) return;
    if (raw === undefined) {
      fail('no-llm');
      return;
    }
    const parsed = parseSkimResponse(raw);
    if (!parsed.ok) {
      fail('parse-failed');
      return;
    }
    const saved = await this.paperTriageService.putSkim(identity, snapshot.targetLanguage, parsed.value);
    if (!isValid()) return;
    if (saved.record) session.triageRecord = saved.record;
    session.triageGenerating = false;
    if (!this.sessionStore.isActive(msg.pdfUri)) return;
    this.syncTriageState(msg.pdfUri);
    this.postMessage({
      type: 'triage-operation-result',
      pdfUri: msg.pdfUri,
      requestId: msg.requestId,
      operation: 'generate',
      ok: saved.ok,
      ...(saved.ok ? { skim: parsed.value } : { errorCode: 'save-failed' as const }),
      cached: false,
      targetLanguage: snapshot.targetLanguage,
      languageEpoch: snapshot.languageEpoch,
      record: session.triageRecord ?? undefined,
    });
  }

  private handleTriageJumpCaption(msg: TriageJumpCaptionRequestMessage): void {
    const active = this.sessionStore.getActivePdf();
    const session = this.sessionStore.get(msg.pdfUri);
    if (!active || active !== msg.pdfUri || !session) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'jump',
        ok: false,
        errorCode: 'stale',
      });
      return;
    }
    if (!session.triageScan || session.triageScan.scanId !== msg.scanId) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'jump',
        ok: false,
        errorCode: 'stale',
      });
      return;
    }
    const caption: TriageCaption | undefined = session.triageCaptions.find(c => c.id === msg.captionId);
    if (!caption) {
      this.postMessage({
        type: 'triage-operation-result',
        pdfUri: msg.pdfUri,
        requestId: msg.requestId,
        operation: 'jump',
        ok: false,
        errorCode: 'not-found',
      });
      return;
    }
    const sent = this.onTriageJumpCaptionRequested?.(msg.pdfUri, {
      scanId: msg.scanId,
      captionId: caption.id,
      pageNumber: caption.pageNumber,
      label: caption.label,
      normalizedPrefix: caption.anchor.normalizedPrefix,
      occurrence: caption.anchor.occurrence,
      ...(caption.anchor.bbox ? { bbox: caption.anchor.bbox } : {}),
    }) ?? false;
    this.postMessage({
      type: 'triage-operation-result',
      pdfUri: msg.pdfUri,
      requestId: msg.requestId,
      operation: 'jump',
      ok: sent,
      ...(sent ? {} : { errorCode: 'not-found' as const }),
    });
  }

  private handleTriageRescan(msg: TriageRescanRequestMessage): void {
    if (this.sessionStore.getActivePdf() !== msg.pdfUri) return;
    this.onTriageRescanRequested?.(msg.pdfUri);
  }

  private getLayoutProfileOverrides(): Record<string, LayoutProfileId> {
    return this.context.globalState.get<Record<string, LayoutProfileId>>('chunzen.layoutProfileOverrides') || {};
  }

  private getLayoutProfileOverrideKey(uri: string): string {
    const fingerprint = this.sessionStore.get(uri)?.fingerprint;
    return fingerprint ? `fp:${fingerprint}` : `uri:${uri}`;
  }

  getSavedLayoutProfile(uri: string): LayoutProfileId | undefined {
    const overrides = this.getLayoutProfileOverrides();
    return overrides[this.getLayoutProfileOverrideKey(uri)] ?? overrides[`uri:${uri}`];
  }

  updateLayoutProfileState(
    uri: string,
    state: {
      selection: LayoutProfileId;
      resolved: ResolvedLayoutProfileId;
      reason?: 'doi' | 'journal' | 'cjk' | 'geometry' | 'default' | 'manual';
    }
  ): void {
    const session = this.sessionStore.getOrCreate(uri);
    session.layoutProfileState = state;
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({ type: 'layout-profile-state', ...state });
    }
  }

  private async handleSetLayoutProfile(requested: unknown): Promise<void> {
    const profile = normalizeLayoutProfileId(requested);
    const activeUri = this.sessionStore.getActivePdf();
    if (activeUri) {
      const overrides = { ...this.getLayoutProfileOverrides() };
      const key = this.getLayoutProfileOverrideKey(activeUri);
      if (profile === 'auto') {
        delete overrides[key];
      } else {
        overrides[key] = profile;
      }
      await this.context.globalState.update('chunzen.layoutProfileOverrides', overrides);
    }
    this.onLayoutProfileRequested?.(profile);
  }

  syncDocumentState(uri?: string): void {
    const targetUri = uri || undefined;
    const session = targetUri ? this.sessionStore.get(targetUri) : undefined;

    const hasTranslations = Boolean(session?.lastPageText?.translations && session.lastPageText.translations.length > 0);
    const hasHighlights = Boolean(targetUri && this.highlightService.getForPdf(targetUri, session?.fingerprint).length > 0);
    const triageRecord = session?.triageRecord ??
      (targetUri ? this.paperTriageService.get(targetUri, session?.fingerprint) : undefined);
    const isFirstOpen = Boolean(targetUri && !hasTranslations && !hasHighlights && !hasTriageState(triageRecord));

    this.postMessage({
      type: 'set-active-pdf',
      pdfUri: targetUri ?? '',
      isFirstOpen
    });

    const pageText = session?.lastPageText ?? EMPTY_PAGE_TEXT;
    this.postMessage({
      type: 'sync-page-text',
      pageNumber: pageText.pageNumber,
      paragraphs: pageText.paragraphs,
      columnsCount: pageText.columnsCount,
      pageImageDataUrl: pageText.pageImageDataUrl,
      pageWidth: pageText.pageWidth,
      pageHeight: pageText.pageHeight,
      translations: pageText.translations ?? [],
      targetLanguage: this.targetLanguage,
      languageEpoch: this.languageEpoch
    });

    this.postMessage({
      type: 'update-journal',
      pdfUri: targetUri ?? '',
      info: session?.lastJournalInfo ?? null
    });

    this.postMessage({
      type: 'update-paper-keywords',
      pdfUri: targetUri ?? '',
      keywords: session?.lastPaperKeywords ?? []
    });

    this.postMessage({
      type: 'sync-bibliography',
      bibliography: session?.lastBibliography ?? []
    });

    this.postMessage({
      type: 'sync-citations',
      state: session?.lastCitationState ?? null
    });

    if (session?.layoutProfileState) {
      this.postMessage({
        type: 'layout-profile-state',
        ...session.layoutProfileState
      });
    } else {
      this.postMessage({
        type: 'layout-profile-state',
        selection: 'auto',
        resolved: 'biomed-2col',
        reason: 'default'
      });
    }

    this.syncTriageState(targetUri);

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
    const highlights = this.highlightService.getForPdf(targetUri, fingerprint);
    this.postMessage({
      type: 'sync-highlights',
      pdfUri: targetUri,
      highlights
    });
    this.onHighlightsSynced?.(targetUri, highlights);
  }

  /** 供左侧 PDF 阅读器「精读原文」模式复用侧边栏的高亮/术语/AI 释义处理逻辑 */
  public async handlePdfAnnotationAction(
    uri: string,
    msg: Record<string, unknown>
  ): Promise<{ type: 'ai-explain-result' | 'selection-translate-result'; payload: Record<string, unknown> } | void> {
    const type = msg.type;
    const fingerprint = this.sessionStore.get(uri)?.fingerprint;
    if (type === 'add-highlight') {
      this.highlightService.add({
        id: typeof msg.id === 'string' ? msg.id : undefined,
        pdfUri: uri,
        pdfFingerprint: fingerprint,
        pageNumber: Number(msg.pageNumber) || 1,
        paragraphId: String(msg.paragraphId || ''),
        text: String(msg.text || ''),
        color: (msg.color as 'yellow' | 'green' | 'blue' | 'purple' | 'none') || 'yellow',
        note: typeof msg.note === 'string' ? msg.note : undefined
      });
      this.syncHighlights(uri);
      return;
    }
    if (type === 'delete-highlight') {
      const id = String(msg.id || '');
      if (!id) return;
      if (this.sessionStore.get(uri)) {
        this.highlightService.delete(id, uri, fingerprint);
      } else {
        this.highlightService.delete(id);
      }
      this.syncHighlights(uri);
      return;
    }
    if (type === 'update-highlight-note') {
      this.highlightService.updateNote(String(msg.id || ''), String(msg.note || ''), uri, fingerprint);
      this.syncHighlights(uri);
      return;
    }
    if (type === 'add-term') {
      this.glossaryService.add(
        String(msg.source || ''),
        String(msg.target || ''),
        String(msg.category || '通用学术'),
        typeof msg.targetLang === 'string' ? (msg.targetLang as typeof this.targetLanguage) : this.targetLanguage
      );
      this.syncGlossary();
      return;
    }
    if (type === 'translate-selection') {
      const text = String(msg.text || '').trim();
      if (!text) return;
      const snapshot = this.getLanguageSnapshot();
      try {
        const res = await this.translationService.translate(text, snapshot.targetLanguage);
        if (!this.isLanguageSnapshotCurrent(snapshot)) return;
        const payload = {
          type: 'selection-translate-result',
          text,
          translation: res.text,
          engine: res.engine,
          targetLanguage: snapshot.targetLanguage,
          languageEpoch: snapshot.languageEpoch
        };
        return { type: 'selection-translate-result', payload };
      } catch (err) {
        const errorText = err instanceof Error ? err.message : String(err);
        const payload = {
          type: 'selection-translate-result',
          text,
          notice: errorText,
          errorDetail: errorText,
          targetLanguage: snapshot.targetLanguage,
          languageEpoch: snapshot.languageEpoch
        };
        return { type: 'selection-translate-result', payload };
      }
    }
    if (type === 'ai-explain') {
      const text = String(msg.text || '');
      const snapshot = this.getLanguageSnapshot();
      try {
        const result = await this.handleAiExplain(text, snapshot);
        if (!this.isLanguageSnapshotCurrent(snapshot)) return;
        const payload = {
          type: 'ai-explain-result',
          text,
          ...result,
          targetLanguage: snapshot.targetLanguage,
          languageEpoch: snapshot.languageEpoch
        };
        this.postMessage(payload as import('../types/messages').ExtToPanelMessage);
        return { type: 'ai-explain-result', payload };
      } catch (err) {
        const errorText = err instanceof Error ? err.message : String(err);
        const payload = {
          type: 'ai-explain-result',
          text,
          notice: errorText,
          errorCode: 'llm-failed',
          errorDetail: errorText,
          targetLanguage: snapshot.targetLanguage,
          languageEpoch: snapshot.languageEpoch
        };
        this.postMessage(payload as import('../types/messages').ExtToPanelMessage);
        return { type: 'ai-explain-result', payload };
      }
    }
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

    const messageSub = this.panel.webview.onDidReceiveMessage((msg: PanelToExtMessage) => {
      void this.handleMessage(msg).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[ChunZen] 处理侧边栏消息 ${msg?.type ?? 'unknown'} 失败:`, err);
        vscode.window.showErrorMessage(`春蝉：操作失败（${message}）`);
      });
    });

    this.panel.onDidDispose(() => {
      messageSub.dispose();
      this.topicSearchSequence++;
      this.lastTopicSearch = undefined;
      this.panel = undefined;
    });
  }

  private async syncSidecar(uri: string, session: DocumentSession, exporting: boolean) {
    const pdf = vscode.Uri.parse(uri);
    if (pdf.scheme !== 'file' || pdf.authority || !session.triageIdentityResolved) throw new Error('Invalid PDF');
    const pdfFingerprint = session.fingerprint;
    const pdfName = path.basename(pdf.fsPath);
    const file = buildSidecarPath(pdf.fsPath, pdfFingerprint);
    const dir = path.dirname(file);
    if (exporting) await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory()) throw new Error('Invalid sidecar directory');
    const limit = 16 * 1024 * 1024;
    if (exporting) {
      const raw = serializeSidecar({
        version: 1, pdfName, pdfFingerprint, updatedAt: Date.now(),
        highlights: this.highlightService.getForPdf(uri, pdfFingerprint),
        triage: session.triageRecord ?? undefined
      });
      if (Buffer.byteLength(raw) > limit) throw new Error('Sidecar too large');
      const tmp = file + '.' + randomUUID() + '.tmp';
      const handle = await open(tmp, 'wx', 0o600);
      try {
        try {
          await handle.writeFile(raw);
        } finally {
          await handle.close();
        }
        await rename(tmp, file);
      } catch (error) {
        await unlink(tmp).catch(() => undefined);
        throw error;
      }
      return;
    }
    const info = await lstat(file);
    if (!info.isFile() || info.size > limit) throw new Error('Invalid sidecar file');
    const data = parseSidecar(await readFile(file, 'utf8'));
    if (data.pdfFingerprint !== pdfFingerprint || (!pdfFingerprint && data.pdfName !== pdfName)
      || this.sessionStore.get(uri) !== session || session.fingerprint !== pdfFingerprint) throw new Error('PDF mismatch');
    await this.highlightService.importForPdf(uri, pdfFingerprint, data.highlights);
    this.syncHighlights(uri);
  }

  private async handlePaperAction(msg: PaperActionMessage) {
    const t = createTranslator(this.configService.getResolvedUiLanguage());
    const uri = this.sessionStore.getActivePdf();
    const session = uri && this.sessionStore.get(uri);
    if (!uri || uri !== msg.pdfUri || !session) {
      vscode.window.showWarningMessage(t('export.noPdf'));
      return;
    }
    const sidecar = msg.type === 'sidecar-export' || msg.type === 'sidecar-import';
    try {
      if (sidecar) {
        await this.syncSidecar(uri, session, msg.type === 'sidecar-export');
        vscode.window.showInformationMessage(t(msg.type === 'sidecar-export' ? 'sidecar.exported' : 'sidecar.imported'));
        return;
      }
      const pdf = vscode.Uri.parse(uri);
      const paper = session.lastCitationState?.paper;
      const journal = session.lastJournalInfo;
      const title = paper?.title || session.citationQuery?.title || path.basename(pdf.path).replace(/\.pdf$/i, '');
      const doi = paper?.doi ?? journal?.doi ?? session.citationQuery?.doi;
      if (msg.type === 'zotero-save-current') {
        const result = await saveItemToZotero({
          title, doi, authors: paper?.authors ?? [...new Set([journal?.firstAuthor, journal?.lastAuthor].filter((a): a is string => !!a))],
          year: paper?.year ?? journal?.publishYear, journal: journal?.name ?? paper?.venue,
          abstract: paper?.abstract, url: paper?.landingUrl
        });
        if (result.ok) vscode.window.showInformationMessage(t('zotero.saved'));
        else vscode.window.showWarningMessage(t(result.status ? 'zotero.failed' : 'zotero.offline'));
        return;
      }
      const content = buildAiHandoffPrompt({
        title, doi, pdfPath: pdf.scheme === 'file' && !pdf.authority ? pdf.fsPath : undefined,
        pageNumber: session.lastPageText?.pageNumber,
        highlights: this.highlightService.getForPdf(uri, session.fingerprint),
        skimSummary: session.triageRecord?.skims[this.targetLanguage]
      });
      if (msg.type === 'ai-handoff-copy') {
        await vscode.env.clipboard.writeText(content);
        vscode.window.showInformationMessage(t('handoff.copied'));
      } else {
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'markdown', content }));
      }
    } catch {
      vscode.window.showWarningMessage(t(sidecar ? 'sidecar.failed' : msg.type === 'zotero-save-current' ? 'zotero.failed' : 'handoff.failed'));
    }
  }

  private async handleMessage(msg: PanelToExtMessage): Promise<void> {
    switch (msg.type) {
      case 'toggle-panel-fullscreen':
        if (this.panel) {
          this.panel.reveal(vscode.ViewColumn.Two);
          await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
        }
        break;
      case 'telemetry':
        trackPanelEvent(msg.event, msg.props);
        break;
      case 'cloudGetState':
      case 'cloudSaveKey':
      case 'cloudClearKey':
      case 'cloudSetEnabled':
        return this.cloud.settings(msg);
      case 'cloudPaperQA':
      case 'cloudRelatedRecommend':
      case 'cloudFigureAnalyze':
        return this.cloud.task(msg);
      case 'request-state':
        this.sendInitState();
        break;
      case 'triage-update':
        track('feature_use', { feature: 'zero_token_screen' });
        await this.handleTriageUpdate(msg);
        break;
      case 'triage-translate-caption':
        await this.handleTriageTranslateCaption(msg);
        break;
      case 'triage-generate':
        await this.handleTriageGenerate(msg);
        break;
      case 'triage-jump-caption':
        this.handleTriageJumpCaption(msg);
        break;
      case 'triage-rescan':
        this.handleTriageRescan(msg);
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
      case 'set-layout-profile':
        await this.handleSetLayoutProfile(msg.profile);
        break;
      case 'set-engine-enabled':
        await this.configService.saveEngineEnabled(msg.engineName, msg.enabled);
        this.syncSettingsState();
        break;
      case 'save-engine-config':
        await this.configService.saveEngineConfig(msg.engineName, msg.config);
        trackEngineSuccess(msg.engineName, this.configService);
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
      case 'save-academic-data-config':
        await this.configService.saveAcademicDataConfig(msg.config);
        this.syncSettingsState();
        break;
      case 'request-citations':
        await this.handleRequestCitations();
        break;
      case 'resolve-local-citation':
        await this.handleResolveLocalCitation(this.sessionStore.getActivePdf(), msg.key, msg.index);
        break;
      case 'extend-bibliography-scan':
        this.onExtendBibliographyScanRequested?.();
        break;
      case 'topic-search': {
        const sequence = ++this.topicSearchSequence;
        await this.ensureRetractionIndexLoaded();
        const academic = this.configService.getAcademicDataConfig();
        const tracker = new TopicTrackerService({
          openalexApiKey: academic.openalexApiKey,
          semanticScholarApiKey: academic.semanticScholarApiKey,
          retractionWatch: this.retractionWatchService
        });
        const result = await tracker.search(msg.query, msg.sort);
        if (sequence !== this.topicSearchSequence) break;
        this.lastTopicSearch = { type: 'topic-search-result', requestId: msg.requestId, ...result };
        this.postMessage(this.lastTopicSearch);
        if (result.sources.some(source => source.status === 'ok')) {
          const watch = this.topicWatches.list().find(w => w.query.toLowerCase() === result.query.toLowerCase());
          if (watch) {
            await this.topicWatches.recordSearchResults(result.query, result.sort, result.papers.map(p => p.id), true);
          }
        }
        break;
      }
      case 'open-home':
        await vscode.commands.executeCommand('chunzen.openHome', { tab: 'discover', query: msg.query });
        break;
      case 'topic-watch-add': {
        const last = this.lastTopicSearch;
        const checked = last?.query === msg.query.trim() && last.sources.some(source => source.status === 'ok')
          ? { lastCheckedAt: Date.now(), resultCount: last.papers.length, knownPaperIds: last.papers.map(p => p.id) }
          : {};
        await this.topicWatches.addOrUpdate(msg.query, msg.sort, {
          ...checked,
          ...(msg.label !== undefined ? { label: msg.label } : {}),
          ...(msg.keywords !== undefined ? { keywords: msg.keywords } : {}),
        }, msg.addOnly);
        break;
      }
      case 'topic-watch-remove':
        await this.topicWatches.remove(msg.id);
        break;
      case 'retraction-index-import': {
        if (this.importingRetractionIndex) break;
        this.importingRetractionIndex = true;
        try {
          await this.ensureRetractionIndexLoaded();
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: false,
            openLabel: '导入 Retraction Watch CSV',
            filters: { CSV: ['csv'] }
          });
          if (!picked?.length) break;
          const file = picked[0].fsPath;
          const info = await stat(file);
          if (!info.isFile()) throw new Error('empty-csv');
          if (info.size > MAX_RETRACTION_CSV_BYTES) throw new Error('csv-too-large');
          const snapshot = buildRetractionWatchIndexFromCsv(await readFile(file, 'utf8'), path.basename(file));
          if (!Object.keys(snapshot.entries).length) throw new Error('empty-csv');

          const storageDir = this.context.globalStorageUri.fsPath;
          await mkdir(storageDir, { recursive: true });
          const target = path.join(storageDir, SidePanelProvider.RETRACTION_INDEX_FILE);
          const temp = target + '.tmp';
          await writeFile(temp, JSON.stringify(snapshot), 'utf8');
          await rename(temp, target);
          this.retractionWatchService.loadSnapshot(snapshot);
          this.postMessage({ type: 'retraction-index-status', meta: this.retractionWatchService.getMeta() });
          if (this.lastTopicSearch) {
            this.lastTopicSearch.papers = this.lastTopicSearch.papers.map(paper => {
              const { status, entry } = this.retractionWatchService.lookup(paper.doi);
              return { ...paper, retractionStatus: status, retractionEntry: entry };
            });
            this.postMessage(this.lastTopicSearch);
          }
        } catch (err) {
          this.postMessage({
            type: 'retraction-index-status',
            meta: this.retractionWatchService.getMeta(),
            error: redactSensitiveText(err instanceof Error ? err.message : String(err))
          });
        } finally {
          this.importingRetractionIndex = false;
        }
        break;
      }
      case 'open-external-url': {
        const safeUrl = sanitizeHttpsPdfUrl(msg.url);
        if (!safeUrl) {
          vscode.window.showWarningMessage('已拒绝不安全的链接（仅允许 HTTPS 公共地址）');
          break;
        }
        try {
          await vscode.env.openExternal(vscode.Uri.parse(safeUrl));
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          vscode.window.showWarningMessage(`打开外部链接失败：${detail}`);
        }
        break;
      }
      case 'copy-text':
        try {
          await vscode.env.clipboard.writeText(msg.text);
        } catch {
          vscode.window.showWarningMessage('复制到剪贴板失败');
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
      case 'ollama-detect':
        this.postMessage({ type: 'ollama-detect-result', ...await detectLocalOllama() });
        break;
      case 'zotero-ping': {
        const t = createTranslator(this.configService.getResolvedUiLanguage());
        if ((await pingZoteroLocal()).ok) vscode.window.showInformationMessage(t('zotero.online'));
        else vscode.window.showWarningMessage(t('zotero.offline'));
        break;
      }
      case 'sidecar-export':
      case 'sidecar-import':
      case 'ai-handoff-copy':
      case 'ai-handoff-open':
      case 'zotero-save-current':
        await this.handlePaperAction(msg);
        break;
      case 'export-translations':
        track('feature_use', { feature: 'export' });
        await this.handleExport(msg.format);
        break;
      case 'export-doc': {
        track('feature_use', { feature: 'export' });
        const t = createTranslator(this.configService.getResolvedUiLanguage());
        const activeUri = this.sessionStore.getActivePdf();
        if (!activeUri) {
          vscode.window.showWarningMessage(t('export.noPdf'));
          break;
        }
        const session = this.sessionStore.getOrCreate(activeUri);
        if (msg.format === 'pdf') {
          await this.handleAnnotatedPdfExport(activeUri, session, msg.documentName);
          break;
        }
        if (msg.scope === 'custom' && !parseExportRange(msg.customRange ?? '', session.triageScan?.totalPages || undefined)) {
          vscode.window.showWarningMessage(t('export.invalidRange'));
          break;
        }
        const requestId = ++this.exportRequestSeq;
        session.exportConfig = { ...msg, ...this.getLanguageSnapshot() };
        session.exportRequestId = requestId;
        session.lastExportRequestId = requestId;
        session.pendingExport = null;
        this.displayedExportTask = { uri: activeUri, requestId };
        this.postMessage({ type: 'export-progress', current: 0, total: 1, stage: 'extracting' });
        if (msg.format === 'notes' && msg.scope === 'all') {
          await this.handlePdfPagesTextResult(activeUri, [], requestId);
        } else {
          try {
            const sent = await this.onGetPdfPagesTextRequested?.(activeUri, requestId, msg.scope, msg.customRange, msg.format === 'notes');
            if (!sent) await this.handlePdfPagesTextResult(activeUri, [], requestId, undefined, 'extraction');
          } catch {
            await this.handlePdfPagesTextResult(activeUri, [], requestId, undefined, 'extraction');
          }
        }
        break;
      }
      case 'translate-paragraph':
        await this.onTranslateParagraphRequested?.(msg);
        break;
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
        if (activeUri && session) {
          this.highlightService.delete(msg.id, activeUri, session.fingerprint);
        } else {
          // 兜底：即使会话指纹尚未对齐，仍按唯一 id 删除，避免出现无法取消的残留划线
          this.highlightService.delete(msg.id);
        }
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
        await this.onPanelHoverRequested?.(msg.id, msg.scroll, msg.sentenceIndex);
        break;
      case 'jump-to-page':
        this.onJumpToPageRequested?.({
          pageNumber: msg.pageNumber,
          citationKey: msg.citationKey,
          citationText: msg.citationText
        });
        break;
      case 'request-figure-preview':
        this.postMessage(await this.onFigurePreviewRequested?.(msg) ?? {
          ...msg, type: 'figure-preview-result', ok: false, reason: 'unavailable'
        });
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

  /** 整页翻译请求被跳过时清理侧边栏加载态，避免永久卡在 loading */
  clearPageTranslationLoading(pageNumber: number): void {
    const snapshot = this.getLanguageSnapshot();
    this.postMessage({
      type: 'sync-page-translation',
      pageNumber,
      translations: [],
      streaming: false,
      targetLanguage: snapshot.targetLanguage,
      languageEpoch: snapshot.languageEpoch
    });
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
      this.postMessage({ type: 'update-journal', pdfUri: uri, info });
    }
  }

  updatePaperKeywords(uri: string, keywords: string[]): void {
    const session = this.sessionStore.get(uri);
    if (!session) return;
    session.lastPaperKeywords = keywords;
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({ type: 'update-paper-keywords', pdfUri: uri, keywords });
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
        pageImageDataUrl: nextData.pageImageDataUrl,
        pageWidth: nextData.pageWidth,
        pageHeight: nextData.pageHeight,
        translations: nextData.translations,
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch
      });
    }
  }

  syncPageTranslation(uri: string, update: Omit<SyncPageTranslationMessage, 'type'>): void {
    const { pageNumber, translations } = update;
    const snapshot: LanguageSnapshot = update;
    // 过期回包直接拦截
    if (!this.isLanguageSnapshotCurrent(snapshot)) return;
    const session = this.sessionStore.get(uri);
    if (!session) return;
    // 合并进该文档的 lastPageText，面板重建或切回该文档时能拿回已完成的译文
    if (translations.length && session.lastPageText && session.lastPageText.pageNumber === pageNumber) {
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
      this.postMessage({ type: 'sync-page-translation', ...update });
    }
  }

  syncBibliography(uri: string, bibliography: SessionBibliography): void {
    const session = this.sessionStore.get(uri);
    if (!session) return;
    // 保留原始数组（包含重复 key），不静默覆盖
    session.lastBibliography = bibliography.map((entry) => ({ ...entry }));
    const localEntries = indexLocalBibliography(session.lastBibliography);
    const prev = session.lastCitationState;
    const nextState: CitationDocumentState = {
      uri,
      runId: session.citationRunId,
      status: prev?.status ?? 'idle',
      ...(prev?.paper ? { paper: prev.paper } : {}),
      references: buildReferenceEntries(
        localEntries,
        session.citationOnlineReferences ?? [],
        session.citationLocalLlm
      ),
      citedBy: prev?.citedBy ?? [],
      related: prev?.related ?? [],
      localBibliography: localEntries,
      ...(prev?.error ? { error: prev.error } : {}),
      updatedAt: Date.now()
    };
    session.lastCitationState = nextState;
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({
        type: 'sync-bibliography',
        bibliography: session.lastBibliography
      });
      this.postMessage({ type: 'sync-citations', state: nextState });
    }
    this.onCitationStateChanged?.(uri, nextState);
  }

  /** 当前文档引文状态（供 PDF 阅读器初始化时回放） */
  getCitationState(uri: string): CitationDocumentState | null {
    const session = this.sessionStore.get(uri);
    return session?.lastCitationState ?? null;
  }

  private buildIdleCitationState(uri: string, session: ReturnType<DocumentSessionStore['getOrCreate']>): CitationDocumentState {
    const localEntries = indexLocalBibliography(session.lastBibliography);
    return {
      uri,
      runId: session.citationRunId,
      status: 'idle',
      references: buildReferenceEntries(localEntries, [], session.citationLocalLlm),
      citedBy: [],
      related: [],
      localBibliography: localEntries,
      updatedAt: Date.now()
    };
  }

  private broadcastCitationState(uri: string, state: CitationDocumentState): void {
    const session = this.sessionStore.get(uri);
    if (session) session.lastCitationState = state;
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({ type: 'sync-citations', state });
    }
    this.onCitationStateChanged?.(uri, state);
  }

  /** 由 DOI / arXiv 标识触发当前论文引文查询（不依赖 chunzen.journal.enabled） */
  async startCitationLookupForDocument(
    uri: string,
    query: { doi?: string; arxivId?: string; title?: string }
  ): Promise<void> {
    const session = this.sessionStore.get(uri);
    if (!session) return;
    const normalizedQuery = {
      doi: DoiExtractor.normalizeDoi(query.doi),
      arxivId: query.arxivId?.trim() || undefined,
      title: query.title?.trim() || undefined
    };
    if (!normalizedQuery.doi && !normalizedQuery.arxivId && !normalizedQuery.title) return;
    session.citationQuery = normalizedQuery;
    const runId = this.sessionStore.nextCitationRunId(uri);
    const localEntries = indexLocalBibliography(session.lastBibliography);
    const loadingState: CitationDocumentState = {
      uri,
      runId,
      status: 'loading',
      ...(session.lastCitationState?.paper ? { paper: session.lastCitationState.paper } : {}),
      references: buildReferenceEntries(localEntries, session.citationOnlineReferences ?? [], session.citationLocalLlm),
      citedBy: session.lastCitationState?.citedBy ?? [],
      related: session.lastCitationState?.related ?? [],
      localBibliography: localEntries,
      updatedAt: Date.now()
    };
    this.broadcastCitationState(uri, loadingState);

    const cfg = this.configService.getAcademicDataConfig();
    let result;
    try {
      const service = new CitationService({
        openalexApiKey: cfg.openalexApiKey,
        semanticScholarApiKey: cfg.semanticScholarApiKey
      });
      result = await service.lookupPaper(normalizedQuery);
    } catch (err) {
      result = {
        status: 'network' as const,
        references: { status: 'network' as const, items: [], pagesFetched: 0, truncated: false },
        citedBy: { status: 'network' as const, items: [], pagesFetched: 0, truncated: false },
        related: { status: 'network' as const, items: [], pagesFetched: 0, truncated: false },
        error: redactSensitiveText(
          err instanceof Error ? err.message : String(err),
          [cfg.openalexApiKey, cfg.semanticScholarApiKey]
        )
      };
    }
    if (
      this.sessionStore.get(uri) !== session ||
      !this.sessionStore.isCurrentCitationRun(uri, runId)
    ) {
      return;
    }
    const latestLocalEntries = indexLocalBibliography(session.lastBibliography);
    const hasFreshOnline = result.status === 'ok';
    const onlineReferences = hasFreshOnline
      ? (result.references?.items ?? [])
      : (session.citationOnlineReferences ?? []);
    if (hasFreshOnline) {
      session.citationOnlineReferences = onlineReferences;
    }
    const prevState = session.lastCitationState;
    const nextPaper = result.paper ?? (!hasFreshOnline ? prevState?.paper : undefined);
    const nextState: CitationDocumentState = {
      uri,
      runId,
      status: result.status,
      ...(nextPaper ? { paper: nextPaper } : {}),
      references: buildReferenceEntries(latestLocalEntries, onlineReferences, session.citationLocalLlm),
      citedBy: hasFreshOnline ? (result.citedBy?.items ?? []) : (prevState?.citedBy ?? []),
      related: hasFreshOnline ? (result.related?.items ?? []) : (prevState?.related ?? []),
      localBibliography: latestLocalEntries,
      ...(result.error ? { error: result.error } : {}),
      updatedAt: Date.now()
    };
    this.broadcastCitationState(uri, nextState);
  }

  private async handleRequestCitations(): Promise<void> {
    const uri = this.sessionStore.getActivePdf();
    if (!uri) return;
    const session = this.sessionStore.get(uri);
    if (!session) return;
    const query = session.citationQuery || {
      doi: session.lastCitationState?.paper?.doi,
      arxivId: session.lastCitationState?.paper?.arxivId
    };
    if (query.doi || query.arxivId || query.title) {
      await this.startCitationLookupForDocument(uri, query);
    } else {
      const state = session.lastCitationState ?? this.buildIdleCitationState(uri, session);
      this.broadcastCitationState(uri, state);
    }
  }

  private emitCitationLlmResult(
    uri: string,
    result: { ok: boolean; key: string; index?: number; error?: string; errorCode?: 'no-llm' | 'llm-failed' }
  ): void {
    if (this.sessionStore.isActive(uri)) {
      this.postMessage({ type: 'citation-llm-result', ...result });
    }
    this.onCitationLlmResult?.(uri, result);
  }

  /** 供 PDF 阅读器弹窗显式指定文档 URI 解析本地参考文献，避免多 PDF 下依赖 activePdf 错位 */
  public async resolveLocalCitationForDocument(uri: string, key: string, index?: number): Promise<void> {
    await this.handleResolveLocalCitation(uri, key, index);
  }

  private async handleResolveLocalCitation(uri: string | undefined, key: string, index?: number): Promise<void> {
    if (!uri) return;
    const session = this.sessionStore.get(uri);
    if (!session) {
      this.emitCitationLlmResult(uri, { ok: false, key, index, errorCode: 'llm-failed' });
      return;
    }
    const localEntries = indexLocalBibliography(session.lastBibliography);
    const target = typeof index === 'number'
      ? localEntries.find((entry) => entry.index === index)
      : localEntries.find((entry) => entry.key === key);
    if (!target || typeof target.index !== 'number') {
      this.emitCitationLlmResult(uri, { ok: false, key, index, errorCode: 'llm-failed' });
      return;
    }
    const systemPrompt = [
      'You are an academic reference parser.',
      'Extract metadata from the raw reference string below.',
      'Return ONLY a JSON object with keys: title (string), authors (string[]), year (number or null),',
      'venue (string), doi (string or null), arxivId (string or null).',
      'Do not invent values that are not present; omit unknown values as null/empty.'
    ].join(' ');
    try {
      const raw = await this.translationService.completeWithLlm(systemPrompt, target.text);
      if (!raw) {
        this.emitCitationLlmResult(uri, {
          ok: false,
          key,
          index: target.index,
          errorCode: 'no-llm'
        });
        return;
      }
      const parsed = parseLocalReferenceJson(raw);
      if (!parsed) {
        this.emitCitationLlmResult(uri, {
          ok: false,
          key,
          index: target.index,
          errorCode: 'llm-failed'
        });
        return;
      }
      if (this.sessionStore.get(uri) !== session) {
        this.emitCitationLlmResult(uri, {
          ok: false,
          key,
          index: target.index,
          errorCode: 'llm-failed'
        });
        return;
      }
      const work: CitationWork = {
        id: `llm:${target.index}`,
        source: 'llm',
        title: parsed.title,
        authors: parsed.authors,
        year: parsed.year,
        venue: parsed.venue,
        doi: DoiExtractor.normalizeDoi(parsed.doi),
        arxivId: parsed.arxivId,
        isRetracted: undefined
      };
      const latestLocalEntries = indexLocalBibliography(session.lastBibliography);
      const matchedLatest = latestLocalEntries.find(
        (entry) => entry.key === target.key && entry.text === target.text
      ) ?? latestLocalEntries.find((entry) => entry.index === target.index);
      const resolvedIndex = matchedLatest?.index ?? target.index;
      const workWithResolvedId: CitationWork = { ...work, id: `llm:${resolvedIndex}` };
      session.citationLocalLlm = {
        ...(session.citationLocalLlm || {}),
        [String(resolvedIndex)]: workWithResolvedId
      };
      const prev = session.lastCitationState;
      const nextState: CitationDocumentState = {
        uri,
        runId: session.citationRunId,
        status: prev?.status ?? 'idle',
        ...(prev?.paper ? { paper: prev.paper } : {}),
        references: buildReferenceEntries(latestLocalEntries, session.citationOnlineReferences ?? [], session.citationLocalLlm),
        citedBy: prev?.citedBy ?? [],
        related: prev?.related ?? [],
        localBibliography: latestLocalEntries,
        ...(prev?.error ? { error: prev.error } : {}),
        updatedAt: Date.now()
      };
      this.broadcastCitationState(uri, nextState);
      this.emitCitationLlmResult(uri, {
        ok: true,
        key,
        index: resolvedIndex
      });
    } catch (err) {
      const cfg = this.configService.getAcademicDataConfig();
      const detail = redactSensitiveText(
        err instanceof Error ? err.message : String(err),
        [cfg.openalexApiKey, cfg.semanticScholarApiKey]
      );
      this.emitCitationLlmResult(uri, {
        ok: false,
        key,
        index: target.index,
        error: detail,
        errorCode: 'llm-failed'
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
    this.cloud.sync();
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
      sidePanelDefaultTab: this.configService.getSidePanelConfig().defaultTab,
      cacheMaxSize: this.configService.getCacheConfig().maxSize,
      cacheSize: this.translationService.getCacheSize(),
      layoutConfig: this.configService.getLayoutConfig(),
      mineruConfig: this.configService.getMineruConfig(),
      academicDataConfig: this.configService.getAcademicDataConfig(),
      targetLanguage: this.targetLanguage,
      languageEpoch: this.languageEpoch,
      ...this.getUiLanguageState()
    });
  }

  sendInitState(): void {
    this.sessionStore.resetTriageFieldSeqs();
    this.syncSettingsState();
    this.syncDocumentState(this.sessionStore.getActivePdf());
    this.syncTopicWatches();
    void this.ensureRetractionIndexLoaded().then(() => {
      this.postMessage({ type: 'retraction-index-status', meta: this.retractionWatchService.getMeta() });
    });
  }

  syncTopicWatches(): void {
    this.postMessage({ type: 'topic-watch-state', queries: this.topicWatches.list() });
  }

  async getRetractionWatch() {
    await this.ensureRetractionIndexLoaded();
    return this.retractionWatchService;
  }

  syncLibraryTriage(uri: string): void {
    const session = this.sessionStore.get(uri);
    if (!session) return;
    session.triageRecord = this.paperTriageService.get(uri, session.fingerprint) ?? null;
    if (this.sessionStore.isActive(uri)) this.syncTriageState(uri);
  }

  private ensureRetractionIndexLoaded(): Promise<void> {
    if (!this.retractionIndexLoadPromise) {
      this.retractionIndexLoadPromise = (async () => {
        try {
          const filePath = path.join(this.context.globalStorageUri.fsPath, SidePanelProvider.RETRACTION_INDEX_FILE);
          const raw = await readFile(filePath, 'utf8');
          const snapshot = JSON.parse(raw) as RetractionIndexSnapshot;
          this.retractionWatchService.loadSnapshot(snapshot);
        } catch {
          // Index not imported yet — keep status as unloaded/unknown.
        }
      })();
    }
    return this.retractionIndexLoadPromise;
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
      if (result) trackEngineSuccess(engineName);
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

  private async handleAnnotatedPdfExport(uri: string, session: DocumentSession, name?: string) {
    const t = createTranslator(this.configService.getResolvedUiLanguage());
    const highlights = this.highlightService.getForPdf(uri, session.fingerprint);
    if (!highlights.length) {
      vscode.window.showInformationMessage(t('export.pdf.empty'));
      return;
    }
    const requestId = ++this.exportRequestSeq;
    session.lastExportRequestId = requestId;
    session.pendingExport = null;
    session.exportConfig = null;
    session.exportRequestId = null;
    this.displayedExportTask = { uri, requestId };
    this.postMessage({ type: 'export-progress', stage: 'extracting', current: 0, total: 1 });
    let saved = false;
    try {
      let resolvedQuads: HighlightQuadMap | undefined;
      try {
        resolvedQuads = await this.onGetPdfHighlightQuadsRequested?.(uri, requestId, highlights);
      } catch {
        // 阅读器已关闭或通信失败时，仍可写入页边便签。
      }
      const source = vscode.Uri.parse(uri);
      const pdfBytes = await vscode.workspace.fs.readFile(source);
      const result = await exportAnnotatedPdf({ pdfBytes, highlights, resolvedQuads });
      if (this.displayedExportTask?.requestId !== requestId) return;
      const fileName = buildAnnotatedPdfFileName(name, source.path.split('/').pop() || 'ChunZen');
      const saveUri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(source, '..', fileName),
        filters: { 'PDF Documents': ['pdf'] }
      });
      if (!saveUri) return;
      if (await this.samePdfFile(source, saveUri)) {
        vscode.window.showWarningMessage(t('export.pdf.original'));
        return;
      }
      await vscode.workspace.fs.writeFile(saveUri, result.bytes);
      saved = true;
      vscode.window.showInformationMessage(t('export.pdf.success', {
        highlights: result.highlightCount, notes: result.noteFallbackCount
      }));
    } catch (error) {
      if (error instanceof PdfExportEncryptedError) {
        vscode.window.showWarningMessage(t('export.pdf.encrypted'));
      } else {
        console.error('PDF export failed:', error);
        vscode.window.showWarningMessage(t('export.failed'));
      }
    } finally {
      if (this.displayedExportTask?.requestId === requestId) {
        this.postMessage({ type: 'export-progress', stage: saved ? 'done' : 'reset', current: Number(saved), total: 1 });
        this.displayedExportTask = null;
      }
    }
  }

  private async samePdfFile(source: vscode.Uri, target: vscode.Uri): Promise<boolean> {
    if (source.scheme !== target.scheme) return false;
    if (source.authority === target.authority && source.path.toLowerCase() === target.path.toLowerCase()) return true;
    if (source.scheme !== 'file') return false;
    // 本地文件还需防止通过符号链接或硬链接覆盖原件。
    const original = await stat(source.fsPath, { bigint: true });
    try {
      const copy = await stat(target.fsPath, { bigint: true });
      return original.dev === copy.dev && original.ino === copy.ino;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  public async handlePdfPagesTextResult(
    uri: string,
    paragraphs: PdfPagesTextResultMessage['paragraphs'],
    requestId: number,
    pages?: number[],
    error?: 'range' | 'extraction'
  ): Promise<void> {
    if (requestId < 0) return this.cloud.pagesReceived(uri, requestId, paragraphs);
    const pending = this.sessionStore.get(uri);
    if (!isExportRequestValid(pending, requestId)) return;
    const config = pending.exportConfig;
    const session: DocumentSession = pending;
    session.exportConfig = null;
    const { format, targetLanguage, untranslatedPolicy } = config;
    const notesOnly = format === 'notes';
    const t = createTranslator(this.configService.getResolvedUiLanguage());
    const current = () => this.sessionStore.get(uri) === session && session.exportRequestId === requestId;
    const progress = (stage: 'translating' | 'compiling' | 'done' | 'reset', currentCount = 0, pageNumber?: number) => {
      if (this.displayedExportTask?.requestId !== requestId || !current()) return;
      this.postMessage({ type: 'export-progress', stage, current: currentCount, total: paragraphs.length, pageNumber });
    };
    let opened = false;
    try {
      if (error) {
        vscode.window.showWarningMessage(t(error === 'range' ? 'export.invalidRange' : 'export.failed'));
        return;
      }
      const selected = new Set(pages ?? paragraphs.map(p => p.page));
      const highlights = notesOnly || config.includeHighlights
        ? this.highlightService.getForPdf(uri, session.fingerprint)
          .filter(h => config.scope === 'all' || selected.has(h.pageNumber))
        : [];
      const paper = session.lastCitationState?.paper;
      const journal = session.lastJournalInfo;
      const title = paper?.title || session.citationQuery?.title || vscode.Uri.parse(uri).path.split('/').pop()?.replace(/\.pdf$/i, '') || 'ChunZen';
      const compiled: Array<{ original: string; translated: string; page: number; formulaImage?: string }> = [];
      let failures = 0;
      if (!notesOnly) {
        for (const para of paragraphs) {
          if (!current()) return;
          if (para.formulaImage !== undefined) {
            compiled.push({ original: '', translated: '', page: para.page, formulaImage: para.formulaImage });
            continue;
          }
          if (!para.text.trim()) continue;
          let translated = resolveExportTranslation(para, session.lastPageText, config,
            key => this.translationService.getCachedTranslation(key, targetLanguage));
          if (!translated && untranslatedPolicy === 'translate') {
            progress('translating', compiled.length, para.page);
            try {
              const result = await this.translationService.translate(para.text, targetLanguage);
              translated = result.text.trim();
              if (!result.cached) await new Promise(resolve => setTimeout(resolve, 200));
            } catch (err) {
              console.error('Export translation failed', err);
            }
            if (!translated) failures++;
          }
          compiled.push({ original: para.text, translated, page: para.page });
        }
      }
      if (!current()) return;
      progress('compiling');
      const source = notesOnly ? highlights.map(h => h.text).join('\n')
        : compiled.filter(p => p.translated || untranslatedPolicy !== 'skip').map(p => p.original).join('\n');
      const extras = {
        ...config, pdfUri: uri, backlinkScheme: vscode.env.uriScheme, highlights,
        metadata: {
          title, authors: paper?.authors ?? [journal?.firstAuthor, journal?.lastAuthor].filter((a): a is string => !!a),
          journal: journal?.name ?? paper?.venue, doi: paper?.doi ?? journal?.doi ?? session.citationQuery?.doi,
          year: paper?.year ?? journal?.publishYear, targetLanguage, exportedAt: new Date().toISOString(),
          pages: [...(notesOnly ? new Set(highlights.map(h => h.pageNumber)) : selected)].sort((a, b) => a - b)
        },
        skim: (session.triageRecord ?? this.paperTriageService.get(uri, session.fingerprint))?.skims[targetLanguage],
        matchedGlossary: config.includeGlossary ? this.glossaryService.getMatchingTerms(source, targetLanguage) : []
      };
      const result = notesOnly ? compileHighlightsOnlyMarkdown(extras) : compilePaperMarkdown({
        ...extras, paragraphs: compiled, includeOriginal: config.includeOriginal ?? format !== 'chinese',
        quoteOriginal: format === 'markdown'
      });
      if (result.isEmpty) {
        vscode.window.showInformationMessage(t(notesOnly ? 'export.emptyNotes' :
          untranslatedPolicy === 'skip' ? 'export.emptySkip' : 'export.empty'));
        return;
      }
      if (failures) vscode.window.showWarningMessage(t('export.partial', { count: failures }));
      const fileName = buildExportFileName(config.documentName, title, notesOnly ? '-notes' : '-export');
      if (!this.sessionStore.isActive(uri)) {
        session.pendingExport = { requestId, content: result.markdown, fileName };
        return;
      }
      opened = await this.openExportedContent(uri, session, requestId, result.markdown, fileName);
    } catch (err) {
      console.error('Export failed:', err);
      vscode.window.showWarningMessage(t('export.failed'));
    } finally {
      progress(opened ? 'done' : 'reset');
      if (this.displayedExportTask?.requestId === requestId) this.displayedExportTask = null;
      if (current()) session.exportRequestId = null;
    }
  }

  private async handleAiExplain(text: string, snapshot: LanguageSnapshot): Promise<AiExplainPayload> {
    const cloud = await this.translationService.cloudText('explain', text, snapshot.targetLanguage);
    if (cloud !== undefined) {
      if (!this.isLanguageSnapshotCurrent(snapshot)) throw new Error('目标语言已切换');
      return parseExplainOutput(cloud);
    }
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
