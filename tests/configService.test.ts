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

test('未显式配置 targetLanguage 时跟随 vscode.env.language', () => {
  const service = new ConfigService();
  const original = (globalThis as any).__chunzenTestLocale;
  try {
    (globalThis as any).__chunzenTestLocale = 'ja';
    assert.equal(service.getTranslationConfig().targetLanguage, 'ja');

    (globalThis as any).__chunzenTestLocale = 'pt-br';
    assert.equal(service.getTranslationConfig().targetLanguage, 'pt-BR');

    (globalThis as any).__chunzenTestLocale = 'zh-tw';
    assert.equal(service.getTranslationConfig().targetLanguage, 'zh-TW');

    (globalThis as any).__chunzenTestLocale = undefined;
    assert.equal(service.getTranslationConfig().targetLanguage, 'zh-CN');
  } finally {
    (globalThis as any).__chunzenTestLocale = original;
  }
});

test('用户显式配置（含显式 zh-CN）严格尊重，不被 vscode.env.language 覆盖', () => {
  const service = new ConfigService();
  const original = (globalThis as any).__chunzenTestLocale;
  try {
    (globalThis as any).__chunzenTestLocale = 'ja';
    (globalThis as any).__chunzenTestConfig['chunzen.translation'].targetLanguage = 'zh-CN';
    assert.equal(service.getTranslationConfig().targetLanguage, 'zh-CN');

    (globalThis as any).__chunzenTestInspect = {
      'chunzen.translation': {
        targetLanguage: {
          key: 'targetLanguage',
          defaultValue: 'zh-CN',
          globalValue: 'zh-CN',
          workspaceValue: undefined,
          workspaceFolderValue: undefined
        }
      }
    };
    (globalThis as any).__chunzenTestLocale = 'fr';
    assert.equal(service.getTranslationConfig().targetLanguage, 'zh-CN');

    // 仅工作区级显式配置同样生效
    (globalThis as any).__chunzenTestInspect = {
      'chunzen.translation': {
        targetLanguage: {
          key: 'targetLanguage',
          defaultValue: 'zh-CN',
          globalValue: undefined,
          workspaceValue: 'de',
          workspaceFolderValue: undefined
        }
      }
    };
    assert.equal(service.getTranslationConfig().targetLanguage, 'de');
  } finally {
    (globalThis as any).__chunzenTestLocale = original;
    delete (globalThis as any).__chunzenTestInspect;
  }
});

test('inspect 表明未配置时跟随 vscode.env.language（含显式值均为 undefined）', () => {
  const service = new ConfigService();
  const original = (globalThis as any).__chunzenTestLocale;
  try {
    (globalThis as any).__chunzenTestInspect = {
      'chunzen.translation': {
        targetLanguage: {
          key: 'targetLanguage',
          defaultValue: 'zh-CN',
          globalValue: undefined,
          workspaceValue: undefined,
          workspaceFolderValue: undefined
        }
      }
    };
    (globalThis as any).__chunzenTestLocale = 'ko';
    assert.equal(service.getTranslationConfig().targetLanguage, 'ko');
  } finally {
    (globalThis as any).__chunzenTestLocale = original;
    delete (globalThis as any).__chunzenTestInspect;
  }
});
