/**
 * 阅读对齐与联动体验的接线测试（纯源码断言，不加载 React / vscode）。
 *
 * 覆盖三件事：
 * 1. VS Code breadcrumbs.enabled → init-state / breadcrumbs-changed → TabBar 顶部 22px 补偿
 * 2. 翻译页头部与卡片密度压缩（单行控件、p-4、去掉装饰英文页眉）
 * 3. 段落联动：悬停只高亮，点击才带 scroll 请求并居中平滑滚动
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const extension = read('../src/extension.ts');
const sidePanel = read('../src/sidePanel/SidePanelProvider.ts');
const pdfProvider = read('../src/pdfEditor/PdfEditorProvider.ts');
const pdfViewer = read('../src/webviews/pdfViewer/index.ts');
const messages = read('../src/types/messages.ts');
const store = read('../src/webviews/sidePanel/store.ts');
const app = read('../src/webviews/sidePanel/App.tsx');
const tabBar = read('../src/webviews/sidePanel/components/TabBar.tsx');
const translationTab = read('../src/webviews/sidePanel/components/TranslationTab.tsx');

test('breadcrumbs: 宿主读取并监听 breadcrumbs.enabled，经 init-state 与独立消息下发', () => {
  // messages.ts 契约
  assert.match(messages, /breadcrumbsEnabled\?:\s*boolean/);
  assert.match(messages, /type:\s*'breadcrumbs-changed';\s*\n\s*enabled:\s*boolean/);
  assert.match(messages, /BreadcrumbsChangedMessage/);

  // 宿主读取配置（默认 true）
  assert.match(sidePanel, /getConfiguration\('breadcrumbs'\)\.get<boolean>\('enabled', true\)/);
  // syncSettingsState 下发 breadcrumbsEnabled
  assert.match(sidePanel, /breadcrumbsEnabled:\s*this\.getBreadcrumbsEnabled\(\)/);
  // 独立轻量广播
  const syncBreadcrumbs = sidePanel.slice(sidePanel.indexOf('syncBreadcrumbsState(): void'));
  assert.ok(syncBreadcrumbs.length > 0, '缺少 syncBreadcrumbsState');
  assert.match(syncBreadcrumbs.slice(0, 200), /type:\s*'breadcrumbs-changed',\s*enabled:\s*this\.getBreadcrumbsEnabled\(\)/);

  // extension 监听 breadcrumbs.enabled 并调用 syncBreadcrumbsState
  const branch = extension.slice(extension.indexOf("affectsConfiguration('breadcrumbs.enabled')"));
  assert.ok(branch.length > 0, 'extension.ts 未监听 breadcrumbs.enabled');
  const branchBody = branch.slice(0, branch.indexOf("affectsConfiguration('chunzen')"));
  assert.match(branchBody, /syncBreadcrumbsState\(\)/);
  // 该分支不触碰目标语言 / 界面语言 / 缓存
  assert.ok(!/handleExternalTargetLanguageChange|syncUiLanguageState|trimCache|clearCache/.test(branchBody));
});

test('breadcrumbs: 侧边栏 store/App 保持状态同步，TabBar 按 breadcrumbsEnabled 动态补偿 22px/66px', () => {
  assert.match(store, /breadcrumbsEnabled:\s*boolean/);
  assert.match(store, /breadcrumbsEnabled:\s*true/);
  assert.ok(!/breadcrumbsEnabled:\s*false/.test(store), 'breadcrumbsEnabled 初始值应与 VS Code 默认值 true 一致');
  assert.match(store, /setBreadcrumbsEnabled/);
  assert.match(app, /case 'breadcrumbs-changed':\s*\n\s*setBreadcrumbsEnabled\(msg\.enabled\)/);
  assert.match(app, /msg\.breadcrumbsEnabled/);
  // TabBar 重新读取 store.breadcrumbsEnabled，开启时总高 66px（22px paddingTop + 44px 导航区），关闭时 44px
  assert.match(tabBar, /const breadcrumbsEnabled = useStore\(\(state\) => state\.breadcrumbsEnabled\)/);
  assert.ok(!/h-\[44px\]/.test(tabBar), 'TabBar 不应再写死 h-[44px]');
  assert.match(tabBar, /boxSizing:\s*'border-box'/);
  assert.match(tabBar, /height:\s*breadcrumbsEnabled \? '66px' : '44px'/);
  assert.match(tabBar, /paddingTop:\s*breadcrumbsEnabled \? '22px' : '0px'/);
});

test('compact-bilingual: 翻译页收紧间距、卡片 p-4、单行控件、去掉装饰英文页眉', () => {
  // 外层 gap-4 → gap-2.5
  assert.match(translationTab, /className="flex flex-col gap-2\.5 animate-in fade-in duration-200"/);
  // 卡片内边距 p-6 → p-4
  assert.match(translationTab, /shadow-md rounded-md p-4 min-h-\[300px\]/);
  assert.ok(!/shadow-md rounded-md p-6 min-h-\[300px\]/.test(translationTab));
  // 装饰英文页眉不再渲染
  assert.ok(!/t\('translation\.header\.original'\)/.test(translationTab));
  assert.ok(!/t\('translation\.header\.translation'\)/.test(translationTab));
  assert.ok(!/t\('translation\.header\.bilingual'\)/.test(translationTab));
  // 目标语言选择器与高频触发开关同处一行（不再单独占一行）
  const modeRow = translationTab.slice(translationTab.indexOf('Minimalist Sub-bar'));
  assert.ok(modeRow.indexOf('translation-target-language') > -1, '目标语言选择器应合并进模式切换行');
  // 保留状态徽章与补译剩余按钮
  assert.match(translationTab, /translation\.status\.translated/);
  assert.match(translationTab, /translation\.retryMissing/);
  // 保留切换目标语言 / 刷新 / 全屏功能
  assert.match(translationTab, /requestTargetLanguageSwitch/);
  assert.match(translationTab, /handleRefreshText/);
  assert.match(translationTab, /handleToggleFullscreen/);
});

test('bilingual: 双语块去掉译文竖线缩进，收紧块间距并区分原文/译文层级', () => {
  // 双语段落不再有 border-l-2 pl-3 的译文缩进竖线
  const bilingualNode = translationTab.slice(
    translationTab.indexOf('const renderBilingualParagraphNode'),
    translationTab.indexOf('const renderColumnBlock')
  );
  assert.ok(!/border-l-2/.test(bilingualNode), '双语段落不应再有左侧竖线缩进');
  assert.ok(!/pl-3/.test(bilingualNode), '双语段落不应再有 pl-3 缩进');
  assert.match(bilingualNode, /mb-2\.5 pb-2/);
  // 段落布局中 bi-en 原文更淡（正体去斜体）、bi-zh 译文为主阅读色
  const layout = read('../src/webviews/sidePanel/paragraphLayout.ts');
  assert.match(layout, /body: 'font-serif text-\[11\.5px\] text-left leading-\[1\.55\] text-secondary-foreground\/80'/);
  assert.match(layout, /body: 'font-zhSerif text-\[14px\] leading-\[1\.9\] font-medium tracking-wide text-left text-foreground'/);
});

test('hover: 悬停只同步高亮，不触发 scrollIntoView；点击段落才请求居中滚动', () => {
  // 消息契约带可选 scroll
  assert.match(messages, /export interface PanelHoverMessage \{[^}]*scroll\?: boolean/s);
  assert.match(messages, /export interface SyncPanelHoverMessage \{[^}]*scroll\?: boolean/s);
  assert.match(messages, /export interface PdfHoverMessage \{[^}]*scroll\?: boolean/s);

  // TranslationTab：悬停传 false
  assert.match(translationTab, /onMouseEnter=\{\(e\) => \{[\s\S]*?handleParagraphHover\(para\.id, false\)/);
  assert.match(translationTab, /onMouseLeave=\{\(e\) => \{[\s\S]*?handleParagraphHover\(null, false\)/);
  // 点击段落空白处（排除选中文本与高亮/引用/图表跳转）触发 scroll=true
  assert.match(translationTab, /const handleParagraphClick/);
  const clickHandler = translationTab.slice(translationTab.indexOf('const handleParagraphClick'));
  assert.match(clickHandler.slice(0, 1300), /handleParagraphHover\(paraId, true\)/);
  assert.match(clickHandler.slice(0, 1300), /getSelection\(\)/);
  assert.match(clickHandler.slice(0, 1300), /\[data-highlight-id\], \[data-jump-citation\], \[data-jump-caption\]/);
  assert.match(translationTab, /onClick=\{\(e\) => handleParagraphClick\(e, para\.id\)\}/);
  // 侧边栏被动激活只在带 scroll 请求时滚动，且使用 block: 'center'
  assert.match(app, /msg\.scroll === true && msg\.id/);
  assert.match(app, /requestParagraphScroll\(msg\.id\)/);
  assert.match(translationTab, /scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/);
  // 段落悬停/点击联动逻辑不再用 block: 'nearest' 滚动
  const paragraphHoverBody = translationTab.slice(
    translationTab.indexOf('const handleParagraphHover'),
    translationTab.indexOf('const handleParagraphClick')
  );
  assert.ok(paragraphHoverBody.length > 0, '缺少 handleParagraphHover');
  assert.ok(!/block: 'nearest'/.test(paragraphHoverBody), '段落联动不应再用 block: nearest 滚动');
  assert.ok(!/scrollIntoView/.test(paragraphHoverBody), '悬停只同步高亮，不直接触发滚动');

  // 宿主透传 scroll（与可选 sentenceIndex）
  assert.match(sidePanel, /onPanelHoverRequested\?\.\(msg\.id, msg\.scroll, msg\.sentenceIndex\)/);
  assert.match(extension, /sidePanel\.onPanelHoverRequested = async \(id, scroll, sentenceIndex\)/);
  assert.match(pdfProvider, /hoverActivePageElement\(id\?: string, scroll\?: boolean, sentenceIndex\?: number\)/);
  assert.match(pdfProvider, /type: 'sync-panel-hover',\s*\n\s*id,\s*\n\s*scroll/);
  assert.match(pdfProvider, /type: 'pdf-hover',\s*\n\s*id: msg\.id,\s*\n\s*scroll: msg\.scroll/);

  // PDF 阅读器始终高亮，仅 message.scroll === true 才滚动，且 block: 'center'
  const syncHover = pdfViewer.slice(pdfViewer.indexOf("case 'sync-panel-hover'"));
  const syncHoverBody = syncHover.slice(0, syncHover.indexOf('break;'));
  assert.match(syncHoverBody, /highlightPdfParagraph\(message\.id\)/);
  assert.match(syncHoverBody, /message\.scroll === true/);
  assert.match(syncHoverBody, /block: 'center'/);
  assert.ok(!/block: 'nearest'/.test(syncHoverBody), 'PDF 阅读器不应再用 block: nearest');
});
