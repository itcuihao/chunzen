import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_EXPLAIN_SYSTEM_PROMPT,
  DEFAULT_TRANSLATION_SYSTEM_PROMPT,
  buildDefaultTranslationPrompt,
  resolveTranslationSystemPrompt,
  buildExplainSystemPrompt,
  parseExplainOutput
} from '../src/services/engines/llmPrompt.ts';

test('释义 prompt 与翻译 prompt 不同：释义要求先译文后解释', () => {
  assert.notEqual(AI_EXPLAIN_SYSTEM_PROMPT, DEFAULT_TRANSLATION_SYSTEM_PROMPT);
  assert.match(AI_EXPLAIN_SYSTEM_PROMPT, /译文：/);
  assert.match(AI_EXPLAIN_SYSTEM_PROMPT, /解释：/);
});

test('释义 prompt 注入命中的术语表；无术语时保持原样', () => {
  assert.equal(buildExplainSystemPrompt([]), AI_EXPLAIN_SYSTEM_PROMPT);
  const withTerms = buildExplainSystemPrompt([{ id: '1', source: 'circRNA', target: '环状RNA' }]);
  assert.ok(withTerms.startsWith(AI_EXPLAIN_SYSTEM_PROMPT));
  assert.match(withTerms, /circRNA -> 环状RNA/);
});

test('解析标准“译文/解释”输出', () => {
  assert.deepEqual(
    parseExplainOutput('译文：环状RNA\n解释：一类共价闭合的非编码RNA。'),
    { translation: '环状RNA', explanation: '一类共价闭合的非编码RNA。' }
  );
});

test('解析支持半角冒号与多行内容', () => {
  assert.deepEqual(
    parseExplainOutput('译文: 第一行\n第二行\n解释: 说明A\n说明B'),
    { translation: '第一行\n第二行', explanation: '说明A\n说明B' }
  );
});

test('只有译文时 explanation 为空', () => {
  assert.deepEqual(parseExplainOutput('译文：环状RNA'), { translation: '环状RNA', explanation: undefined });
});

test('模型未遵循格式时整段作为解释，内容不丢失', () => {
  assert.deepEqual(parseExplainOutput('这是一段自由格式的说明。'), { explanation: '这是一段自由格式的说明。' });
});

test('空输出返回空对象', () => {
  assert.deepEqual(parseExplainOutput('   '), {});
});

test('默认翻译 prompt：zh-CN 保持原有指令，其他语言按目标语言生成', () => {
  assert.equal(buildDefaultTranslationPrompt('zh-CN'), DEFAULT_TRANSLATION_SYSTEM_PROMPT);
  const ja = buildDefaultTranslationPrompt('ja');
  assert.match(ja, /日本語|Japanese/);
  assert.notEqual(ja, DEFAULT_TRANSLATION_SYSTEM_PROMPT);
  assert.match(buildDefaultTranslationPrompt('fr'), /Français|French/);
});

test('resolveTranslationSystemPrompt: 空/旧默认按语言重生成，自定义替换占位符并追加指令', () => {
  assert.equal(resolveTranslationSystemPrompt('', 'en'), buildDefaultTranslationPrompt('en'));
  assert.equal(
    resolveTranslationSystemPrompt(DEFAULT_TRANSLATION_SYSTEM_PROMPT, 'de'),
    buildDefaultTranslationPrompt('de')
  );
  const custom = resolveTranslationSystemPrompt('Translate to {{target_language}} only.', 'es');
  assert.match(custom, /Translate to Spanish only\./);
  assert.match(custom, /Spanish/);
});

test('释义 prompt 随目标语言联动；非 zh-CN 不注入术语表', () => {
  const terms = [{ id: '1', source: 'circRNA', target: '环状RNA' }];
  const ja = buildExplainSystemPrompt(terms, 'ja');
  assert.match(ja, /Japanese|日本語/);
  assert.ok(!/circRNA/.test(ja));
  assert.match(ja, /译文：/);
  assert.match(ja, /解释：/);
});

test('parseExplainOutput 兼容 Translation/Explanation 标签与英文冒号', () => {
  assert.deepEqual(
    parseExplainOutput('Translation: circular RNA\nExplanation: A closed non-coding RNA.'),
    { translation: 'circular RNA', explanation: 'A closed non-coding RNA.' }
  );
  assert.deepEqual(
    parseExplainOutput('Translation: line1\nline2\nExplanation: detail'),
    { translation: 'line1\nline2', explanation: 'detail' }
  );
});
