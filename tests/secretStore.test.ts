import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  SECRET_KEYS,
  SecretStore,
  migrateLegacyPlaintextSecrets,
  openAiProfileSecretKey,
  secretStore
} from '../src/services/secretStore.ts';
import { ConfigService } from '../src/services/configService.ts';

function createMockSecretStorage(initial: Record<string, string> = {}) {
  const backing = new Map<string, string>(Object.entries(initial));
  const listeners: Array<(e: { key: string }) => void> = [];
  return {
    backing,
    storage: {
      async get(key: string) {
        return backing.get(key);
      },
      async store(key: string, value: string) {
        backing.set(key, value);
        listeners.forEach((fn) => fn({ key }));
      },
      async delete(key: string) {
        backing.delete(key);
        listeners.forEach((fn) => fn({ key }));
      },
      onDidChange(listener: (e: { key: string }) => void) {
        listeners.push(listener);
        return { dispose: () => {} };
      }
    } as any
  };
}

beforeEach(() => {
  secretStore.reset();
  (globalThis as any).__chunzenTestConfig = {
    'chunzen.translation': {},
    'chunzen.academicData': {},
    'chunzen.cache': {},
    'chunzen.layout': {},
    'chunzen.journal': {},
    'chunzen.sidePanel': {},
    'chunzen.ui': {}
  };
  delete (globalThis as any).__chunzenTestInspect;
});

test('migrateLegacyPlaintextSecrets: 迁移 7 处明文密钥并清理 settings.json', async () => {
  const tCfg = (globalThis as any).__chunzenTestConfig['chunzen.translation'];
  const aCfg = (globalThis as any).__chunzenTestConfig['chunzen.academicData'];

  tCfg['baidu.secretKey'] = 'baidu-sec-123';
  tCfg['deepl.apiKey'] = 'deepl-key-456';
  tCfg['openai.apiKey'] = 'legacy-openai-key';
  tCfg['openai.profiles'] = [
    { id: 'ds', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-ds-111', model: 'deepseek-chat', enabled: true },
    { id: 'glm', name: 'GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'sk-glm-222', model: 'glm-5-flash', enabled: true }
  ];
  tCfg['custom.headers'] = { Authorization: 'Bearer custom-token' };
  aCfg['openalex.apiKey'] = 'oa-key-789';
  aCfg['semanticScholar.apiKey'] = 's2-key-000';

  const mock = createMockSecretStorage();
  const store = new SecretStore();
  await store.init(mock.storage, ['ds', 'glm']);

  const res = await migrateLegacyPlaintextSecrets(store);
  assert.equal(res.migratedCount, 8); // 含 2 个 openai profiles + 其余 6 项

  // SecretStorage 已安全落盘
  assert.equal(mock.backing.get(SECRET_KEYS.BAIDU_SECRET_KEY), 'baidu-sec-123');
  assert.equal(mock.backing.get(SECRET_KEYS.DEEPL_API_KEY), 'deepl-key-456');
  assert.equal(mock.backing.get(SECRET_KEYS.OPENAI_LEGACY_API_KEY), 'legacy-openai-key');
  assert.equal(mock.backing.get(openAiProfileSecretKey('ds')), 'sk-ds-111');
  assert.equal(mock.backing.get(openAiProfileSecretKey('glm')), 'sk-glm-222');
  assert.equal(mock.backing.get(SECRET_KEYS.CUSTOM_HEADERS), JSON.stringify({ Authorization: 'Bearer custom-token' }));
  assert.equal(mock.backing.get(SECRET_KEYS.OPENALEX_API_KEY), 'oa-key-789');
  assert.equal(mock.backing.get(SECRET_KEYS.SEMANTIC_SCHOLAR_API_KEY), 's2-key-000');

  // settings.json 明文已全部清理（删除废弃键）
  assert.equal(tCfg['baidu.secretKey'], undefined);
  assert.equal(tCfg['deepl.apiKey'], undefined);
  assert.equal(tCfg['openai.apiKey'], undefined);
  assert.equal(tCfg['custom.headers'], undefined);
  assert.equal(aCfg['openalex.apiKey'], undefined);
  assert.equal(aCfg['semanticScholar.apiKey'], undefined);
  assert.equal(tCfg['openai.profiles'].length, 2);
  assert.equal(tCfg['openai.profiles'][0].apiKey, undefined);
  assert.equal(tCfg['openai.profiles'][1].apiKey, undefined);
  assert.equal(tCfg['openai.profiles'][0].model, 'deepseek-chat');
});

test('migrateLegacyPlaintextSecrets: 幂等性保护，不覆盖 SecretStorage 中已有的新 Key', async () => {
  const tCfg = (globalThis as any).__chunzenTestConfig['chunzen.translation'];
  tCfg['deepl.apiKey'] = 'old-plaintext-key';

  const mock = createMockSecretStorage({ [SECRET_KEYS.DEEPL_API_KEY]: 'fresh-secret-key' });
  const store = new SecretStore();
  await store.init(mock.storage);

  const res = await migrateLegacyPlaintextSecrets(store);
  assert.equal(res.migratedCount, 0);
  assert.equal(mock.backing.get(SECRET_KEYS.DEEPL_API_KEY), 'fresh-secret-key');
  assert.equal(tCfg['deepl.apiKey'], undefined);
});

test('ConfigService 启用 SecretStore 后保存配置不落盘明文，删除 profile 同步清理密钥', async () => {
  const mock = createMockSecretStorage();
  await secretStore.init(mock.storage, ['p1', 'p2']);

  const service = new ConfigService();
  await service.saveEngineConfig('openai', {
    profiles: JSON.stringify([
      { id: 'p1', name: 'P1', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-p1', model: 'deepseek-chat', enabled: true },
      { id: 'p2', name: 'P2', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-p2', model: 'gpt-4o-mini', enabled: true }
    ])
  });

  const tCfg = (globalThis as any).__chunzenTestConfig['chunzen.translation'];
  assert.equal(tCfg['openai.apiKey'], undefined);
  assert.equal(tCfg['openai.profiles'][0].apiKey, undefined);
  assert.equal(mock.backing.get(openAiProfileSecretKey('p1')), 'sk-p1');
  assert.equal(mock.backing.get(openAiProfileSecretKey('p2')), 'sk-p2');

  // 通过 ConfigService 可透明读回完整 profiles
  const loaded = service.getTranslationConfig().openai.profiles;
  assert.equal(loaded[0].apiKey, 'sk-p1');
  assert.equal(loaded[1].apiKey, 'sk-p2');

  // 删除 p2 后 SecretStorage 中 p2 同步清理
  await service.saveEngineConfig('openai', {
    profiles: JSON.stringify([
      { id: 'p1', name: 'P1', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-p1-new', model: 'deepseek-chat', enabled: true }
    ])
  });
  assert.equal(mock.backing.get(openAiProfileSecretKey('p1')), 'sk-p1-new');
  assert.equal(mock.backing.has(openAiProfileSecretKey('p2')), false);

  // 学术数据源 BYOK 同样走 SecretStorage
  await service.saveAcademicDataConfig({ openalexApiKey: 'oa-new', semanticScholarApiKey: 's2-new' });
  const aCfg = (globalThis as any).__chunzenTestConfig['chunzen.academicData'];
  assert.equal(aCfg['openalex.apiKey'], undefined);
  assert.equal(aCfg['semanticScholar.apiKey'], undefined);
  assert.equal(service.getAcademicDataConfig().openalexApiKey, 'oa-new');
  assert.equal(service.getAcademicDataConfig().semanticScholarApiKey, 's2-new');
});
