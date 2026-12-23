/**
 * 界面语言（chunzen.ui.language）与双语字典的纯逻辑测试。
 *
 * 这里只导入纯模块（不导入 React / vscode / store），确保 node --test 可直接运行。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  UI_LANGUAGE_OPTIONS,
  isUiLanguage,
  normalizeUiLanguage,
  resolveUiLanguage
} from '../src/services/uiLanguage.ts';
import {
  zhCN,
  en,
  DICTIONARIES,
  formatMessage
} from '../src/webviews/sidePanel/i18n/dictionary.ts';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const pkg = JSON.parse(read('../package.json'));
const props = pkg.contributes.configuration.properties;

test('normalizeUiLanguage: 只接受 auto / zh-CN / en，其余回退 auto', () => {
  assert.deepEqual([...UI_LANGUAGE_OPTIONS], ['auto', 'zh-CN', 'en']);
  assert.equal(normalizeUiLanguage('auto'), 'auto');
  assert.equal(normalizeUiLanguage('zh-CN'), 'zh-CN');
  assert.equal(normalizeUiLanguage('en'), 'en');
  for (const bad of ['zh-TW', 'zh', 'EN', 'english', '', '  ', undefined, null, 42, {}, []]) {
    assert.equal(normalizeUiLanguage(bad), 'auto', `value=${String(bad)}`);
  }
  assert.equal(isUiLanguage('zh-CN'), true);
  assert.equal(isUiLanguage('zh-cn'), false);
});

test('resolveUiLanguage: auto 模式下所有 zh / zh-* 都是 zh-CN，其余语言回退 en', () => {
  const cases: Array<[unknown, 'zh-CN' | 'en']> = [
    // 所有中文变体统一解析为 zh-CN
    ['zh', 'zh-CN'],
    ['zh-cn', 'zh-CN'],
    ['zh-CN', 'zh-CN'],
    ['zh-tw', 'zh-CN'],
    ['zh-TW', 'zh-CN'],
    ['zh-hk', 'zh-CN'],
    ['zh-hans', 'zh-CN'],
    ['zh-hant', 'zh-CN'],
    ['zh_CN', 'zh-CN'],
    [' zh-CN ', 'zh-CN'],
    ['ZH-CN', 'zh-CN'],
    // 其余语言一律回退英文
    ['en', 'en'],
    ['en-US', 'en'],
    ['ja', 'en'],
    ['ja-JP', 'en'],
    ['ko', 'en'],
    ['ko-KR', 'en'],
    ['de', 'en'],
    ['fr', 'en'],
    ['es', 'en'],
    ['pt-br', 'en'],
    ['ru', 'en'],
    // 空值与非法值
    ['', 'en'],
    ['   ', 'en'],
    [undefined, 'en'],
    [null, 'en'],
    [42, 'en'],
    [{}, 'en']
  ];
  for (const [locale, expected] of cases) {
    assert.equal(resolveUiLanguage('auto', locale), expected, `auto + locale=${String(locale)}`);
    assert.equal(resolveUiLanguage(undefined, locale), expected, `非法配置回退 auto, locale=${String(locale)}`);
  }
});

test('resolveUiLanguage: 显式 zh-CN / en 严格生效，忽略 VS Code locale', () => {
  for (const locale of ['en-US', 'ja', 'zh-tw', '', undefined, null, 123]) {
    assert.equal(resolveUiLanguage('zh-CN', locale), 'zh-CN', `explicit zh-CN + locale=${String(locale)}`);
    assert.equal(resolveUiLanguage('en', locale), 'en', `explicit en + locale=${String(locale)}`);
  }
});

test('resolveUiLanguage: 与翻译目标语言的 locale 规则互相独立', () => {
  // zh-tw 在目标语言里是 zh-TW，在界面语言里必须是 zh-CN；空 locale 目标语言回落 zh-CN，界面语言回落 en
  assert.equal(resolveUiLanguage('auto', 'zh-tw'), 'zh-CN');
  assert.equal(resolveUiLanguage('auto', ''), 'en');
  assert.equal(resolveUiLanguage('auto', 'ja'), 'en');
});

test('zh-CN 与 en 字典键集合完全一致', () => {
  const zhKeys = Object.keys(zhCN).sort();
  const enKeys = Object.keys(en).sort();
  assert.ok(zhKeys.length > 100, '词典规模异常');
  assert.deepEqual(enKeys, zhKeys, '中英字典键集合必须完全一致');
  const dupes = new Set<string>();
  for (const key of Object.keys(zhCN)) {
    assert.equal(dupes.has(key), false, `重复键: ${key}`);
    dupes.add(key);
  }
});

test('每个字典值都非空，且两种语言同一键的占位符集合一致', () => {
  const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const key of Object.keys(zhCN) as Array<keyof typeof zhCN>) {
    assert.ok(zhCN[key].trim().length > 0, `zh-CN 空文案: ${key}`);
    assert.ok(en[key].trim().length > 0, `en 空文案: ${key}`);
    assert.deepEqual(
      placeholders(en[key]),
      placeholders(zhCN[key]),
      `占位符不一致: ${key}`
    );
  }
});

test('getDictionary 与 formatMessage 行为', () => {
  assert.equal(DICTIONARIES['zh-CN']['tabs.translation'], '翻译');
  assert.equal(DICTIONARIES.en['tabs.translation'], 'Translate');
  assert.equal(formatMessage('共 {count} 条', { count: 3 }), '共 3 条');
  assert.equal(formatMessage('无占位符'), '无占位符');
  // 未提供参数时保持原样，避免出现 undefined
  assert.equal(formatMessage('共 {count} 条'), '共 {count} 条');
  assert.equal(formatMessage('{a}-{b}', { a: 1 }), '1-{b}');
});

test('package.json 声明 chunzen.ui.language：精确枚举、默认 auto、用户级 scope', () => {
  const prop = props['chunzen.ui.language'];
  assert.ok(prop, '缺少 chunzen.ui.language 配置项');
  assert.equal(prop.type, 'string');
  assert.deepEqual(prop.enum, ['auto', 'zh-CN', 'en']);
  assert.equal(prop.default, 'auto');
  assert.equal(prop.scope, 'application');
  assert.equal((prop.enumDescriptions ?? []).length, 3);
  // 界面语言与翻译目标语言是两个独立配置项
  assert.ok(props['chunzen.translation.targetLanguage']);
});

test('package.nls 中英文均声明界面语言配置描述，且所有 %引用% 都有对应文案', () => {
  const enNls = JSON.parse(read('../package.nls.json'));
  const zhNls = JSON.parse(read('../package.nls.zh-cn.json'));
  for (const [name, nls] of [['package.nls.json', enNls], ['package.nls.zh-cn.json', zhNls]] as const) {
    assert.ok(nls['chunzen.config.ui_language.description'], `${name} 缺少 ui_language 描述`);
    assert.ok(nls['chunzen.config.ui_language.enumDescriptions.0'], `${name} 缺少枚举描述 0`);
    assert.ok(nls['chunzen.config.ui_language.enumDescriptions.1'], `${name} 缺少枚举描述 1`);
    assert.ok(nls['chunzen.config.ui_language.enumDescriptions.2'], `${name} 缺少枚举描述 2`);
    assert.deepEqual(
      Object.keys(enNls).sort(),
      Object.keys(zhNls).sort(),
      `package.nls 中英文键集合不一致: ${name}`
    );
  }
  // 清单中所有 %key% 引用都能在 NLS 中找到（漏键在 VS Code 设置页会直接显示占位符）
  for (const [name, nls] of [['package.nls.json', enNls], ['package.nls.zh-cn.json', zhNls]] as const) {
    const refs = [...JSON.stringify(pkg).matchAll(/%([^"%]+)%/g)].map((m) => m[1]);
    for (const ref of refs) {
      assert.ok(nls[ref], `${name} 缺少 NLS 键: ${ref}`);
    }
  }
  assert.match(zhNls['chunzen.config.ui_language.description'], /目标语言/);
});

test('uiLanguage 模块不依赖 vscode / React（可被 webview 与单测直接加载）', () => {
  const source = read('../src/services/uiLanguage.ts');
  assert.ok(!/from ['"]vscode['"]|require\(['"]vscode['"]\)/.test(source));
  assert.ok(!/from ['"]react['"]/.test(source));
  // 不复用目标语言的 locale 解析，避免两套语义耦合
  assert.ok(!/targetLanguages/.test(source));
  const dictSource = read('../src/webviews/sidePanel/i18n/dictionary.ts');
  assert.ok(!/from ['"]react['"]|from ['"]vscode['"]|from ['"]zustand['"]/.test(dictSource));
});

test('PDF 阅读器与侧边栏工具栏文案使用同一套字典', () => {
  const dict = read('../src/webviews/sidePanel/i18n/dictionary.ts');
  const provider = read('../src/pdfEditor/PdfEditorProvider.ts');
  const viewer = read('../src/webviews/pdfViewer/index.ts');
  for (const key of [
    'pdf.title',
    'pdf.toolbar.outline',
    'pdf.toolbar.prev',
    'pdf.toolbar.next',
    'pdf.toolbar.zoomOut',
    'pdf.toolbar.zoomIn',
    'pdf.toolbar.fit',
    'pdf.toolbar.capture',
    'pdf.toolbar.openPanel',
    'pdf.toolbar.fullscreen',
    'pdf.outline.title',
    'pdf.loading.reading',
    'pdf.loading.rendering',
    'pdf.loading.error'
  ]) {
    assert.ok(dict.includes(`'${key}'`), `字典缺少 ${key}`);
  }
  assert.match(provider, /getDictionary\(uiLanguage\)/);
  assert.match(provider, /case 'ui-ready'/);
  assert.match(viewer, /case 'ui-language-changed'/);
  assert.match(viewer, /type: 'ui-ready'/);
});

test('界面语言切换链路不触发译文清理或目标语言协调', () => {
  const sidePanel = read('../src/sidePanel/SidePanelProvider.ts');
  const extension = read('../src/extension.ts');
  const switchSrc = read('../src/webviews/sidePanel/i18n/uiLanguageSwitch.ts');
  // requestUiLanguageSwitch 只发送 set-ui-language，不调用目标语言入口
  const uiSwitch = switchSrc.slice(switchSrc.indexOf('export function requestUiLanguageSwitch'));
  assert.ok(uiSwitch.length > 0, '缺少 requestUiLanguageSwitch 实现');
  assert.match(uiSwitch, /set-ui-language/);
  assert.ok(!/beginLanguageSwitch|applyEffectiveTargetLanguage|clearTranslationState|handleTargetLanguageChanged/.test(uiSwitch));
  // 配置变更监听里界面语言分支独立于目标语言分支
  const uiBranch = extension.slice(extension.indexOf("affectsConfiguration('chunzen.ui.language')"));
  const uiBranchBody = uiBranch.slice(0, uiBranch.indexOf("affectsConfiguration('chunzen')"));
  assert.ok(!/handleExternalTargetLanguageChange|handleTargetLanguageChanged|clearCache|trimCache/.test(uiBranchBody));
  // 宿主处理 set-ui-language 不清空会话译文
  const handler = sidePanel.slice(sidePanel.indexOf('private async handleSetUiLanguage'));
  const handlerBody = handler.slice(0, handler.indexOf('/** VS Code 外部'));
  assert.ok(!/clearAllTranslationsForLanguageSwitch|languageEpoch|saveTargetLanguage/.test(handlerBody));
});

test('补译剩余按钮文案在 zh-CN / en 字典中均存在且占位符一致', () => {
  assert.ok('translation.retryMissing' in zhCN);
  assert.ok('translation.retryMissing' in en);
  assert.match(zhCN['translation.retryMissing'], /\{count\}/);
  assert.match(en['translation.retryMissing'], /\{count\}/);
  assert.equal(formatMessage(zhCN['translation.retryMissing'], { count: 3 }), '补译剩余 (3)');
  assert.equal(formatMessage(en['translation.retryMissing'], { count: 3 }), 'Retry Missing (3)');
});
