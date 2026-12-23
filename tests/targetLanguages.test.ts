import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TARGET_LANGUAGES,
  TARGET_LANGUAGE_CODES,
  normalizeTargetLanguage,
  getTargetLanguageDefinition,
  isCjkTargetLanguage,
  resolveTargetLanguageFromLocale
} from '../src/services/engines/targetLanguages.ts';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const props = pkg.contributes.configuration.properties;

test('目标语言表覆盖 9 种主流学术语言与引擎映射（含 pt-BR）', () => {
  assert.deepEqual(
    TARGET_LANGUAGES.map((d) => [d.code, d.baidu, d.deepl, d.customHttp]),
    [
      ['zh-CN', 'zh', 'ZH', 'ZH'],
      ['zh-TW', 'cht', 'ZH-HANT', 'ZH-TW'],
      ['en', 'en', 'EN', 'EN'],
      ['ja', 'jp', 'JA', 'JA'],
      ['ko', 'kor', 'KO', 'KO'],
      ['fr', 'fra', 'FR', 'FR'],
      ['de', 'de', 'DE', 'DE'],
      ['es', 'spa', 'ES', 'ES'],
      ['pt-BR', 'pt', 'PT-BR', 'PT-BR']
    ]
  );
  for (const def of TARGET_LANGUAGES) {
    assert.ok(def.label.length > 0);
    assert.ok(def.llmDescription.length > 0);
  }
  const pt = getTargetLanguageDefinition('pt-BR');
  assert.equal(pt.code, 'pt-BR');
  assert.equal(pt.label, 'Português (Brasil)');
  assert.equal(pt.baidu, 'pt');
  assert.equal(pt.deepl, 'PT-BR');
  assert.equal(pt.customHttp, 'PT-BR');
  assert.equal(pt.llmDescription, 'Brazilian Portuguese');
});

test('normalizeTargetLanguage: 未知、空值、非字符串回退 zh-CN', () => {
  assert.equal(normalizeTargetLanguage('ja'), 'ja');
  assert.equal(normalizeTargetLanguage('zh-TW'), 'zh-TW');
  assert.equal(normalizeTargetLanguage('pt-BR'), 'pt-BR');
  assert.equal(normalizeTargetLanguage('unknown'), 'zh-CN');
  assert.equal(normalizeTargetLanguage(''), 'zh-CN');
  assert.equal(normalizeTargetLanguage(undefined), 'zh-CN');
  assert.equal(normalizeTargetLanguage(null), 'zh-CN');
  assert.equal(normalizeTargetLanguage(42), 'zh-CN');
});

test('resolveTargetLanguageFromLocale: vscode.env.language 映射为受控目标语言', () => {
  const cases: Array<[unknown, string]> = [
    ['zh-cn', 'zh-CN'],
    ['zh-hans', 'zh-CN'],
    ['zh-Hans', 'zh-CN'],
    ['zh-tw', 'zh-TW'],
    ['zh-hant', 'zh-TW'],
    ['zh-hk', 'zh-TW'],
    ['pt-br', 'pt-BR'],
    ['pt', 'pt-BR'],
    ['ja', 'ja'],
    ['ja-JP', 'ja'],
    ['ko', 'ko'],
    ['ko-KR', 'ko'],
    ['fr', 'fr'],
    ['fr-FR', 'fr'],
    ['de', 'de'],
    ['de-DE', 'de'],
    ['es', 'es'],
    ['es-ES', 'es'],
    ['en', 'en'],
    ['en-US', 'en'],
    ['ru', 'zh-CN'],
    ['', 'zh-CN'],
    [undefined, 'zh-CN'],
    [null, 'zh-CN'],
    [123, 'zh-CN']
  ];
  for (const [locale, expected] of cases) {
    assert.equal(resolveTargetLanguageFromLocale(locale), expected, `locale=${String(locale)}`);
  }
});

test('getTargetLanguageDefinition 只返回受控表项', () => {
  assert.equal(getTargetLanguageDefinition('fr').customHttp, 'FR');
  assert.equal(getTargetLanguageDefinition('pt-BR').deepl, 'PT-BR');
  assert.equal(getTargetLanguageDefinition('nope').code, 'zh-CN');
});

test('isCjkTargetLanguage: 中文/日文为 CJK，韩文、西文与葡语不是', () => {
  assert.equal(isCjkTargetLanguage('zh-CN'), true);
  assert.equal(isCjkTargetLanguage('zh-TW'), true);
  assert.equal(isCjkTargetLanguage('ja'), true);
  assert.equal(isCjkTargetLanguage('ko'), false);
  assert.equal(isCjkTargetLanguage('en'), false);
  assert.equal(isCjkTargetLanguage('fr'), false);
  assert.equal(isCjkTargetLanguage('pt-BR'), false);
});

test('package.json 枚举与目标语言表严格一致且默认 zh-CN', () => {
  const prop = props['chunzen.translation.targetLanguage'];
  assert.ok(prop, '缺少 chunzen.translation.targetLanguage 配置项');
  assert.equal(prop.type, 'string');
  assert.equal(prop.default, 'zh-CN');
  assert.deepEqual(prop.enum, [...TARGET_LANGUAGE_CODES]);
  assert.ok(prop.enum.includes('pt-BR'));
});

test('package.nls 中英文均声明目标语言描述（含跟随 VS Code 界面语言说明）', () => {
  const en = JSON.parse(readFileSync(new URL('../package.nls.json', import.meta.url), 'utf8'));
  const zh = JSON.parse(readFileSync(new URL('../package.nls.zh-cn.json', import.meta.url), 'utf8'));
  assert.ok(en['chunzen.config.translation_targetLanguage.description']);
  assert.ok(zh['chunzen.config.translation_targetLanguage.description']);
  assert.match(en['chunzen.config.translation_targetLanguage.description'], /VS Code display language/i);
  assert.match(zh['chunzen.config.translation_targetLanguage.description'], /VS Code 界面语言/);
});

test('自定义 HTTP 默认模板使用 {{target_lang}} 占位符', () => {
  const bodyTemplate = props['chunzen.translation.custom.bodyTemplate'].default;
  assert.match(bodyTemplate, /\{\{target_lang\}\}/);
  assert.match(bodyTemplate, /\{\{text\}\}/);
});

test('targetLanguages 模块不依赖 vscode（可供 webview 共用）', () => {
  const source = readFileSync(new URL('../src/services/engines/targetLanguages.ts', import.meta.url), 'utf8');
  assert.ok(!/from ['"]vscode['"]|require\(['"]vscode['"]\)/.test(source));
});
