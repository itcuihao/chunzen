import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import {
  SECRET_KEYS, SecretStore, migrateLegacyPlaintextSecrets, openAiProfileSecretKey
} from '../src/services/secretStore.ts';

const globals = globalThis as any;
afterEach(() => {
  delete globals.__chunzenTestInspect;
  delete globals.__chunzenTestConfig;
  delete globals.__chunzenTestConfigUpdates;
  delete (vscode.workspace as any).workspaceFolders;
});

async function migrate(settings: Record<string, unknown>, initial: Record<string, string> = {}) {
  globals.__chunzenTestInspect = { 'chunzen.translation': settings };
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file('/folder') }];
  const updates: Array<{ key: string; target: number; value: unknown }> = [];
  globals.__chunzenTestConfigUpdates = updates;
  const secrets = new Map(Object.entries(initial));
  const store = new SecretStore();
  await store.init({
    async get(key: string) { return secrets.get(key); },
    async store(key: string, value: string) { secrets.set(key, value); }
  } as vscode.SecretStorage);
  const result = await migrateLegacyPlaintextSecrets(store);
  return { result, secrets, updates };
}

test('相同明文去除空白后只迁移一次，清理用户、工作区和文件夹配置', async () => {
  const profile = { id: 'p', apiKey: ' profile ' };
  const { result, secrets, updates } = await migrate({
    'deepl.apiKey': { globalValue: ' key ', workspaceValue: 'key', workspaceFolderValue: 'key' },
    'openai.profiles': { globalValue: [profile], workspaceValue: [{ id: 'p', apiKey: 'profile' }], workspaceFolderValue: [profile] }
  });
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.migratedCount, 2);
  assert.equal(secrets.get(SECRET_KEYS.DEEPL_API_KEY), 'key');
  assert.equal(secrets.get(openAiProfileSecretKey('p')), 'profile');
  for (const key of ['deepl.apiKey', 'openai.profiles']) {
    const writes = updates.filter((u) => u.key === key);
    assert.deepEqual(writes.map((u) => u.target).sort(), [1, 2, 3]);
    for (const write of writes) assert.deepEqual(write.value, key === 'deepl.apiKey' ? undefined : [{ id: 'p' }]);
  }
});

test('跨作用域冲突保留所有明文，不写入旧版密钥或默认 Profile', async () => {
  const { result, secrets, updates } = await migrate({
    'openai.apiKey': { globalValue: 'a', workspaceValue: 'a', workspaceFolderValue: 'b' }
  });
  assert.deepEqual(result.conflicts, ['openai.apiKey']);
  assert.equal(result.migratedCount, 0);
  assert.equal(secrets.size, 0);
  assert.deepEqual(updates, []);
});

test('按 Profile ID 隔离冲突，保留冲突原文及已有凭据，清理其他项', async () => {
  const global = { id: 'p', apiKey: ' a ', extra: 1 };
  const workspace = { id: 'p', apiKey: 'b' };
  const { result, secrets, updates } = await migrate({
    'openai.profiles': {
      globalValue: [global, { id: 'hidden', apiKey: 'old' }],
      workspaceValue: [workspace, { id: 'ok', apiKey: 'new' }]
    }
  }, { [openAiProfileSecretKey('hidden')]: 'existing' });
  assert.deepEqual(result.conflicts, ['openai.profiles.p']);
  assert.deepEqual(result.migratedKeys, ['openai.profiles.ok']);
  assert.equal(secrets.has(openAiProfileSecretKey('p')), false);
  assert.equal(secrets.get(openAiProfileSecretKey('hidden')), 'existing');
  assert.equal(secrets.get(openAiProfileSecretKey('ok')), 'new');
  assert.deepEqual(updates.find((u) => u.target === 1)?.value, [global, { id: 'hidden' }]);
  assert.deepEqual(updates.find((u) => u.target === 2)?.value, [workspace, { id: 'ok' }]);
});
