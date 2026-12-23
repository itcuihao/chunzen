/**
 * Inline Citation Popover 消息契约与宿主处理回归（纯源码断言，不加载 vscode）。
 *
 * 曾出现：PDF viewer 发出 copy-text / open-external-url / resolve-local-citation /
 * extend-bibliography-scan，但 PdfViewerToExtMessage 联合类型与
 * PdfEditorProvider.onDidReceiveMessage 都漏掉这 4 类消息，导致弹窗按钮无响应、
 * LLM 解析 pending 卡死。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const messages = read('../src/types/messages.ts');
const pdfProvider = read('../src/pdfEditor/PdfEditorProvider.ts');
const sidePanel = read('../src/sidePanel/SidePanelProvider.ts');
const pdfViewer = read('../src/webviews/pdfViewer/index.ts');

const POPOVER_MESSAGE_TYPES = [
  'CopyTextMessage',
  'OpenExternalUrlMessage',
  'ResolveLocalCitationMessage',
  'ExtendBibliographyScanMessage'
] as const;

test('PdfViewerToExtMessage 联合类型包含 4 类 Popover 消息', () => {
  const unionMatch = /export type PdfViewerToExtMessage =([\s\S]*?);/.exec(messages);
  assert.ok(unionMatch, '未找到 PdfViewerToExtMessage 联合类型');
  const union = unionMatch[1];
  for (const name of POPOVER_MESSAGE_TYPES) {
    assert.match(union, new RegExp(`\\b${name}\\b`), `PdfViewerToExtMessage 缺少 ${name}`);
  }
  // 4 个接口本身声明在 messages.ts 中
  for (const type of ['copy-text', 'open-external-url', 'resolve-local-citation', 'extend-bibliography-scan']) {
    assert.match(messages, new RegExp(`type:\\s*'${type}'`), `缺少消息类型 ${type}`);
  }
});

test('PdfEditorProvider.onDidReceiveMessage 路由 4 类 Popover 消息', () => {
  const start = pdfProvider.indexOf('webviewPanel.webview.onDidReceiveMessage');
  const end = pdfProvider.indexOf('webviewPanel.onDidDispose');
  assert.ok(start > 0 && end > start, '未找到 onDidReceiveMessage 处理块');
  const handler = pdfProvider.slice(start, end);
  for (const type of ['copy-text', 'open-external-url', 'resolve-local-citation', 'extend-bibliography-scan']) {
    assert.match(handler, new RegExp(`case '${type}':`), `onDidReceiveMessage 未处理 ${type}`);
  }
  // 4 类消息均交给统一的 Popover 处理器，并带上当前面板的文档 key（URI）
  const routed = handler.match(/this\.handlePopoverMessage\(key, msg\)/g) || [];
  assert.equal(routed.length, 4, '4 类 Popover 消息都应携带当前面板 key 转发');
});

test('Popover 处理：剪贴板、HTTPS 校验、定向扩展扫描、显式 URI 解析与失败回传', () => {
  const start = pdfProvider.indexOf('public async handlePopoverMessage');
  const end = pdfProvider.indexOf('/** 重新提取参考文献');
  assert.ok(start > 0 && end > start, '未找到 handlePopoverMessage');
  const body = pdfProvider.slice(start, end);

  // copy-text → clipboard.writeText
  assert.match(body, /case 'copy-text':[\s\S]*?vscode\.env\.clipboard\.writeText\(msg\.text\)/);
  // open-external-url → 先严格校验 HTTPS，再 openExternal(Uri.parse(...))
  assert.match(body, /case 'open-external-url':[\s\S]*?const safeUrl = [A-Za-z_$][\w$]*\(msg\.url\)/);
  assert.match(body, /if \(!safeUrl\)[\s\S]*?return;/);
  assert.match(body, /vscode\.env\.openExternal\(vscode\.Uri\.parse\(safeUrl\)\)/);
  // extend-bibliography-scan → 只针对当前面板文档 URI 请求扩展扫描
  assert.match(body, /case 'extend-bibliography-scan':[\s\S]*?this\.requestBibliographyExtraction\(true, documentKey\)/);
  // resolve-local-citation → 显式传入当前面板文档 URI，避免 activePdfUri 错位
  assert.match(
    body,
    /case 'resolve-local-citation':[\s\S]*?this\.sidePanel\.resolveLocalCitationForDocument\(documentKey, msg\.key, msg\.index\)/
  );
  // 异常兜底也必须回传 citation-llm-result 给同一 key，解除 pdfCitationLlmPending
  assert.match(body, /syncCitationLlmResultToViewer\(documentKey,[\s\S]*?ok: false,[\s\S]*?errorCode: 'llm-failed'/);
});

test('requestBibliographyExtraction 指定 URI 时仅通知该文档的 panel，不依赖 activeWebviewPanel', () => {
  const start = pdfProvider.indexOf('public requestBibliographyExtraction');
  const end = pdfProvider.indexOf('private getHtml', start);
  assert.ok(start > 0 && end > start, '未找到 requestBibliographyExtraction');
  const body = pdfProvider.slice(start, end);
  assert.match(body, /if \(targetUri\)[\s\S]*?panelUri\.toString\(\) === targetUri/);
  assert.match(body, /panel\.webview\.postMessage\(\{ type: 'request-bibliography-extract', extended \}\)/);
});

test('SidePanelProvider 按显式 URI 解析本地引文，失败也回传同一文档', () => {
  const start = sidePanel.indexOf('public async resolveLocalCitationForDocument');
  const end = sidePanel.indexOf('showLoading(', start);
  assert.ok(start > 0 && end > start, '未找到 resolveLocalCitationForDocument');
  const body = sidePanel.slice(start, end);

  assert.match(body, /resolveLocalCitationForDocument\(uri: string, key: string, index\?: number\)/);
  assert.match(body, /this\.handleResolveLocalCitation\(uri, key, index\)/);
  assert.match(body, /handleResolveLocalCitation\(uri: string \| undefined, key: string, index\?: number\)/);
  // 解析过程不得回退到 activePdfUri
  assert.ok(!/getActivePdf\(\)/.test(body), '解析本地引文不应依赖 activePdfUri');
  // 会话缺失时也必须回传失败结果
  assert.match(body, /if \(!session\) \{[\s\S]*?emitCitationLlmResult\(uri, \{ ok: false, key, index, errorCode: 'llm-failed' \}\)/);
  // 会话被替换时同样回传失败，避免 pending 永久卡住
  assert.match(body, /this\.sessionStore\.get\(uri\) !== session[\s\S]*?emitCitationLlmResult\(uri,[\s\S]*?errorCode: 'llm-failed'/);
});

test('PDF viewer 发送的 4 类 Popover 消息与宿主契约一致', () => {
  for (const type of ['copy-text', 'open-external-url', 'resolve-local-citation', 'extend-bibliography-scan']) {
    assert.match(pdfViewer, new RegExp(`type:\\s*'${type}'`), `PDF viewer 未发送 ${type}`);
  }
});

test('jump-to-page 携带 citationKey/citationText 并贯通侧栏 → 宿主 → PDF 阅读器', () => {
  // 面板消息类型允许可选定位字段（向后兼容）
  assert.match(messages, /type:\s*'jump-to-page';\s*pageNumber:\s*number;\s*citationKey\?:\s*string;\s*citationText\?:\s*string/);
  // 侧栏卡片点击时携带 key 与文本前缀
  const citationPanel = read('../src/webviews/sidePanel/components/CitationPanel.tsx');
  const jumpCalls = citationPanel.match(/type:\s*'jump-to-page'/g) || [];
  assert.ok(jumpCalls.length >= 3, '卡片与弹层跳转都应发送 jump-to-page');
  assert.match(citationPanel, /citationKey:\s*open\.key[\s\S]*?citationText:\s*local\.text\.slice\(0,\s*80\)/);
  assert.match(citationPanel, /citationKey:\s*entry\.key[\s\S]*?citationText:\s*local\.text\.slice\(0,\s*80\)/);
  // SidePanelProvider 透传两个可选字段
  assert.match(sidePanel, /onJumpToPageRequested\?:\s*\(request:\s*\{\s*pageNumber:\s*number;\s*citationKey\?:\s*string;\s*citationText\?:\s*string\s*\}\)/);
  assert.match(sidePanel, /case 'jump-to-page':[\s\S]*?citationKey:\s*msg\.citationKey[\s\S]*?citationText:\s*msg\.citationText/);
  // PdfEditorProvider 原样转发
  assert.match(pdfProvider, /public jumpToActivePage\([\s\S]*?citationKey\?:\s*string;\s*citationText\?:\s*string[\s\S]*?\.\.\.payload/);
  // PDF viewer 翻页后定位目标并滚动/高亮
  assert.match(pdfViewer, /case 'jump-to-page':[\s\S]*?key:\s*typeof message\.citationKey === 'string'/);
  assert.match(pdfViewer, /locateCitationOnCurrentPage/);
  assert.match(pdfViewer, /scrollIntoView\(\{\s*behavior:\s*'smooth',\s*block:\s*'center'\s*\}\)/);
  assert.match(pdfViewer, /citation-jump-highlight/);
});

test('PDF 阅读器仅保留单一吸顶工具栏，无重复浮动 HUD，滚动容器布局修复', () => {
  const css = read('../src/webviews/pdfViewer/styles/pdfViewer.css');
  assert.ok(!/floating-hud/.test(pdfProvider), 'PdfEditorProvider 不应再渲染重复浮动 HUD');
  assert.ok(!/floating-hud/.test(pdfViewer), 'PDF viewer 脚本不应再绑定 HUD');
  assert.ok(!/\.floating-hud\b/.test(css), '样式表不应残留 HUD 浮层样式');
  assert.match(css, /#pdf-container\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?min-height:\s*0;/);
  assert.match(css, /#canvas-wrapper\s*\{[\s\S]*?flex:\s*0 0 auto;/);
  assert.match(css, /#text-layer span\.citation-jump-highlight\s*\{[\s\S]*?scroll-margin-top:\s*64px;/);
});

test('参考文献编号合并与 DOI 备选入口的源码契约', () => {
  const textLayer = read('../src/webviews/pdfViewer/textLayer.ts');
  const citationPanel = read('../src/webviews/sidePanel/components/CitationPanel.tsx');
  const dictionary = read('../src/webviews/sidePanel/i18n/dictionary.ts');
  assert.match(textLayer, /mergeStandaloneReferenceNumberParagraphs/);
  assert.match(textLayer, /extractStandaloneReferenceNumber/);
  assert.match(pdfViewer, /pendingRefPrefix/);
  assert.match(citationPanel, /safeDoiUrl\(work\.doi\)/);
  assert.match(citationPanel, /citation\.openDoi/);
  assert.match(pdfViewer, /popover\.openDoi/);
  assert.match(dictionary, /'citation\.openDoi': 'DOI'/);
  assert.match(dictionary, /'popover\.openDoi': 'DOI'/);
});
