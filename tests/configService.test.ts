import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigService } from '../src/services/configService.ts';

beforeEach(() => {
  (globalThis as any).__chunzenTestConfig = {
    'chunzen.translation': {},
    'chunzen.cache': {},
    'chunzen.layout': {},
    'chunzen.journal': {},
    'chunzen.sidePanel': {},
    'chunzen.ui': {}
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

// ── 界面语言（chunzen.ui.language） ──

test('getUiLanguage / getResolvedUiLanguage: 默认 auto，非法值归一化为 auto', () => {
  const service = new ConfigService();
  const originalLocale = (globalThis as any).__chunzenTestLocale;
  try {
    (globalThis as any).__chunzenTestLocale = 'zh-cn';
    assert.equal(service.getUiLanguage(), 'auto');
    assert.equal(service.getResolvedUiLanguage(), 'zh-CN');

    (globalThis as any).__chunzenTestConfig['chunzen.ui'].language = 'en';
    assert.equal(service.getUiLanguage(), 'en');
    assert.equal(service.getResolvedUiLanguage(), 'en');

    (globalThis as any).__chunzenTestConfig['chunzen.ui'].language = 'invalid';
    assert.equal(service.getUiLanguage(), 'auto');
    assert.equal(service.getResolvedUiLanguage(), 'zh-CN');
  } finally {
    (globalThis as any).__chunzenTestLocale = originalLocale;
  }
});

test('getResolvedUiLanguage: auto 跟随 vscode.env.language（zh-* 均为 zh-CN，其余 en）', () => {
  const service = new ConfigService();
  const originalLocale = (globalThis as any).__chunzenTestLocale;
  try {
    const cases: Array<[string | undefined, 'zh-CN' | 'en']> = [
      ['zh-cn', 'zh-CN'],
      ['zh-tw', 'zh-CN'],
      ['zh-hk', 'zh-CN'],
      ['ja', 'en'],
      ['ko', 'en'],
      ['en', 'en'],
      [undefined, 'en']
    ];
    for (const [locale, expected] of cases) {
      (globalThis as any).__chunzenTestLocale = locale;
      assert.equal(service.getResolvedUiLanguage(), expected, `locale=${String(locale)}`);
    }

    // 显式覆盖优先于 VS Code locale
    (globalThis as any).__chunzenTestConfig['chunzen.ui'].language = 'en';
    (globalThis as any).__chunzenTestLocale = 'zh-cn';
    assert.equal(service.getResolvedUiLanguage(), 'en');
    (globalThis as any).__chunzenTestConfig['chunzen.ui'].language = 'zh-CN';
    (globalThis as any).__chunzenTestLocale = 'ja';
    assert.equal(service.getResolvedUiLanguage(), 'zh-CN');
  } finally {
    (globalThis as any).__chunzenTestLocale = originalLocale;
  }
});

test('saveUiLanguage: 写入全局设置、归一化非法值并返回重读的实际生效状态', async () => {
  const service = new ConfigService();
  const originalLocale = (globalThis as any).__chunzenTestLocale;
  const originalUpdates = (globalThis as any).__chunzenTestConfigUpdates;
  try {
    (globalThis as any).__chunzenTestLocale = 'ja';
    (globalThis as any).__chunzenTestLocale = 'ko';
    const savedEn = await service.saveUiLanguage('en');
    assert.deepEqual(savedEn, { uiLanguage: 'en', resolvedUiLanguage: 'en' });
    assert.equal((globalThis as any).__chunzenTestConfig['chunzen.ui'].language, 'en');

    const savedAuto = await service.saveUiLanguage('auto');
    assert.deepEqual(savedAuto, { uiLanguage: 'auto', resolvedUiLanguage: 'en' });

    const savedInvalid = await service.saveUiLanguage('fr');
    assert.deepEqual(savedInvalid, { uiLanguage: 'auto', resolvedUiLanguage: 'en' });
    assert.equal((globalThis as any).__chunzenTestConfig['chunzen.ui'].language, 'auto');

    const updates = ((globalThis as any).__chunzenTestConfigUpdates as Array<{ section: string; key: string; target: number }>)
      .filter((u) => u.section === 'chunzen.ui');
    assert.ok(updates.length >= 3);
    for (const u of updates) {
      assert.equal(u.key, 'language');
      assert.equal(u.target, 1, '界面语言必须写入全局设置（ConfigurationTarget.Global）');
    }
  } finally {
    (globalThis as any).__chunzenTestLocale = originalLocale;
    (globalThis as any).__chunzenTestConfigUpdates = originalUpdates;
  }
});

test('saveUiLanguage: 写入失败向上抛错，不谎报成功', async () => {
  const service = new ConfigService();
  const originalError = (globalThis as any).__chunzenTestUpdateError;
  try {
    (globalThis as any).__chunzenTestUpdateError = new Error('readonly settings');
    await assert.rejects(() => service.saveUiLanguage('en'), /readonly settings/);
  } finally {
    (globalThis as any).__chunzenTestUpdateError = originalError;
  }
});

test('界面语言与翻译目标语言解耦：互相切换不干扰', async () => {
  const service = new ConfigService();
  const originalLocale = (globalThis as any).__chunzenTestLocale;
  const originalUpdates = (globalThis as any).__chunzenTestConfigUpdates;
  try {
    (globalThis as any).__chunzenTestLocale = 'zh-cn';
    // 先把目标语言设为英文，再切界面语言为中文：目标语言不应被改动
    await service.saveTargetLanguage('en');
    await service.saveUiLanguage('zh-CN');
    assert.equal(service.getTranslationConfig().targetLanguage, 'en');
    assert.equal(service.getUiLanguage(), 'zh-CN');
    assert.equal(service.getResolvedUiLanguage(), 'zh-CN');

    // 再切目标语言为日文：界面语言不应被改动
    (globalThis as any).__chunzenTestLocale = 'ja';
    await service.saveUiLanguage('en');
    await service.saveTargetLanguage('ja');
    assert.equal(service.getTranslationConfig().targetLanguage, 'ja');
    assert.equal(service.getUiLanguage(), 'en');
    assert.equal(service.getResolvedUiLanguage(), 'en');

    // saveUiLanguage 只写 chunzen.ui.language，不触碰 chunzen.translation
    const uiUpdates = ((globalThis as any).__chunzenTestConfigUpdates as Array<{ section: string; key: string }>)
      .filter((u) => u.section === 'chunzen.ui');
    assert.ok(uiUpdates.every((u) => u.key === 'language'));
  } finally {
    (globalThis as any).__chunzenTestLocale = originalLocale;
    (globalThis as any).__chunzenTestConfigUpdates = originalUpdates;
  }
});

test('学术数据源配置：默认空字符串，保存时 trim 并写入全局设置', async () => {
  const service = new ConfigService();
  assert.deepEqual(service.getAcademicDataConfig(), {
    openalexApiKey: '',
    semanticScholarApiKey: ''
  });

  await service.saveAcademicDataConfig({
    openalexApiKey: '  oa-key  ',
    semanticScholarApiKey: ' s2-key '
  });
  assert.deepEqual(service.getAcademicDataConfig(), {
    openalexApiKey: 'oa-key',
    semanticScholarApiKey: 's2-key'
  });
  const updates = ((globalThis as any).__chunzenTestConfigUpdates || []) as Array<{ section: string; key: string; value: unknown }>;
  const relevant = updates.filter((u) => u.section === 'chunzen.academicData');
  assert.ok(relevant.some((u) => u.key === 'openalex.apiKey' && u.value === 'oa-key'));
  assert.ok(relevant.some((u) => u.key === 'semanticScholar.apiKey' && u.value === 's2-key'));
});
