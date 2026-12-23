import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigService } from '../src/services/configService.ts';

beforeEach(() => {
  (globalThis as any).__chunzenTestConfig = {
    'chunzen.translation': {},
    'chunzen.cache': {},
    'chunzen.layout': {},
    'chunzen.journal': {},
    'chunzen.sidePanel': {}
  };
});

test('getTranslationConfig: targetLanguage 默认 zh-CN，非法值归一化', () => {
  const service = new ConfigService();
  assert.equal(service.getTranslationConfig().targetLanguage, 'zh-CN');

  (globalThis as any).__chunzenTestConfig['chunzen.translation'].targetLanguage = 'ja';
  assert.equal(service.getTranslationConfig().targetLanguage, 'ja');

  (globalThis as any).__chunzenTestConfig['chunzen.translation'].targetLanguage = 'invalid-lang';
  assert.equal(service.getTranslationConfig().targetLanguage, 'zh-CN');
});

test('saveTargetLanguage: 写入合法值并返回重新读取的实际生效值', async () => {
  const service = new ConfigService();
  const saved = await service.saveTargetLanguage('fr');
  assert.equal(saved, 'fr');
  assert.equal((globalThis as any).__chunzenTestConfig['chunzen.translation'].targetLanguage, 'fr');

  const normalized = await service.saveTargetLanguage('not-a-language');
  assert.equal(normalized, 'zh-CN');
  assert.equal((globalThis as any).__chunzenTestConfig['chunzen.translation'].targetLanguage, 'zh-CN');
});

test('自定义 HTTP 默认请求体模板包含 {{target_lang}}', () => {
  const service = new ConfigService();
  assert.match(service.getTranslationConfig().custom.bodyTemplate, /\{\{target_lang\}\}/);
});
