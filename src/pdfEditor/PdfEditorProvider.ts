import { track } from '../telemetry';
import * as vscode from 'vscode';
import * as path from 'path';
import type {
  PdfViewerToExtMessage,
  HighlightQuadMap,
  FigurePreviewRequest,
  FigurePreviewResult,
  GetPdfHighlightQuadsMessage,
  TranslateParagraphMessage,
  CopyTextMessage,
  OpenExternalUrlMessage,
  ResolveLocalCitationMessage,
  ExtendBibliographyScanMessage
} from '../types/messages';
import type { TranslationService } from '../services/translationService';
import type { JournalService } from '../services/journalService';
import type { SidePanelProvider, LanguageSnapshot } from '../sidePanel/SidePanelProvider';
import type { HistoryService } from '../services/historyService';
import type { ConfigService } from '../services/configService';
import {
  DocumentSessionStore,
  type DocumentSession,
  hasPageParagraphsChanged,
  matchesSessionPageParagraphs,
  matchesSessionPageRequest,
} from '../services/documentSessionStore';
import type { CitationDocumentState, JournalInfo, SelectionHighlight } from '../types/models';
import { getNonce } from '../utils/nonce';
import { logInfo, logWarn } from '../utils/logger';
import { type DoiMetadata, DoiResolver } from '../services/doiResolver';
import { mergeJournalMetadata } from '../services/journalService';
import { resolveJournalCoverUrl } from '../services/journalCover';
import { mergePaperKeywords } from '../services/keywordExtractor';
import { startProgress, advanceProgress, shouldAbort, summarizeFailure } from '../services/pageTranslateProgress';
import { getDictionary } from '../webviews/sidePanel/i18n/dictionary';
import type { UiLanguageState } from '../types/config';
import { sanitizeHttpsPdfUrl } from '../services/citationHelpers';

/**
 * PDF 自定义编辑器 Provider
 * 处理 .pdf 文件的打开，渲染 PDF.js WebView
 */
export class PdfEditorProvider implements vscode.CustomReadonlyEditorProvider {
  public static readonly viewType = 'chunzen.pdfViewer';

  private translationService: TranslationService;
  private journalService: JournalService;
  private sidePanel: SidePanelProvider;
  private historyService: HistoryService;
  private configService: ConfigService;
  private sessionStore: DocumentSessionStore;
  private context: vscode.ExtensionContext;

  // 每个文档对应的 WebView
  private readonly singleRequests = new Map<string, DocumentSession>();
  private webviews = new Map<string, vscode.WebviewPanel>();
  private panelUris = new Map<vscode.WebviewPanel, vscode.Uri>();
  private activeWebviewPanel: vscode.WebviewPanel | undefined;
  public onActivePdfChanged?: () => void;

  constructor(
    context: vscode.ExtensionContext,
    translationService: TranslationService,
    journalService: JournalService,
    sidePanel: SidePanelProvider,
    historyService: HistoryService,
    configService: ConfigService,
    sessionStore: DocumentSessionStore = new DocumentSessionStore()
  ) {
    this.context = context;
    this.translationService = translationService;
    this.journalService = journalService;
    this.sidePanel = sidePanel;
    this.historyService = historyService;
    this.configService = configService;
    this.sessionStore = sessionStore;
    this.sidePanel.onTranslateParagraphRequested = msg => this.translateParagraph(msg);
  }

  private readonly readyPanels = new WeakSet<vscode.WebviewPanel>();
  private pendingBacklink?: { key: string; page: number };

  public revealOpenPdf(uri: vscode.Uri): boolean {
    const panel = this.webviews.get(uri.toString());
    if (!panel) return false;
    panel.reveal(panel.viewColumn);
    return true;
  }

  public jumpWhenReady(uri: vscode.Uri, page: number) {
    const pending = { key: uri.toString(), page };
    this.pendingBacklink = pending;
    this.flushBacklink();
    if (this.pendingBacklink) setTimeout(() => {
      if (this.pendingBacklink === pending) this.pendingBacklink = undefined;
    }, 30000);
  }

  private flushBacklink() {
    const panel = this.resolveActivePanel();
    const pending = this.pendingBacklink;
    if (!panel || !pending || !this.readyPanels.has(panel) || this.panelUris.get(panel)?.toString() !== pending.key) return;
    this.pendingBacklink = undefined;
    this.jumpToActivePage(pending.page);
  }

  async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken
  ): Promise<vscode.CustomDocument> {
    track('pdf_open');
    return { uri, dispose: () => {} };
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    const uri = document.uri;
    const key = uri.toString();
    this.sessionStore.getOrCreate(key);
    this.webviews.set(key, webviewPanel);
    this.panelUris.set(webviewPanel, uri);
    this.activeWebviewPanel = webviewPanel;
    this.sidePanel.setActivePdf(uri);
    this.onActivePdfChanged?.();

    // Default to open PDF on the left side (ViewColumn.One)
    if (webviewPanel.viewColumn !== vscode.ViewColumn.One) {
      webviewPanel.reveal(vscode.ViewColumn.One);
    }

    webviewPanel.onDidChangeViewState(e => {
      if (e.webviewPanel.active) {
        this.activeWebviewPanel = webviewPanel;
        this.sidePanel.setActivePdf(uri);
        this.onActivePdfChanged?.();
        this.flushBacklink();
      }
    });

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
        vscode.Uri.joinPath(this.context.extensionUri, 'media'),
        vscode.Uri.file(path.dirname(uri.fsPath))
      ]
    };

    webviewPanel.webview.html = this.getHtml(webviewPanel.webview, uri);

    // 接收 WebView 消息
    webviewPanel.webview.onDidReceiveMessage(
      async (msg: PdfViewerToExtMessage) => {
        switch (msg.type) {
          case 'toggle-pdf-fullscreen':
            webviewPanel.reveal(vscode.ViewColumn.One);
            await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
            if (msg.fullscreen === false) {
              this.sidePanel.setActivePdf(uri);
              this.sidePanel.show();
            }
            break;

          case 'open-side-panel':
            this.sidePanel.setActivePdf(uri);
            this.sidePanel.show();
            break;

          case 'open-home':
            await vscode.commands.executeCommand('chunzen.openHome');
            break;

          case 'ui-ready':
            webviewPanel.webview.postMessage({
              type: 'ui-language-changed',
              ...this.getUiLanguageState()
            });
            break;

          case 'ready':
            this.readyPanels.add(webviewPanel);
            this.flushBacklink();
            // WebView 就绪，仅当前活跃文档按用户设置决定是否自动弹出右侧面板
            if (this.sessionStore.isActive(key) && this.configService.getSidePanelConfig().autoOpen) {
              this.sidePanel.show();
            }
            webviewPanel.webview.postMessage({
              type: 'layout-config',
              config: this.configService.getLayoutConfig()
            });
            webviewPanel.webview.postMessage({
              type: 'clear-translations',
              ...this.sidePanel.getLanguageSnapshot()
            });
            webviewPanel.webview.postMessage({
              type: 'sync-citations',
              state: this.sidePanel.getCitationState(key)
            });
            break;

          case 'pdf-fingerprint': {
            this.sidePanel.setDocumentFingerprint(key, msg.fingerprint);
            const savedProfile = this.sidePanel.getSavedLayoutProfile(key);
            if (savedProfile && savedProfile !== 'auto') {
              webviewPanel.webview.postMessage({ type: 'set-layout-profile', profile: savedProfile });
            }
            break;
          }

          case 'layout-profile-state':
            this.sidePanel.updateLayoutProfileState(key, {
              selection: msg.selection,
              resolved: msg.resolved,
              reason: msg.reason
            });
            break;

          case 'triage-identity-resolved':
            this.sidePanel.setTriageIdentityResolved(key, msg.fingerprint);
            break;

          case 'triage-scan-state':
            this.sidePanel.updateTriageScanState(key, msg);
            break;

          case 'triage-scan-result':
            this.sidePanel.updateTriageScanResult(key, msg);
            break;

          case 'dismiss-page-preview':
            if (this.sessionStore.isActive(key)) this.sidePanel.postMessage(msg);
            break;

          case 'pdf-hover':
            if (this.sessionStore.isActive(key)) {
              this.sidePanel.postMessage({
                type: 'pdf-hover',
                id: msg.id,
                scroll: msg.scroll,
                ...(msg.sentenceIndex !== undefined ? { sentenceIndex: msg.sentenceIndex } : {}),
                ...(typeof msg.anchorY === 'number' && Number.isFinite(msg.anchorY) ? { anchorY: msg.anchorY } : {})
              });
            }
            break;

          case 'doi-found':
            // 引文查询不依赖 chunzen.journal.enabled：DOI / arXiv 一出现就独立触发
            if (msg.doi || msg.arxivId) {
              void this.sidePanel.startCitationLookupForDocument(key, {
                doi: msg.doi,
                arxivId: msg.arxivId
              });
            }
            await this.handleDoiFound(key, msg.doi, msg.issn, msg.journal, msg.arxivId, msg.keywords);
            break;

          case 'translate-page-paragraphs':
            await this.handleTranslatePageParagraphs(webviewPanel, key, msg.pageNumber, msg.paragraphs);
            break;

          case 'page-text-loaded': {
            const session = this.sessionStore.get(key);
            const prevPageText = session?.lastPageText;
            const snapshot = this.sidePanel.getLanguageSnapshot();
            const stale =
              (msg.languageEpoch !== undefined && msg.languageEpoch !== snapshot.languageEpoch) ||
              (msg.targetLanguage !== undefined && msg.targetLanguage !== snapshot.targetLanguage);
            const nextPageText = {
              pageNumber: msg.pageNumber,
              paragraphs: msg.paragraphs,
              columnsCount: msg.columnsCount,
              pageImageDataUrl: msg.pageImageDataUrl,
              pageWidth: msg.pageWidth,
              pageHeight: msg.pageHeight,
              targetLanguage: snapshot.targetLanguage,
              languageEpoch: snapshot.languageEpoch,
              translations: stale ? undefined : msg.translations
            };
            if (prevPageText && hasPageParagraphsChanged(prevPageText, nextPageText)) {
              // 翻页或同页段落数量/ID/原文变化时递增本桶翻译运行号，使旧翻译任务立即失效
              this.sessionStore.nextRunId(key);
            }
            this.sidePanel.syncPageText(key, nextPageText);
            break;
          }

          case 'figure-screenshot-captured':
            await this.handleFigureScreenshotCaptured(webviewPanel, msg.pageNumber, msg.dataUrl);
            break;

          case 'figure-screenshot-error':
            vscode.window.showWarningMessage(`图像区域截图失败（第 ${msg.pageNumber} 页）：${msg.reason}`);
            break;

          case 'pdf-pages-text-result':
            await this.sidePanel.handlePdfPagesTextResult(key, msg.paragraphs, msg.requestId, msg.pages, msg.error);
            break;

          case 'pdf-bibliography-extracted':
            this.sidePanel.syncBibliography(key, msg.bibliography);
            break;

          case 'copy-text':
            await this.handlePopoverMessage(key, msg);
            break;

          case 'open-external-url':
            await this.handlePopoverMessage(key, msg);
            break;

          case 'extend-bibliography-scan':
            await this.handlePopoverMessage(key, msg);
            break;

          case 'resolve-local-citation':
            await this.handlePopoverMessage(key, msg);
            break;

          default: {
            const raw = msg as unknown as Record<string, unknown>;
            if (
              raw.type === 'add-highlight' ||
              raw.type === 'delete-highlight' ||
              raw.type === 'update-highlight-note' ||
              raw.type === 'add-term' ||
              raw.type === 'translate-selection' ||
              raw.type === 'ai-explain'
            ) {
              const res = await this.sidePanel.handlePdfAnnotationAction(key, raw);
              if (res) {
                webviewPanel.webview.postMessage(res.payload);
              }
            }
            break;
          }
        }
      },
      undefined,
      this.context.subscriptions
    );

    webviewPanel.onDidDispose(() => {
      this.panelUris.delete(webviewPanel);
      let sameUriPanel: vscode.WebviewPanel | undefined;
      for (const [panel, u] of this.panelUris) {
        if (u.toString() === key) {
          sameUriPanel = panel;
          break;
        }
      }
      if (sameUriPanel) {
        if (this.webviews.get(key) === webviewPanel) {
          this.webviews.set(key, sameUriPanel);
        }
        if (this.activeWebviewPanel === webviewPanel) {
          this.activeWebviewPanel = sameUriPanel;
        }
        this.onActivePdfChanged?.();
        return;
      }
      this.webviews.delete(key);
      if (this.pendingBacklink?.key === key) this.pendingBacklink = undefined;
      const wasActive = this.activeWebviewPanel === webviewPanel || this.sessionStore.isActive(key);
      if (wasActive) {
        this.activeWebviewPanel = undefined;
        const nextPanel = this.resolveActivePanel();
        this.activeWebviewPanel = nextPanel;
        const nextUri = nextPanel ? this.panelUris.get(nextPanel) : undefined;
        // 先切换活跃文档（无剩余 PDF 时触发 syncDocumentState(undefined) 清空侧栏），再释放旧会话桶
        this.sidePanel.setActivePdf(nextUri);
      }
      this.sessionStore.remove(key);
      this.onActivePdfChanged?.();
    });
  }

  private async handleFigureScreenshotCaptured(
    panel: vscode.WebviewPanel,
    pageNumber: number,
    dataUrl: string
  ): Promise<void> {
    const pdfUri = this.panelUris.get(panel);
    if (!pdfUri) {
      vscode.window.showWarningMessage('截图保存失败：未找到当前 PDF 文档路径。');
      return;
    }

    const m = dataUrl.match(/^data:image\/png;base64,(.+)$/);
    if (!m?.[1]) {
      vscode.window.showWarningMessage('截图保存失败：无效的图片数据。');
      return;
    }

    const raw = Buffer.from(m[1], 'base64');
    const baseName = path.basename(pdfUri.fsPath, path.extname(pdfUri.fsPath));
    const dir = path.dirname(pdfUri.fsPath);
    let target = path.join(dir, `${baseName}.p${pageNumber}.png`);

    for (let i = 1; i <= 99; i++) {
      try {
        await vscode.workspace.fs.stat(vscode.Uri.file(target));
        target = path.join(dir, `${baseName}.p${pageNumber}-${i}.png`);
      } catch {
        break;
      }
    }

    await vscode.workspace.fs.writeFile(vscode.Uri.file(target), raw);
    vscode.window.showInformationMessage(`整页高清截图已保存：${path.basename(target)}`);
  }

  /** 将当前活跃（或最近打开）的 PDF 原文切回左侧前台 */
  public revealActivePdf(): boolean {
    const panel = this.resolveActivePanel();
    if (!panel) return false;
    panel.reveal(vscode.ViewColumn.One, true);
    return true;
  }

  public getActivePdfUri(): vscode.Uri | undefined {
    const panel = this.resolveActivePanel();
    return panel ? this.panelUris.get(panel) : undefined;
  }

  private resolveActivePanel(): vscode.WebviewPanel | undefined {
    let panel = this.activeWebviewPanel;
    if (!panel && this.webviews.size > 0) {
      panel = Array.from(this.webviews.values())[0];
    }
    return panel;
  }

  private async handleDoiFound(
    uri: string,
    doi?: string,
    issn?: string,
    journal?: string,
    arxivId?: string,
    pdfKeywords?: string[]
  ): Promise<void> {
    const capturedSession = this.sessionStore.get(uri);
    if (!capturedSession) return;

    const journalCfg = this.configService.getJournalConfig();
    const localKeywords = mergePaperKeywords(pdfKeywords);
    if (localKeywords.length) this.sidePanel.updatePaperKeywords(uri, localKeywords);
    if (!journalCfg.enabled) {
      this.sidePanel.updateJournal(uri, {
        name: journal || (arxivId ? 'arXiv' : ''),
        doi, arxivId, issn, keywords: localKeywords
      });
      return;
    }
    const preferredSource = journalCfg.source;

    let resolvedQuery = issn || journal || doi;
    let paperMeta: DoiMetadata = {};

    // 1. 优先使用 DOI 并在后台解析出准确的 ISSN / 期刊名以及论文元数据
    if (doi) {
      try {
        const metadata = await DoiResolver.resolveDoi(doi);
        paperMeta = metadata;
        if (metadata.issn || metadata.journalName) {
          resolvedQuery = metadata.issn || metadata.journalName;
          console.log(`[ChunZen] DOI 解析成功, 得到的 ISSN/期刊名: "${resolvedQuery}"`);
        }
      } catch (err) {
        console.warn('[ChunZen] DOI 自动解析接口异常:', err);
      }
    }

    if (this.sessionStore.get(uri) !== capturedSession) return;

    const combinedKeywords = mergePaperKeywords(localKeywords, paperMeta.keywords);
    if (paperMeta.keywords?.length) {
      this.sidePanel.updatePaperKeywords(uri, combinedKeywords);
    }

    let info: JournalInfo | undefined;
    if (resolvedQuery) {
      try {
        info = await this.journalService.query(resolvedQuery, preferredSource);
      } catch (err) {
        console.warn('期刊信息查询失败:', err);
      }
      if (this.sessionStore.get(uri) !== capturedSession) return;
    }

    // 即使期刊分区源未收录（如学位论文、预印本或新刊），只要有 DOI / 期刊名 / arXiv / 关键词也构建基础卡片展示
    if (!info && (doi || arxivId || paperMeta.journalName || journal || combinedKeywords.length > 0)) {
      info = {
        name: paperMeta.journalName || journal || (arxivId ? 'arXiv' : ''),
        issn: paperMeta.issn || issn,
        eissn: paperMeta.eissn,
      };
    }

    if (info) {
      const merged = mergeJournalMetadata(info, paperMeta, doi);
      if (arxivId) merged.arxivId = arxivId;
      if (combinedKeywords.length > 0) {
        merged.keywords = mergePaperKeywords(combinedKeywords, merged.keywords);
      }
      if (!merged.coverUrl) {
        merged.coverUrl = resolveJournalCoverUrl({
          issn: merged.issn || issn,
          eissn: merged.eissn,
          doi: merged.doi || doi,
          publisher: merged.publisher,
        });
      }
      this.sidePanel.updateJournal(uri, merged);
    }
  }

  private async translateParagraph({ pdfUri, pageNumber, paragraph }: TranslateParagraphMessage): Promise<void> {
    const snapshot = this.sidePanel.getLanguageSnapshot();
    const session = this.sessionStore.get(pdfUri);
    const panel = this.resolveActivePanel();
    const single = { pdfUri, paragraphId: paragraph.id };
    const fail = (error?: string) => {
      this.sidePanel.syncPageTranslation(pdfUri, {
        pageNumber, translations: [], ...snapshot, single: { ...single, error }
      });
    };
    const sourceText = session?.lastPageText?.paragraphs.find(p => p.id === paragraph.id)?.text;
    if (!panel || !session || sourceText === undefined || !paragraph.text.trim() ||
        !matchesSessionPageRequest(this.panelUris.get(panel)?.toString(), pdfUri, session.lastPageText, pageNumber, [paragraph])) {
      fail();
      return;
    }

    // 请求正文可能已经替换为引用占位符，必须绑定替换前的原文。
    const key = JSON.stringify([pdfUri, snapshot.languageEpoch, snapshot.targetLanguage, pageNumber, paragraph.id, sourceText]);
    if (this.singleRequests.get(key) === session) return;
    this.singleRequests.set(key, session);
    const isCurrent = () => this.sessionStore.get(pdfUri) === session &&
      this.sidePanel.isLanguageSnapshotCurrent(snapshot) &&
      session.lastPageText?.pageNumber === pageNumber &&
      session.lastPageText.paragraphs.some(p => p.id === paragraph.id && p.text === sourceText);
    try {
      const result = await this.translationService.translate(paragraph.text, snapshot.targetLanguage);
      if (!isCurrent()) return;
      const translations = [{ id: paragraph.id, translatedText: result.text }];
      this.sidePanel.syncPageTranslation(pdfUri, { pageNumber, translations, ...snapshot, single });
      panel.webview.postMessage({
        type: 'translate-page-paragraphs-result', pageNumber,
        translations: [{ ...translations[0], sourceText }], ...snapshot
      });
      this.historyService.add(paragraph.text, result.text, result.engine);
    } catch (err) {
      if (isCurrent()) fail(err instanceof Error ? err.message : String(err));
    } finally {
      // 同 URI 重新打开后，旧请求不能清掉新会话的去重记录。
      if (this.singleRequests.get(key) === session) this.singleRequests.delete(key);
    }
  }

  private async handleTranslatePageParagraphs(
    webviewPanel: vscode.WebviewPanel,
    uri: string,
    pageNumber: number,
    paragraphs: Array<{ id: string; text: string }>
  ): Promise<void> {
    const capturedSession = this.sessionStore.getOrCreate(uri);
    const page = capturedSession.lastPageText;
    if (!page || !matchesSessionPageParagraphs(page, pageNumber, paragraphs)) return;
    const sources = new Map(page.paragraphs.map(p => [p.id, p.text]));
    const runId = this.sessionStore.nextRunId(uri);
    // 请求级语言快照：整个整页翻译任务使用同一语言与 epoch
    const snapshot = this.sidePanel.getLanguageSnapshot();
    const isRunValid = () =>
      this.sessionStore.get(uri) === capturedSession &&
      this.sessionStore.isCurrentRun(uri, runId) &&
      this.sidePanel.isLanguageSnapshotCurrent(snapshot);

    let progress = startProgress(pageNumber, paragraphs.length);
    // 连续失败熔断：密钥无效/引擎全挂时不再逐段撞墙
    const MAX_CONSECUTIVE_FAILURES = 3;

    const pushUpdate = (
      batch: Array<{ id: string; translatedText: string }>,
      streaming: boolean
    ) => {
      if (!isRunValid()) return;
      webviewPanel.webview.postMessage({
        type: 'translate-page-paragraphs-result',
        pageNumber,
        translations: batch.map(item => ({ ...item, sourceText: sources.get(item.id)! })),
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch
      });
      this.sidePanel.syncPageTranslation(uri, {
        pageNumber,
        translations: batch,
        streaming,
        progress: { current: progress.current, total: progress.total },
        ...snapshot
      });
    };

    let pending: Array<{ id: string; translatedText: string }> = [];
    let lastPushAt = 0;

    let aborted = false;
    for (const para of paragraphs) {
      if (!isRunValid()) return; // 已被新的整页翻译取代或文档已关闭

      if (!para.text.trim()) {
        pending.push({ id: para.id, translatedText: '' });
        progress = advanceProgress(progress, { ok: true });
        continue;
      }

      let result;
      try {
        result = await this.translationService.translate(para.text, snapshot.targetLanguage);
      } catch (err) {
        if (!isRunValid()) return;
        const errMsg = err instanceof Error ? err.message : String(err);
        progress = advanceProgress(progress, { ok: false, error: errMsg });
        // 失败段落也立即推送进度，让进度条继续走
        pushUpdate([], true);
        lastPushAt = Date.now();
        if (shouldAbort(progress, MAX_CONSECUTIVE_FAILURES)) {
          aborted = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      if (!isRunValid()) return;

      progress = advanceProgress(progress, { ok: true });
      pending.push({ id: para.id, translatedText: result.text });
      this.historyService.add(para.text, result.text, result.engine);

      // 缓存命中零成本，攒一批推；真实请求每条立即推，形成逐段浮现效果。
      // 距上次推送不足 80ms 时也合并，避免缓存全命中时消息刷屏。
      if (result.cached && Date.now() - lastPushAt < 80) {
        continue;
      }
      pushUpdate(pending, true);
      pending = [];
      lastPushAt = Date.now();

      if (!result.cached) {
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }

    if (!isRunValid()) return;
    if (pending.length > 0) {
      pushUpdate(pending, true);
    }
    // 结束帧：清掉 streaming 标记，让面板退出流式状态
    pushUpdate([], false);

    const successCount = progress.current - progress.failed;
    if (aborted) {
      logWarn(
        `[PageTranslate] 整页翻译已熔断 page=${pageNumber} success=${successCount} failed=${progress.failed} total=${progress.total}`
      );
    } else if (progress.failed > 0) {
      logWarn(
        `[PageTranslate] 整页翻译完成（部分失败） page=${pageNumber} success=${successCount} failed=${progress.failed} total=${progress.total}`
      );
    } else {
      logInfo(
        `[PageTranslate] 整页翻译完成 page=${pageNumber} success=${successCount} failed=${progress.failed} total=${progress.total}`
      );
    }

    const failure = summarizeFailure(progress);
    if (failure) {
      webviewPanel.webview.postMessage({
        type: 'translate-page-paragraphs-error',
        pageNumber,
        message: failure
      });
      if (this.sessionStore.isActive(uri)) {
        this.sidePanel.showError(failure);
      }
    }
  }

  /** 目标语言有效值变更：清空所有 PDF viewer 页翻译缓存（会话译文与 runId 已由 SidePanel 统一清理） */
  public handleTargetLanguageChanged(snapshot: LanguageSnapshot): void {
    for (const panel of this.panelUris.keys()) {
      panel.webview.postMessage({
        type: 'clear-translations',
        targetLanguage: snapshot.targetLanguage,
        languageEpoch: snapshot.languageEpoch
      });
    }
  }

  private getUiLanguageState(): UiLanguageState {
    return {
      uiLanguage: this.configService.getUiLanguage(),
      resolvedUiLanguage: this.configService.getResolvedUiLanguage()
    };
  }

  /**
   * 界面语言变更广播：遍历所有已打开 panel（含同 URI 多 panel），
   * 只更新文案，不重载 Webview、不清空页缓存、不动翻译状态。
   */
  public syncUiLanguageToAllViewers(): void {
    const state = this.getUiLanguageState();
    for (const panel of this.panelUris.keys()) {
      panel.webview.postMessage({ type: 'ui-language-changed', ...state });
    }
  }

  public async translateActivePage(
    pageNumber: number,
    paragraphs: Array<{ id: string; text: string }>,
    requestPdfUri?: string
  ): Promise<void> {
    const panel = this.resolveActivePanel();
    const pdfUri = panel ? this.panelUris.get(panel) : undefined;
    if (!panel || !pdfUri) {
      logWarn(`[PageTranslate] 跳过翻译请求（无活跃 PDF 编辑器） page=${pageNumber}`);
      vscode.window.showWarningMessage('未检测到活动的 PDF 编辑器，请确保 PDF 编辑器处于打开状态。');
      this.sidePanel.clearPageTranslationLoading(pageNumber);
      return;
    }
    const key = pdfUri.toString();
    const session = this.sessionStore.get(key);
    if (!session || paragraphs.length === 0 || !matchesSessionPageRequest(key, requestPdfUri, session.lastPageText, pageNumber, paragraphs)) {
      logWarn(`[PageTranslate] 跳过翻译请求（来源文档或页面段落不匹配） page=${pageNumber}`);
      this.sidePanel.clearPageTranslationLoading(pageNumber);
      return;
    }

    logInfo(`[PageTranslate] 开始整页翻译 page=${pageNumber} paragraphs=${paragraphs.length}`);
    // Instruct the active webview panel to show translation loading state
    panel.webview.postMessage({
      type: 'translate-page-paragraphs-loading',
      pageNumber
    });
    await this.handleTranslatePageParagraphs(panel, key, pageNumber, paragraphs);
  }

  public hoverActivePageElement(id?: string, scroll?: boolean, sentenceIndex?: number): void {
    const panel = this.resolveActivePanel();
    if (panel) {
      panel.webview.postMessage({
        type: 'sync-panel-hover',
        id,
        scroll,
        ...(sentenceIndex !== undefined ? { sentenceIndex } : {})
      });
    } else {
      console.warn('[Extension] PdfEditorProvider hoverActivePageElement, no activeWebviewPanel or other panels found to send sync-panel-hover.');
    }
  }

  public setActiveLayoutProfile(profile: string): void {
    const panel = this.resolveActivePanel();
    if (!panel) return;
    panel.webview.postMessage({
      type: 'set-layout-profile',
      profile
    });
  }

  public async refreshActivePageText(): Promise<void> {
    const panel = this.resolveActivePanel();
    if (!panel) {
      vscode.window.showWarningMessage('未检测到活动的 PDF 编辑器，请确保 PDF 编辑器处于打开状态。');
      return;
    }
    panel.webview.postMessage({
      type: 'trigger-page-text-extract',
      layoutConfig: this.configService.getLayoutConfig()
    });
  }

  public jumpToActivePage(
    request: number | { pageNumber: number; citationKey?: string; citationText?: string },
    citationKey?: string,
    citationText?: string
  ): void {
    const payload = typeof request === 'number'
      ? { pageNumber: request, citationKey, citationText }
      : request;
    const panel = this.resolveActivePanel();
    if (panel) {
      panel.webview.postMessage({
        type: 'jump-to-page',
        ...payload
      });
    }
  }

  public findAndJumpToCaption(query: string): void {
    const panel = this.resolveActivePanel();
    if (panel) {
      panel.webview.postMessage({
        type: 'find-and-jump-to-caption',
        query
      });
    }
  }

  public async captureActiveFigureScreenshot(): Promise<void> {
    const panel = this.resolveActivePanel();
    if (!panel) {
      vscode.window.showWarningMessage('未检测到活动的 PDF 编辑器，请确保 PDF 编辑器处于打开状态。');
      return;
    }

    panel.webview.postMessage({ type: 'capture-figure-screenshot' });
  }

  public async requestFigurePreview(request: FigurePreviewRequest): Promise<FigurePreviewResult> {
    const panel = request.pdfUri ? this.webviews.get(request.pdfUri) : this.resolveActivePanel();
    const failure = (reason: string): FigurePreviewResult => ({
      ...request, type: 'figure-preview-result', ok: false, reason
    });
    if (!panel) return failure('unavailable');

    const subscriptions: vscode.Disposable[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<FigurePreviewResult>((resolve, reject) => {
        timer = setTimeout(() => resolve(failure('timeout')), 15000);
        subscriptions.push(panel.onDidDispose(() => resolve(failure('unavailable'))));
        subscriptions.push(panel.webview.onDidReceiveMessage((msg: PdfViewerToExtMessage) => {
          if (msg.type === 'figure-preview-result' && msg.requestId === request.requestId &&
              msg.pdfUri === request.pdfUri) resolve(msg);
        }));
        panel.webview.postMessage(request).then(sent => { if (!sent) resolve(failure('unavailable')); }, reject);
      });
    } catch {
      return failure('unavailable');
    } finally {
      clearTimeout(timer);
      subscriptions.forEach(sub => sub.dispose());
    }
  }

  public async getPdfHighlightQuads(uri: string, requestId: number, highlights: SelectionHighlight[]): Promise<HighlightQuadMap> {
    const panel = this.webviews.get(uri);
    const targets = highlights.filter(h => h.color !== 'none').map(({ id, pageNumber, text }) => ({ id, pageNumber, text }));
    if (!panel || !targets.length) return {};
    const request: GetPdfHighlightQuadsMessage = { type: 'get-pdf-highlight-quads', requestId, highlights: targets };
    const subscriptions: vscode.Disposable[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<HighlightQuadMap>((resolve, reject) => {
        timer = setTimeout(() => resolve({}), 8000);
        subscriptions.push(panel.onDidDispose(() => resolve({})));
        subscriptions.push(panel.webview.onDidReceiveMessage((msg: PdfViewerToExtMessage) => {
          if (msg.type === 'pdf-highlight-quads-result' && msg.requestId === requestId) resolve(msg.resolvedQuads);
        }));
        panel.webview.postMessage(request).then(sent => { if (!sent) resolve({}); }, reject);
      });
    } finally {
      clearTimeout(timer);
      subscriptions.forEach(sub => sub.dispose());
    }
  }

  public getPdfPagesText(pdfUri: string, requestId: number, scope: 'read' | 'all' | 'custom', customRange?: string, pagesOnly?: boolean): Thenable<boolean> {
    const panel = this.webviews.get(pdfUri);
    if (!panel) return Promise.resolve(false);
    return panel.webview.postMessage({
      type: 'get-pdf-pages-text',
      pagesOnly,
      requestId,
      scope,
      customRange
    });
  }

  public syncLayoutConfigToAllViewers(): void {
    const layoutConfig = this.configService.getLayoutConfig();
    for (const panel of this.panelUris.keys()) {
      panel.webview.postMessage({
        type: 'layout-config',
        config: layoutConfig
      });
    }
  }

  /** 把某文档的高亮/想法数据同步给该文档的 PDF 阅读器（左侧精读原文模式用） */
  public syncHighlightsToViewer(uri: string, highlights: SelectionHighlight[]): void {
    for (const [panel, panelUri] of this.panelUris.entries()) {
      if (panelUri.toString() === uri) {
        panel.webview.postMessage({ type: 'sync-highlights', pdfUri: uri, highlights });
      }
    }
  }

  /** 把某文档的最新引文状态同步给该文档的所有 PDF 阅读器 panel（Inline Citation Popover 数据源） */
  public syncCitationStateToViewer(uri: string, state: CitationDocumentState | null): void {
    for (const [panel, panelUri] of this.panelUris.entries()) {
      if (panelUri.toString() === uri) {
        panel.webview.postMessage({ type: 'sync-citations', state });
      }
    }
  }

  /** 向指定 URI 的 PDF 阅读器发送图例定位高亮（按 URI 定向，不依赖当前活跃面板） */
  public jumpToCaptionInViewer(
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
  ): boolean {
    let sent = false;
    for (const [panel, panelUri] of this.panelUris.entries()) {
      if (panelUri.toString() === uri) {
        panel.webview.postMessage({ type: 'triage-jump-caption', ...payload });
        sent = true;
      }
    }
    return sent;
  }

  public requestTriageRescan(uri: string): boolean {
    let sent = false;
    for (const [panel, panelUri] of this.panelUris.entries()) {
      if (panelUri.toString() === uri) {
        panel.webview.postMessage({ type: 'triage-rescan' });
        sent = true;
      }
    }
    return sent;
  }

  public syncCitationLlmResultToViewer(
    uri: string,
    result: { ok: boolean; key: string; index?: number; error?: string; errorCode?: 'no-llm' | 'llm-failed' }
  ): void {
    for (const [panel, panelUri] of this.panelUris.entries()) {
      if (panelUri.toString() === uri) {
        panel.webview.postMessage({ type: 'citation-llm-result', ...result });
      }
    }
  }

  /**
   * 处理 PDF 阅读器 Inline Citation Popover 发出的消息。
   * 所有结果都按 documentKey（当前面板 URI）回传，不依赖 activePdfUri。
   */
  public async handlePopoverMessage(
    documentKey: string,
    msg: CopyTextMessage | OpenExternalUrlMessage | ResolveLocalCitationMessage | ExtendBibliographyScanMessage
  ): Promise<void> {
    switch (msg.type) {
      case 'copy-text':
        try {
          await vscode.env.clipboard.writeText(msg.text);
        } catch {
          vscode.window.showWarningMessage('复制到剪贴板失败');
        }
        return;

      case 'open-external-url': {
        const safeUrl = sanitizeHttpsPdfUrl(msg.url);
        if (!safeUrl) {
          vscode.window.showWarningMessage('已拒绝不安全的链接（仅允许 HTTPS 公共地址）');
          return;
        }
        try {
          await vscode.env.openExternal(vscode.Uri.parse(safeUrl));
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          vscode.window.showWarningMessage(`打开外部链接失败：${detail}`);
        }
        return;
      }

      case 'extend-bibliography-scan':
        this.requestBibliographyExtraction(true, documentKey);
        return;

      case 'resolve-local-citation':
        try {
          await this.sidePanel.resolveLocalCitationForDocument(documentKey, msg.key, msg.index);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          this.syncCitationLlmResultToViewer(documentKey, {
            ok: false,
            key: msg.key,
            index: msg.index,
            error: detail,
            errorCode: 'llm-failed'
          });
        }
        return;
    }
  }

  /** 重新提取参考文献（extended=true 时扫描全文）；指定 targetUri 时仅针对该文档的 panel */
  public requestBibliographyExtraction(extended = false, targetUri?: string): void {
    if (targetUri) {
      for (const [panel, panelUri] of this.panelUris.entries()) {
        if (panelUri.toString() === targetUri) {
          panel.webview.postMessage({ type: 'request-bibliography-extract', extended });
        }
      }
      return;
    }
    const panel = this.resolveActivePanel();
    if (!panel) return;
    panel.webview.postMessage({ type: 'request-bibliography-extract', extended });
  }

  private getHtml(webview: vscode.Webview, pdfUri: vscode.Uri): string {
    const pdfSrc = webview.asWebviewUri(pdfUri);
    const viewerJsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'pdfViewer.js')
    );
    const viewerCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'pdfViewer.css')
    );
    // PDF.js 随扩展分发（见 webpack.config.js 的 STATIC_ASSETS），版本由 lockfile
    // 决定，不再从 CDN 拉取。worker 必须独立分发，cmaps/standard_fonts 是
    // CJK 字形与标准字体回退的数据文件。
    const assetUri = (relative: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'pdfjs', relative));
    const libUri = assetUri('pdf.min.js');
    const workerUri = assetUri('pdf.worker.min.js');
    const cmapsUri = assetUri('cmaps');
    const fontsUri = assetUri('standard_fonts');
    const nonce = getNonce();
    const uiLanguage = this.configService.getResolvedUiLanguage();
    const dict = getDictionary(uiLanguage);

    return /* html */ `<!DOCTYPE html>
<html lang="${uiLanguage}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none';
             connect-src ${webview.cspSource} https: http:;
             style-src ${webview.cspSource} 'unsafe-inline' https://fonts.googleapis.com;
             font-src ${webview.cspSource} https://fonts.gstatic.com;
             script-src 'nonce-${nonce}' ${webview.cspSource};
             worker-src ${webview.cspSource} blob:;
             img-src ${webview.cspSource} blob: data:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="${viewerCssUri}">
  <!--
    Inter 走 media="print" + onload 非阻塞装载。CSS @import 与普通 <link>
    都是阻塞渲染的：实测 webview 首屏从 ~250ms 被拖到 1.3–2.7s，断网时
    更是等到超时才出图。代价是字体可能在首帧后才换上来——比白屏好。
  -->
  <link id="font-link" rel="stylesheet" media="print"
        href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&amp;display=swap">
  <title>${dict['pdf.title']}</title>
</head>
<body>
  <div id="toolbar">
    <div class="toolbar-left">
      <button id="btn-home" data-tooltip="${dict['tabs.home']}" aria-label="${dict['tabs.home']}">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-home"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
      </button>
      <button id="btn-outline" title="${dict['pdf.toolbar.outline']}">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-menu"><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/></svg>
      </button>
      <div class="view-mode-switch" role="group" aria-label="View mode">
        <button id="btn-mode-pdf" class="active" type="button" aria-pressed="true" data-tooltip="${dict['pdf.toolbar.modePdfTip']}" aria-label="${dict['pdf.toolbar.modePdfTip']}">${dict['pdf.toolbar.modePdf']}</button>
        <button id="btn-mode-reflow" type="button" aria-pressed="false" data-tooltip="${dict['pdf.toolbar.modeReflowTip']}" aria-label="${dict['pdf.toolbar.modeReflowTip']}">${dict['pdf.toolbar.modeReflow']}</button>
      </div>
      <div style="width: 1px; height: 16px; background: var(--toolbar-border); margin: 0 4px;"></div>
      <button id="btn-prev" title="${dict['pdf.toolbar.prev']}">‹</button>
      <span id="page-info">
        <input id="page-input" type="number" min="1" value="1">
        <span id="page-total">/ ?</span>
      </span>
      <button id="btn-next" title="${dict['pdf.toolbar.next']}">›</button>
    </div>
    <div class="toolbar-center">
      <span id="pdf-title" class="pdf-title"></span>
    </div>
    <div class="toolbar-right">
      <button id="btn-zoom-out" title="${dict['pdf.toolbar.zoomOut']}">−</button>
      <span id="zoom-level">100%</span>
      <button id="btn-zoom-in" title="${dict['pdf.toolbar.zoomIn']}">+</button>
      <button id="btn-fit" data-tooltip="${dict['pdf.toolbar.fit']}" aria-label="${dict['pdf.toolbar.fit']}">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-move-horizontal"><polyline points="18 8 22 12 18 16"/><polyline points="6 8 2 12 6 16"/><line x1="2" y1="12" x2="22" y2="12"/></svg>
      </button>
      <div style="width: 1px; height: 16px; background: var(--toolbar-border); margin: 0 4px;"></div>
      <button id="btn-capture" data-tooltip="${dict['pdf.toolbar.captureShort']}" aria-label="${dict['pdf.toolbar.capture']}">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-camera"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>
      </button>
      <button id="btn-fullscreen" data-tooltip="${dict['pdf.toolbar.fullscreenShort']}" aria-label="${dict['pdf.toolbar.fullscreen']}">
        <svg id="fullscreen-svg" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-maximize-2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
      </button>
    </div>
  </div>

  <div id="main-layout">
    <div id="nav-history-pill" role="group" aria-label="${dict['pdf.toolbar.navBack']}">
      <button id="btn-nav-back" type="button" class="nav-pill-btn" title="${dict['pdf.toolbar.navBack']} (Alt+←)" aria-label="${dict['pdf.toolbar.navBack']}" disabled>↶</button>
      <span class="nav-pill-divider" aria-hidden="true"></span>
      <button id="btn-nav-forward" type="button" class="nav-pill-btn" title="${dict['pdf.toolbar.navForward']} (Alt+→)" aria-label="${dict['pdf.toolbar.navForward']}" disabled>↷</button>
    </div>
    <div id="outline-sidebar" class="hidden">
      <div id="outline-header" class="outline-header">${dict['pdf.outline.title']}</div>
      <div id="outline-tree"></div>
    </div>
    <div id="pdf-container">
      <canvas id="pdf-canvas"></canvas>
      <div id="text-layer"></div>
      <div id="sentence-highlight"></div>
    </div>
    <div id="reflow-container" class="hidden"></div>
    <button id="edge-prev-page" class="edge-page-btn edge-page-prev" type="button" aria-label="${dict['pdf.toolbar.prev']}" title="${dict['pdf.toolbar.prev']}">‹</button>
    <button id="edge-next-page" class="edge-page-btn edge-page-next" type="button" aria-label="${dict['pdf.toolbar.next']}" title="${dict['pdf.toolbar.next']}">›</button>
  </div>

  <div id="loading-overlay">
    <div class="spinner"></div>
    <div class="loading-text">${dict['pdf.loading.reading']}</div>
  </div>

  <script nonce="${nonce}">
    // @import 与普通 <link> 都阻塞首帧：media="print" 让浏览器不把它算作
    // 渲染阻塞样式表，等真正下载完再切成 all，切换时已无网络等待。
    // 内联 onload 处理器会被 CSP script-src 拦下，所以用带 nonce 的脚本。
    (function () {
      var link = document.getElementById('font-link');
      if (!link) return;
      // 缓存命中时样式表可能在脚本执行前就解析完，load 已经错过；
      // link.sheet 非 null 即表示已解析，此时直接切 all 不必再等事件。
      var done = false;
      var flip = function () { if (!done) { done = true; link.media = 'all'; } };
      if (link.sheet) { flip(); return; }
      link.addEventListener('load', flip);
    })();
  </script>
  <script nonce="${nonce}" src="${libUri}"></script>
  <script nonce="${nonce}">
    window.PDF_SRC = "${pdfSrc}";
    window.PDFJS_WORKER = "${workerUri}";
    window.PDFJS_CMAPS = "${cmapsUri}/";
    window.PDFJS_FONTS = "${fontsUri}/";
  </script>
  <script nonce="${nonce}" src="${viewerJsUri}"></script>
</body>
</html>`;
  }
}
