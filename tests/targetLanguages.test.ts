import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TARGET_LANGUAGES,
  TARGET_LANGUAGE_CODES,
  normalizeTargetLanguage,
  getTargetLanguageDefinition,
  isCjkTargetLanguage
} from '../src/services/engines/targetLanguages.ts';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const props = pkg.contributes.configuration.properties;

test('目标语言表覆盖 8 种主流学术语言与引擎映射', () => {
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
      ['es', 'spa', 'ES', 'ES']
    ]
  );
  for (const def of TARGET_LANGUAGES) {
    assert.ok(def.label.length > 0);
    assert.ok(def.llmDescription.length > 0);
  }
});

test('normalizeTargetLanguage: 未知、空值、非字符串回退 zh-CN', () => {
  assert.equal(normalizeTargetLanguage('ja'), 'ja');
  assert.equal(normalizeTargetLanguage('zh-TW'), 'zh-TW');
  assert.equal(normalizeTargetLanguage('unknown'), 'zh-CN');
  assert.equal(normalizeTargetLanguage(''), 'zh-CN');
  assert.equal(normalizeTargetLanguage(undefined), 'zh-CN');
  assert.equal(normalizeTargetLanguage(null), 'zh-CN');
  assert.equal(normalizeTargetLanguage(42), 'zh-CN');
});

test('getTargetLanguageDefinition 只返回受控表项', () => {
  assert.equal(getTargetLanguageDefinition('fr').customHttp, 'FR');
  assert.equal(getTargetLanguageDefinition('nope').code, 'zh-CN');
});

test('isCjkTargetLanguage: 中文/日文为 CJK，韩文与西文不是', () => {
  assert.equal(isCjkTargetLanguage('zh-CN'), true);
  assert.equal(isCjkTargetLanguage('zh-TW'), true);
  assert.equal(isCjkTargetLanguage('ja'), true);
  assert.equal(isCjkTargetLanguage('ko'), false);
  assert.equal(isCjkTargetLanguage('en'), false);
  assert.equal(isCjkTargetLanguage('fr'), false);
});

test('package.json 枚举与目标语言表严格一致且默认 zh-CN', () => {
  const prop = props['chunzen.translation.targetLanguage'];
  assert.ok(prop, '缺少 chunzen.translation.targetLanguage 配置项');
  assert.equal(prop.type, 'string');
  assert.equal(prop.default, 'zh-CN');
  assert.deepEqual(prop.enum, [...TARGET_LANGUAGE_CODES]);
});

test('package.nls 中英文均声明目标语言描述', () => {
  const en = JSON.parse(readFileSync(new URL('../package.nls.json', import.meta.url), 'utf8'));
  const zh = JSON.parse(readFileSync(new URL('../package.nls.zh-cn.json', import.meta.url), 'utf8'));
  assert.ok(en['chunzen.config.translation_targetLanguage.description']);
  assert.ok(zh['chunzen.config.translation_targetLanguage.description']);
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
