import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import { lstat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { ConfigService } from '../services/configService';
import type { PaperTriageService } from '../services/paperTriageService';
import type { TopicWatchService } from '../services/topicWatchService';
import type { RetractionWatchService } from '../services/retractionWatchService';
import { TopicTrackerService } from '../services/topicTrackerService';
import { getTopicRuleKey } from '../services/topicWatchRules';
import { downloadPaper, testSource } from '../services/paperDownloadService';
import { findLocalMatch, recordDownloadedPaper, scanLibrary } from '../services/localLibraryService';
import type { DownloadTaskState, LocalPaperEntry, TopicAutoCheckInterval, TopicPaper } from '../types/models';
import type { HomeOptions, HomeToExtMessage, ExtToHomeMessage } from '../types/messages';
import { directory, headersFor, saveSettings, settings } from './downloadSettings';

const recentKey = 'chunzen.home.recent';
type DownloadRequest = Extract<HomeToExtMessage, { type: 'home-download-paper' }>;

export class HomePanelProvider implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private ready = false;
  private maximized = false;
  private pending: HomeOptions = {};
  private controllers = new Map<string, AbortController>();
  private tasks = new Map<string, DownloadTaskState>();
  private lifetime = new AbortController();
  private refreshing = false;
  private scanSequence = 0;
  private lastResult?: { requestId: number; papers: TopicPaper[] };
  entries: LocalPaperEntry[] = [];
  scanFailed = false;
  onReturnToReaderRequested?: () => void;
  onUnreadCountChanged?: () => void;
  onLibraryChanged?: () => void;
  getFingerprint?: (uri: string) => string | undefined;
  onTriageChanged?: (uri: string) => void;

  constructor(
    private context: vscode.ExtensionContext,
    private config: ConfigService,
    private watches: TopicWatchService,
    private triage: PaperTriageService,
    private retractions?: () => Promise<RetractionWatchService>
  ) {}

  get language() {
    return this.config.getResolvedUiLanguage();
  }
  get directory() {
    return directory();
  }
  get recent() {
    const paths = this.context.globalState.get<string[]>(recentKey, []);
    const marked = this.triage
      .list()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .flatMap((r) => {
        try {
          const uri = vscode.Uri.parse(r.pdfUri);
          return uri.scheme === 'file' && /\.pdf$/i.test(uri.fsPath) ? [uri.fsPath] : [];
        } catch {
          return [];
        }
      });
    return [
      ...new Set([...paths, ...this.entries.filter((e) => e.lastOpenedAt).map((e) => e.filePath), ...marked]),
    ].slice(0, 6);
  }
  noteReading(uri?: vscode.Uri) {
    if (uri?.scheme !== 'file' || this.context.globalState.get<string[]>(recentKey, [])[0] === uri.fsPath)
      return;
    const paths = [
      uri.fsPath,
      ...this.context.globalState.get<string[]>(recentKey, []).filter((p) => p !== uri.fsPath),
    ].slice(0, 6);
    void this.context.globalState.update(recentKey, paths).then(
      () => this.onLibraryChanged?.(),
      () => undefined
    );
  }

  private ensureMaximized() {
    if (!this.maximized && vscode.window.tabGroups.all.length > 1) {
      this.maximized = true;
      void vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
    }
  }

  show(options: HomeOptions = {}) {
    this.pending = options;
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
      this.ensureMaximized();
      if (this.ready) this.navigate();
      return;
    }
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel('chunzen.home', '春蝉主页', vscode.ViewColumn.One, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [dist, media],
    });
    this.panel = panel;
    this.maximized = false;
    panel.iconPath = vscode.Uri.joinPath(media, 'cicada-icon.svg');
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.ready = false;
      this.maximized = false;
      this.lastResult = undefined;
    });
    panel.onDidChangeViewState(() => {
      if (panel.visible && this.ready) void this.scan();
    });
    const view = panel.webview;
    view.onDidReceiveMessage(
      (msg: HomeToExtMessage) =>
        void this.handle(msg).catch(() => this.post({ type: 'home-operation-failed' }))
    );
    const nonce = randomBytes(24).toString('base64');
    const asset = (name: string) => view.asWebviewUri(vscode.Uri.joinPath(dist, name));
    view.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.cspSource}; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="${asset('home.css')}"></head>
      <body><div id="root"></div><script nonce="${nonce}" src="${asset('home.js')}"></script></body></html>`;
    this.ensureMaximized();
  }

  private post(message: ExtToHomeMessage) {
    void this.panel?.webview.postMessage(message).then(undefined, () => undefined);
  }
  private navigate() {
    const { tab, query, openSettings } = this.pending;
    this.post({ type: 'home-navigate', tab, query, openSettings });
    this.pending = {};
  }
  private get interval() {
    return vscode.workspace
      .getConfiguration('chunzen.topicTracker')
      .get<TopicAutoCheckInterval>('defaultCheckInterval', 'manual');
  }
  async syncConfig() {
    if (!this.panel) return;
    const config = await settings();
    if (!this.panel) return;
    this.panel.title = this.language === 'en' ? 'ChunZen Home' : '春蝉主页';
    this.post({
      type: 'home-init-state',
      tab: this.pending.tab ?? 'discover',
      theme: this.config.getLayoutConfig().theme,
      language: this.language,
      settings: config,
      queries: this.watches.list(),
      defaultCheckInterval: this.interval,
      downloads: [...this.tasks.values()],
    });
  }
  syncWatches() {
    const feed = this.watches.getFeedState();
    this.post({
      type: 'home-watch-state',
      queries: this.watches.list(),
      totalUnreadCount: feed.totalUnreadCount,
      todayCount: feed.todayCount,
      revision: feed.revision,
    });
    this.post({
      type: 'home-feed-state',
      revision: feed.revision,
      entries: feed.entries,
      totalUnreadCount: feed.totalUnreadCount,
      todayCount: feed.todayCount,
    });
    this.onUnreadCountChanged?.();
  }
  private async tracker() {
    const { openalexApiKey, semanticScholarApiKey } = this.config.getAcademicDataConfig();
    return new TopicTrackerService({
      openalexApiKey,
      semanticScholarApiKey,
      retractionWatch: await this.retractions?.(),
    });
  }
  async runScheduledTopicChecks(all = false) {
    if (this.refreshing || this.lifetime.signal.aborted) return;
    this.refreshing = true;
    const { signal } = this.lifetime;
    const list = all ? this.watches.list() : this.watches.getDueForAutoCheck(Date.now());
    let failed = 0;
    this.post({ type: 'home-refresh-state', refreshing: true, failed });
    try {
      for (const [index, w] of list.entries()) {
        if (index) await delay(3000, undefined, { signal }).catch(() => undefined);
        if (signal.aborted) break;
        const current = (all ? this.watches.list() : this.watches.getDueForAutoCheck()).find(
          (q) => q.id === w.id
        );
        if (!current) continue;
        try {
          const spec = {
            query: current.query,
            kind: current.kind,
            keywords: current.keywords,
            excludeTerms: current.excludeTerms,
            issns: current.issns,
            authors: current.authors,
          };
          const expectedKey = getTopicRuleKey(spec);
          const expectedRevision = current.ruleRevision ?? 0;
          const result = await (await this.tracker()).searchBySpec(spec, 'newest');
          if (signal.aborted) break;
          if (!result.sources.some((s) => s.status === 'ok')) {
            failed++;
            continue;
          }
          if (
            this.watches
              .list()
              .some(
                (q) =>
                  q.id === current.id &&
                  (q.ruleRevision ?? 0) === expectedRevision &&
                  getTopicRuleKey(q) === expectedKey
              )
          ) {
            await this.watches.recordCheckResult({
              watchId: current.id,
              ruleRevision: expectedRevision,
              papers: result.papers,
            });
          }
        } catch {
          failed++;
        }
      }
    } finally {
      this.refreshing = false;
      this.post({ type: 'home-refresh-state', refreshing: false, failed: all ? failed : 0 });
    }
  }

  async scan() {
    const seq = ++this.scanSequence;
    const result = await scanLibrary(directory(), this.triage.list()).catch(() => undefined);
    if (seq !== this.scanSequence || this.lifetime.signal.aborted) return;
    this.scanFailed = !result;
    this.entries = result?.entries ?? [];
    if (result) {
      const files = new Set(this.entries.map((entry) => entry.filePath));
      for (const [id, task] of this.tasks) {
        if (task.localPath && !files.has(task.localPath)) {
          this.tasks.delete(id);
          this.post({ type: 'home-download-state', task: { paperId: id, status: 'idle' } });
        }
      }
    }
    this.post({
      type: 'home-library-state',
      entries: this.entries,
      folderCounts: result?.folderCounts ?? {},
      recent: this.recent,
      errorMessage: result ? undefined : 'library.scanFailed',
    });
    this.matchLocal();
    this.onLibraryChanged?.();
  }
  private matchLocal() {
    if (!this.lastResult) return;
    const { requestId, papers } = this.lastResult;
    const template = vscode.workspace.getConfiguration('chunzen.library').get<string>('filenameTemplate');
    const paths: Record<string, string> = {};
    for (const paper of papers) {
      const entry = findLocalMatch(paper, this.entries, template);
      if (entry) paths[paper.id] = entry.filePath;
    }
    this.post({ type: 'home-local-matches', requestId, paths });
  }

  async pickPdf() {
    const [uri] =
      (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { PDF: ['pdf'] } })) ?? [];
    if (uri) await this.open(uri.fsPath);
  }

  private open(file: string) {
    if (!/\.pdf$/i.test(file)) throw Error();
    this.maximized = false;
    return vscode.commands.executeCommand(
      'vscode.openWith',
      vscode.Uri.file(file),
      'chunzen.pdfViewer',
      vscode.ViewColumn.One
    );
  }
  private external(raw?: string) {
    if (!raw || !/^https:\/\//i.test(raw)) throw Error();
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) throw Error();
    return vscode.env.openExternal(vscode.Uri.parse(url.href, true));
  }

  private async download({ paper, topic, openAfterDownload }: DownloadRequest) {
    const paperId = paper.id;
    if (this.controllers.has(paperId)) return;
    const controller = new AbortController();
    this.controllers.set(paperId, controller);
    const emit = (task: DownloadTaskState) => {
      this.tasks.set(paperId, task);
      this.post({ type: 'home-download-state', task });
    };
    emit({ paperId, status: 'downloading' });
    try {
      const cfg = await settings();
      let downloadDir = cfg.downloadDir;
      if (cfg.groupByTopic && topic) {
        const folder = Array.from(topic.trim().replace(/[/\\:*?"<>|\p{Cc}]/gu, '_'))
          .slice(0, 54)
          .join('')
          .replace(/^[. ]+|[. ]+$/g, '');
        if (folder) {
          downloadDir = path.join(downloadDir, folder);
          const stat = await lstat(downloadDir).catch((err) => {
            if (err.code !== 'ENOENT') throw err;
          });
          if (stat && !stat.isDirectory()) throw Error();
        }
      }
      const secretHeaders = Object.fromEntries(
        await Promise.all(
          cfg.sources
            .filter((s) => s.enabled && s.hasSecretHeaders)
            .map(async (s) => [s.id, await headersFor(s)])
        )
      );
      let last = 0;
      const result = await downloadPaper({
        ...cfg,
        downloadDir,
        paper,
        secretHeaders,
        signal: controller.signal,
        onProgress: (bytes, total) => {
          if (Date.now() - last < 100) return;
          last = Date.now();
          emit({
            paperId,
            status: 'downloading',
            progress: total ? Math.min(100, (100 * bytes) / total) : undefined,
          });
        },
      });
      if (!result.ok) {
        if (result.reason === 'needs-auth')
          emit({ paperId, status: 'needs-auth', authUrl: result.authUrl, sourceName: result.sourceName });
        else emit({ paperId, status: result.reason === 'aborted' ? 'idle' : 'error' });
        return;
      }
      const { localPath, sourceName } = result;
      await recordDownloadedPaper(cfg.downloadDir, { ...paper, filePath: localPath, sourceName }).catch(() =>
        this.post({ type: 'home-operation-failed' })
      );
      emit({ paperId, status: 'downloaded', localPath, sourceName });
      await this.scan();
      if (openAfterDownload && !this.lifetime.signal.aborted) await this.open(localPath);
    } catch {
      if (this.tasks.get(paperId)?.status === 'downloaded') this.post({ type: 'home-operation-failed' });
      else emit({ paperId, status: controller.signal.aborted ? 'idle' : 'error' });
    } finally {
      this.controllers.delete(paperId);
    }
  }
  private async handle(m: HomeToExtMessage) {
    switch (m.type) {
      case 'home-request-state':
        await this.syncConfig();
        this.ready = true;
        this.navigate();
        this.post({ type: 'home-refresh-state', refreshing: this.refreshing, failed: 0 });
        this.post({ type: 'home-feed-state', ...this.watches.getFeedState() });
        return this.scan();
      case 'home-feed-request':
        this.post({ type: 'home-feed-state', ...this.watches.getFeedState() });
        return;
      case 'home-feed-mark-paper-read':
        return this.watches.markPaperRead(m.entryId);
      case 'home-feed-mark-all-read':
        return this.watches.markAllRead(m.throughRevision);
      case 'home-topic-search': {
        const { requestId, query, sort, filters, kind, keywords, excludeTerms, issns, authors } = m;
        const spec = { query, kind, keywords, excludeTerms, issns, authors };
        const panel = this.panel;
        this.lastResult = { requestId, papers: [] };
        const result = await this.tracker()
          .then((t) => t.searchBySpec(spec, sort, filters))
          .catch(() => ({ query, sort, papers: [], sources: [] }));
        if (this.panel !== panel || this.lastResult?.requestId !== requestId) return;
        this.lastResult = { requestId, papers: result.papers };
        this.post({ type: 'home-topic-search-result', requestId, ...result });
        this.matchLocal();
        return;
      }
      case 'home-watch-add':
        return this.watches.addOrUpdate(m.query, m.sort, {
          autoCheck: m.autoCheck ?? this.interval,
          ...(m.label !== undefined ? { label: m.label } : {}),
          ...(m.kind !== undefined ? { kind: m.kind } : {}),
          ...(m.keywords !== undefined ? { keywords: m.keywords } : {}),
          ...(m.excludeTerms !== undefined ? { excludeTerms: m.excludeTerms } : {}),
          ...(m.issns !== undefined ? { issns: m.issns } : {}),
          ...(m.authors !== undefined ? { authors: m.authors } : {}),
          ...(m.knownPaperIds
            ? {
                knownPaperIds: m.knownPaperIds,
                resultCount: m.knownPaperIds.length,
                lastCheckedAt: Date.now(),
              }
            : {}),
        }, m.addOnly);
      case 'home-watch-update':
        return this.watches.update(m.id, m.patch);
      case 'home-watch-remove':
        return this.watches.remove(m.id);
      case 'home-watch-toggle-pin':
        return this.watches.togglePin(m.id);
      case 'home-watch-mark-read':
        return this.watches.markRead(m.id);
      case 'home-watch-refresh-all':
        return this.runScheduledTopicChecks(true);
      case 'home-download-paper':
        return this.download(m);
      case 'home-download-cancel':
        return this.controllers.get(m.paperId)?.abort();
      case 'home-open-auth-url':
        return this.external(this.tasks.get(m.paperId)?.authUrl);
      case 'home-open-external-url':
        return this.external(m.url);
      case 'home-library-scan':
        return this.scan();
      case 'home-open-local-pdf-dialog':
        return this.pickPdf();
      case 'home-open-pdf':
      case 'home-reveal-file':
      case 'home-set-triage-decision': {
        const file = m.filePath;
        if (
          !this.entries.some((e) => e.filePath === file) &&
          !this.recent.includes(file) &&
          ![...this.tasks.values()].some((t) => t.localPath === file)
        )
          throw Error();
        if (m.type === 'home-open-pdf') return this.open(file);
        if (m.type !== 'home-set-triage-decision')
          return vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
        const pdfUri = vscode.Uri.file(file).toString();
        const record = this.triage
          .list()
          .filter((r) => r.pdfUri === pdfUri)
          .sort((a, b) => b.updatedAt - a.updatedAt)[0];
        const saved = await this.triage.updateTriage(
          { pdfUri, fingerprint: this.getFingerprint?.(pdfUri) ?? record?.pdfFingerprint },
          { decision: m.decision, comment: m.comment }
        );
        if (!saved.ok) throw Error();
        this.onTriageChanged?.(pdfUri);
        return this.scan();
      }
      case 'home-open-folder': {
        if (m.folderTag && !this.entries.some((e) => e.folderTag === m.folderTag)) throw Error();
        const dir = path.join(directory(), m.folderTag ?? '');
        await vscode.workspace.fs.stat(vscode.Uri.file(dir));
        return vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(dir));
      }
      case 'home-return-to-reader':
        this.maximized = false;
        return this.onReturnToReaderRequested?.();
      case 'home-toggle-fullscreen':
        this.maximized = !this.maximized;
        return vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
      case 'home-pick-download-dir': {
        const [uri] =
          (await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
          })) ?? [];
        if (uri) this.post({ type: 'home-directory-picked', downloadDir: uri.fsPath });
        return;
      }
      case 'home-save-download-settings': {
        try {
          await saveSettings(m.settings, m.secretHeaders);
          this.post({ type: 'home-download-settings-saved', settings: await settings() });
          await this.scan();
        } catch {
          this.post({
            type: 'home-download-settings-saved',
            settings: m.settings,
            errorMessage: 'download.saveFailed',
          });
        }
        return;
      }
      case 'home-test-download-source': {
        const ok = await headersFor(m.source)
          .then((h) => testSource(m.source, m.secretHeaders ?? h))
          .then(
            (r) => r.ok,
            () => false
          );
        this.post({ type: 'home-download-source-test-result', sourceId: m.source.id, ok });
        return;
      }
    }
  }

  dispose() {
    this.lifetime.abort();
    for (const controller of this.controllers.values()) controller.abort();
    this.panel?.dispose();
  }
}
