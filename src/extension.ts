import { HomeActivityViewProvider } from './home/HomeActivityViewProvider';
import { HomePanelProvider } from './home/HomePanelProvider';
import { TopicWatchService } from './services/topicWatchService';
import type { HomeOptions } from './types/messages';
import type { TopicAutoCheckInterval } from './types/models';
import { parsePaperBacklinkQuery } from './services/obsidianBacklinkService';
import { createTranslator } from './webviews/sidePanel/i18n/dictionary';
import { initTelemetry, track, disposeTelemetry } from './telemetry';
import * as vscode from 'vscode';
import * as path from 'path';
import { PdfEditorProvider } from './pdfEditor/PdfEditorProvider';
import { SidePanelProvider } from './sidePanel/SidePanelProvider';
import { TranslationService } from './services/translationService';
import { JournalService } from './services/journalService';
import { GlossaryService } from './services/glossaryService';
import { HistoryService } from './services/historyService';
import { ConfigService } from './services/configService';
import { DocumentSessionStore } from './services/documentSessionStore';
import { PaperTriageService } from './services/paperTriageService';
import { parseOpenAiProfiles } from './services/engines/openaiProfiles';
import { migrateLegacyPlaintextSecrets, secretStore } from './services/secretStore';
import { initLogger } from './utils/logger';

let activeJournalService: JournalService | undefined;
let activeTranslationService: TranslationService | undefined;

export async function activate(context: vscode.ExtensionContext) {
  initTelemetry(context);
  track('activate');
  const outputChannel = vscode.window.createOutputChannel('春蝉 ChunZen');
  initLogger(outputChannel);
  context.subscriptions.push(outputChannel);

  // 初始化加密凭据存储并幂等迁移旧版 settings.json 明文 API Key（异常隔离，避免阻断扩展激活）
  try {
    const rawProfiles = vscode.workspace.getConfiguration('chunzen.translation').get('openai.profiles');
    const profileIds = parseOpenAiProfiles(rawProfiles).map((p) => p.id);
    const secretSub = await secretStore.init(context.secrets, ['default', ...profileIds]);
    context.subscriptions.push(secretSub);
    const migration = await migrateLegacyPlaintextSecrets(secretStore);
    if (migration.conflicts.length > 0) {
      vscode.window.showWarningMessage(
        `春蝉：以下配置在不同作用域中的密钥不一致，已保留明文。请核对用户、工作区和文件夹的 settings.json，手动处理冲突：${migration.conflicts.join('、')}`
      );
    }
    if (migration.migratedCount > 0) {
      vscode.window.showInformationMessage(
        `春蝉：已自动将 ${migration.migratedCount} 项 API Key 迁移至 VS Code 加密凭据存储（SecretStorage），并清理原 settings.json 中的明文配置。`
      );
    }
  } catch (err) {
    console.error('[ChunZen] SecretStorage 初始化或迁移失败，已降级继续启动:', err);
  }

  console.log('春蝉插件已激活');

  // 初始化服务
  const glossaryService = new GlossaryService(context);
  const translationService = new TranslationService(context, glossaryService);
  activeTranslationService = translationService;
  const journalService = new JournalService(context);
  activeJournalService = journalService;
  const historyService = new HistoryService(context);
  const configService = new ConfigService();
  const sessionStore = new DocumentSessionStore();
  const paperTriageService = new PaperTriageService(context.globalState);
  const topicWatches = new TopicWatchService(context.globalState,
    vscode.workspace.getConfiguration('chunzen.topicTracker').get<TopicAutoCheckInterval>('defaultCheckInterval', 'manual'));
  const sidePanel = new SidePanelProvider(
    context,
    translationService,
    glossaryService,
    historyService,
    configService,
    sessionStore,
    paperTriageService,
    topicWatches
  );
  const homePanel = new HomePanelProvider(context, configService, topicWatches, paperTriageService,
    () => sidePanel.getRetractionWatch());
  const homeActivity = new HomeActivityViewProvider(homePanel, topicWatches);
  const homeTree = vscode.window.createTreeView('chunzen.homeSidebar', { treeDataProvider: homeActivity });
  const homeVisibilitySub = homeTree.onDidChangeVisibility((e) => {
    if (e.visible) {
      void homePanel.show();
      void vscode.commands.executeCommand('workbench.action.closeSidebar');
    }
  });
  context.subscriptions.push(homePanel, homeActivity, homeTree, homeVisibilitySub,
    vscode.commands.registerCommand('chunzen.openHome', (options?: HomeOptions) => homePanel.show(options)));

  // 注册 PDF 自定义编辑器
  const pdfProvider = new PdfEditorProvider(
    context,
    translationService,
    journalService,
    sidePanel,
    historyService,
    configService,
    sessionStore
  );

  sidePanel.onTranslatePageRequested = async (pageNumber, paragraphs, pdfUri) => {
    await pdfProvider.translateActivePage(pageNumber, paragraphs, pdfUri);
  };
  sidePanel.onGetPdfHighlightQuadsRequested = (uri, requestId, highlights) =>
    pdfProvider.getPdfHighlightQuads(uri, requestId, highlights);
  sidePanel.onGetPdfPagesTextRequested = (pdfUri, requestId, scope, customRange, pagesOnly) => {
    return pdfProvider.getPdfPagesText(pdfUri, requestId, scope, customRange, pagesOnly);
  };
  sidePanel.onRefreshPageTextRequested = async () => {
    await pdfProvider.refreshActivePageText();
  };
  sidePanel.onPanelHoverRequested = async (id, scroll, sentenceIndex) => {
    pdfProvider.hoverActivePageElement(id, scroll, sentenceIndex);
  };
  sidePanel.onLayoutConfigChanged = async () => {
    pdfProvider.syncLayoutConfigToAllViewers();
    await pdfProvider.refreshActivePageText();
  };
  sidePanel.onLayoutProfileRequested = (profile) => {
    pdfProvider.setActiveLayoutProfile(profile);
  };
  sidePanel.onJumpToPageRequested = (pageNumber) => {
    pdfProvider.jumpToActivePage(pageNumber);
  };
  sidePanel.onFigurePreviewRequested = request => pdfProvider.requestFigurePreview(request);
  sidePanel.onFindAndJumpToCaptionRequested = (query) => {
    pdfProvider.findAndJumpToCaption(query);
  };
  sidePanel.onTargetLanguageChanged = (snapshot) => {
    pdfProvider.handleTargetLanguageChanged(snapshot);
  };
  sidePanel.onCitationStateChanged = (uri, state) => {
    pdfProvider.syncCitationStateToViewer(uri, state);
  };
  sidePanel.onExtendBibliographyScanRequested = () => {
    pdfProvider.requestBibliographyExtraction(true);
  };
  sidePanel.onCitationLlmResult = (uri, result) => {
    pdfProvider.syncCitationLlmResultToViewer(uri, result);
  };
  sidePanel.onTriageJumpCaptionRequested = (uri, payload) => {
    return pdfProvider.jumpToCaptionInViewer(uri, payload);
  };
  sidePanel.onTriageRescanRequested = (uri) => {
    pdfProvider.requestTriageRescan(uri);
  };
  sidePanel.onHighlightsSynced = (uri, highlights) => {
    pdfProvider.syncHighlightsToViewer(uri, highlights);
  };

  // Keep existing PDF associations while sharing one provider with backlink opens.
  for (const viewType of [PdfEditorProvider.viewType, 'chunzen.pdfEditor']) {
    context.subscriptions.push(vscode.window.registerCustomEditorProvider(viewType, pdfProvider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false
    }));
  }

  // 配置变更时，双向热同步到已打开的 PDF webview 与右侧设置面板
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      if (['chunzen.layout.theme', 'chunzen.ui.language', 'chunzen.library', 'chunzen.topicTracker']
        .some(key => e.affectsConfiguration(key))) {
        void homePanel.syncConfig().catch(() => undefined);
        homeActivity.refresh();
        if (e.affectsConfiguration('chunzen.library')) void homePanel.scan();
      }
      if (e.affectsConfiguration('chunzen.layout')) {
        pdfProvider.syncLayoutConfigToAllViewers();
      }
      if (e.affectsConfiguration('chunzen.cache')) {
        translationService.trimCache();
      }
      if (e.affectsConfiguration('chunzen.translation.targetLanguage')) {
        // 外部 settings.json 变更走与面板切换相同的协调路径
        sidePanel.handleExternalTargetLanguageChange();
      }
      if (e.affectsConfiguration('chunzen.ui.language')) {
        // 界面语言只同步文案：不触发目标语言协调，也不清空译文或页缓存
        sidePanel.syncUiLanguageState();
        pdfProvider.syncUiLanguageToAllViewers();
      }
      if (e.affectsConfiguration('chunzen')) {
        sidePanel.syncSettingsState();
      }
    })
  );

  // 跨窗口修改 SecretStorage 密钥后同步刷新侧边栏设置状态
  context.subscriptions.push(
    secretStore.onDidChange(() => {
      sidePanel.syncSettingsState();
    })
  );

  // 注册命令：打开翻译面板
  context.subscriptions.push(
    vscode.commands.registerCommand('chunzen.openSidePanel', () => {
      sidePanel.show();
    })
  );

  // 底部状态栏常驻入口：一键将原文 PDF 与译文面板切回前台
  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  const updateStatusBar = () => {
    const activeUri = pdfProvider.getActivePdfUri();
    const unreadCount = topicWatches.getTotalUnreadCount();
    const suffix = unreadCount ? ` · ${unreadCount} 新` : '';
    homeTree.badge = unreadCount ? { value: unreadCount, tooltip: `${unreadCount} 新` } : undefined;
    statusBarItem.command = activeUri ? 'chunzen.focusReader' : 'chunzen.openHome';
    if (activeUri) {
      const fileName = path.basename(activeUri.fsPath, '.pdf');
      const shortName = fileName.length > 18 ? `${fileName.slice(0, 16)}…` : fileName;
      statusBarItem.text = `$(chunzen-cicada) 春蝉 · ${shortName}${suffix}`;
      statusBarItem.tooltip = `春蝉学术阅读器：${fileName}\n点击一键将原文 PDF 与译文面板切回前台`;
    } else {
      statusBarItem.text = `$(chunzen-cicada) 春蝉${suffix}`;
      statusBarItem.tooltip = '点击打开春蝉主页';
    }
  };
  context.subscriptions.push(vscode.window.registerUriHandler({
    async handleUri(link) {
      if (link.path !== '/open') return;
      const target = parsePaperBacklinkQuery(link.query);
      if (!target) return;
      try {
        const uri = vscode.Uri.parse(target.pdfUri, true);
        if (!pdfProvider.revealOpenPdf(uri)) {
          await vscode.commands.executeCommand('vscode.openWith', uri, 'chunzen.pdfEditor');
        }
        pdfProvider.jumpWhenReady(uri, target.pageNumber);
      } catch {
        vscode.window.showWarningMessage(createTranslator(configService.getResolvedUiLanguage())('backlink.failed'));
      }
    }
  }));
  homePanel.onLibraryChanged = () => homeActivity.refresh();
  homePanel.getFingerprint = uri => sessionStore.get(uri)?.fingerprint;
  homePanel.onTriageChanged = uri => sidePanel.syncLibraryTriage(uri);
  homePanel.onReturnToReaderRequested = () => {
    return pdfProvider.getActivePdfUri() ? vscode.commands.executeCommand('chunzen.focusReader') : homePanel.pickPdf();
  };
  homePanel.onUnreadCountChanged = () => {
    homeActivity.refresh();
    updateStatusBar();
    sidePanel.syncTopicWatches();
  };
  topicWatches.onDidChange = () => homePanel.syncWatches();
  pdfProvider.onActivePdfChanged = () => {
    homePanel.noteReading(pdfProvider.getActivePdfUri());
    updateStatusBar();
  };
  void homePanel.scan();
  const scheduledCheck = setTimeout(() => void homePanel.runScheduledTopicChecks(), 8000);
  scheduledCheck.unref?.();
  const hourlyCheck = setInterval(() => void homePanel.runScheduledTopicChecks(), 60 * 60 * 1000);
  hourlyCheck.unref?.();
  context.subscriptions.push({
    dispose: () => {
      clearTimeout(scheduledCheck);
      clearInterval(hourlyCheck);
    }
  });
  updateStatusBar();
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  context.subscriptions.push(
    vscode.commands.registerCommand('chunzen.focusReader', () => {
      pdfProvider.revealActivePdf();
      sidePanel.show();
      updateStatusBar();
    })
  );

  // 注册命令：用春蝉 PDF 阅读器打开 PDF 文件
  context.subscriptions.push(
    vscode.commands.registerCommand('chunzen.openPdf', (uri?: vscode.Uri) => {
      let targetUri = uri;
      if (!targetUri && vscode.window.activeTextEditor) {
        targetUri = vscode.window.activeTextEditor.document.uri;
      }
      if (!targetUri) {
        vscode.window.showOpenDialog({
          canSelectMany: false,
          filters: { 'PDF files': ['pdf'] }
        }).then(uris => {
          if (uris && uris.length > 0) {
            vscode.commands.executeCommand('vscode.openWith', uris[0], PdfEditorProvider.viewType, vscode.ViewColumn.One);
          }
        });
        return;
      }
      vscode.commands.executeCommand('vscode.openWith', targetUri, PdfEditorProvider.viewType, vscode.ViewColumn.One);
    })
  );

  // 注册命令：清除缓存
  context.subscriptions.push(
    vscode.commands.registerCommand('chunzen.clearCache', () => {
      translationService.clearCache();
      sidePanel.syncCacheSize();
    })
  );

  // 注册命令：显示已配置的翻译引擎
  context.subscriptions.push(
    vscode.commands.registerCommand('chunzen.configureEngines', () => {
      const engines = translationService.getConfiguredEngines();
      if (engines.length === 0) {
        vscode.window.showWarningMessage(
          '春蝉：尚未配置任何翻译引擎。请在春蝉侧边栏设置页安全配置 API Key（加密存储于 SecretStorage）。',
          '打开春蝉面板'
        ).then(choice => {
          if (choice === '打开春蝉面板') {
            sidePanel.show();
          }
        });
      } else {
        vscode.window.showInformationMessage(
          `春蝉：已配置的翻译引擎：${engines.join('、')}`
        );
      }
    })
  );

  // 注册命令：自动识别并截图当前页图像区域
  context.subscriptions.push(
    vscode.commands.registerCommand('chunzen.captureFigureScreenshot', async () => {
      await pdfProvider.captureActiveFigureScreenshot();
    })
  );

  // 启动提示
  const engines = translationService.getConfiguredEngines();
  if (engines.length === 0) {
    vscode.window.showInformationMessage(
      '春蝉已就绪！请在侧边栏设置页配置翻译 API Key（支持加密安全存储）以启用翻译功能。',
      '打开春蝉面板'
    ).then(choice => {
      if (choice === '打开春蝉面板') {
        sidePanel.show();
      }
    });
  }
}

export async function deactivate(): Promise<void> {
  console.log('春蝉插件已停用');
  await Promise.all([
    disposeTelemetry(),
    activeJournalService?.flush(),
    activeTranslationService?.flushCache()
  ]);
}
