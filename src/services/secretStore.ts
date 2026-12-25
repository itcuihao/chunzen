import * as vscode from 'vscode';
import { parseOpenAiProfiles } from './engines/openaiProfiles';

export const SECRET_KEYS = {
  BAIDU_SECRET_KEY: 'chunzen.secret.baidu.secretKey',
  DEEPL_API_KEY: 'chunzen.secret.deepl.apiKey',
  OPENAI_LEGACY_API_KEY: 'chunzen.secret.openai.legacyApiKey',
  CUSTOM_HEADERS: 'chunzen.secret.custom.headers',
  OPENALEX_API_KEY: 'chunzen.secret.academicData.openalex.apiKey',
  SEMANTIC_SCHOLAR_API_KEY: 'chunzen.secret.academicData.semanticScholar.apiKey'
} as const;

const PROFILE_SECRET_PREFIX = 'chunzen.secret.openai.profile.';
const PROFILE_SECRET_SUFFIX = '.apiKey';

export function openAiProfileSecretKey(profileId: string): string {
  return `${PROFILE_SECRET_PREFIX}${profileId}${PROFILE_SECRET_SUFFIX}`;
}

export function stripOpenAiProfileSecrets<T extends { apiKey?: string }>(profiles: T[]): Array<Omit<T, 'apiKey'>> {
  return profiles.map((p) => {
    const copy = { ...p };
    delete copy.apiKey;
    return copy;
  });
}

export function parseSecretHeaders(raw: string): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v;
        else if (v !== undefined && v !== null) out[k] = String(v);
      }
      return out;
    }
  } catch {
    // ignore invalid json
  }
  return {};
}

export class SecretStore {
  private storage: vscode.SecretStorage | undefined;
  private cache = new Map<string, string>();
  private watchedKeys = new Set<string>();
  private keyVersions = new Map<string, number>();
  private listeners = new Set<(key: string) => void>();

  private bumpVersion(key: string): number {
    const next = (this.keyVersions.get(key) ?? 0) + 1;
    this.keyVersions.set(key, next);
    return next;
  }

  private notifyChange(key: string): void {
    for (const listener of this.listeners) {
      try {
        listener(key);
      } catch {
        // ignore listener errors
      }
    }
  }

  onDidChange(listener: (key: string) => void): vscode.Disposable {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      }
    };
  }

  async init(storage: vscode.SecretStorage, profileIds: string[] = []): Promise<vscode.Disposable> {
    this.storage = storage;
    this.cache.clear();
    this.watchedKeys.clear();
    this.keyVersions.clear();

    const keys: string[] = [
      ...Object.values(SECRET_KEYS),
      ...profileIds.filter(Boolean).map(openAiProfileSecretKey)
    ];
    for (const key of keys) {
      this.watchedKeys.add(key);
    }

    await Promise.all(
      keys.map(async (key) => {
        try {
          const val = await storage.get(key);
          if (typeof val === 'string' && val.trim()) {
            this.cache.set(key, val.trim());
          }
        } catch {
          // ignore individual read failures
        }
      })
    );

    if (typeof storage.onDidChange === 'function') {
      return storage.onDidChange(async (e) => {
        if (!this.storage) return;
        if (!this.watchedKeys.has(e.key) && !e.key.startsWith(PROFILE_SECRET_PREFIX)) return;
        const versionAtStart = this.keyVersions.get(e.key) ?? 0;
        try {
          const val = await this.storage.get(e.key);
          // 若读取期间本进程已对该 key 发起更新/删除，丢弃过期回写
          if ((this.keyVersions.get(e.key) ?? 0) !== versionAtStart) return;
          if (typeof val === 'string' && val.trim()) {
            this.cache.set(e.key, val.trim());
          } else {
            this.cache.delete(e.key);
          }
          this.notifyChange(e.key);
        } catch {
          // ignore
        }
      });
    }

    return { dispose: () => {} };
  }

  isInitialized(): boolean {
    return this.storage !== undefined;
  }

  getCached(key: string): string {
    return this.cache.get(key) ?? '';
  }

  async set(key: string, value: string): Promise<void> {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    this.watchedKeys.add(key);
    this.bumpVersion(key);
    if (!trimmed) {
      this.cache.delete(key);
      if (this.storage) {
        await this.storage.delete(key);
      }
      return;
    }
    this.cache.set(key, trimmed);
    if (this.storage) {
      await this.storage.store(key, trimmed);
    }
  }

  async delete(key: string): Promise<void> {
    this.bumpVersion(key);
    this.cache.delete(key);
    if (this.storage) {
      await this.storage.delete(key);
    }
  }

  /** 仅用于单元测试重置状态 */
  reset(): void {
    this.storage = undefined;
    this.cache.clear();
    this.watchedKeys.clear();
    this.keyVersions.clear();
    this.listeners.clear();
  }
}

export const secretStore = new SecretStore();

export async function clearPlaintextSetting(
  cfg: vscode.WorkspaceConfiguration,
  key: string,
  emptyValue: unknown = undefined,
  allowWorkspaceFolder = false
): Promise<void> {
  const inspected = typeof cfg.inspect === 'function' ? cfg.inspect(key) : undefined;
  if (inspected && typeof inspected === 'object') {
    if (inspected.globalValue !== undefined) {
      await cfg.update(key, emptyValue, vscode.ConfigurationTarget.Global);
    }
    if (inspected.workspaceValue !== undefined) {
      await cfg.update(key, emptyValue, vscode.ConfigurationTarget.Workspace);
    }
    if (allowWorkspaceFolder && inspected.workspaceFolderValue !== undefined) {
      await cfg.update(key, emptyValue, vscode.ConfigurationTarget.WorkspaceFolder);
    }
    return;
  }
  await cfg.update(key, emptyValue, vscode.ConfigurationTarget.Global);
}

type ScopedEntry<T> = {
  cfg: vscode.WorkspaceConfiguration;
  target: vscode.ConfigurationTarget;
  value: T;
};

function collectScopedValues<T>(section: string, key: string): ScopedEntry<T>[] {
  const entries: ScopedEntry<T>[] = [];
  const rootCfg = vscode.workspace.getConfiguration(section);
  const inspected = typeof rootCfg.inspect === 'function' ? rootCfg.inspect<T>(key) : undefined;
  if (inspected && typeof inspected === 'object') {
    if (inspected.workspaceValue !== undefined) {
      entries.push({ cfg: rootCfg, target: vscode.ConfigurationTarget.Workspace, value: inspected.workspaceValue });
    }
    if (inspected.globalValue !== undefined) {
      entries.push({ cfg: rootCfg, target: vscode.ConfigurationTarget.Global, value: inspected.globalValue });
    }
  } else {
    const fallback = rootCfg.get<T>(key);
    if (fallback !== undefined) {
      entries.push({ cfg: rootCfg, target: vscode.ConfigurationTarget.Global, value: fallback });
    }
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const folder of folders) {
    const folderCfg = vscode.workspace.getConfiguration(section, folder.uri);
    const folderInspected = typeof folderCfg.inspect === 'function' ? folderCfg.inspect<T>(key) : undefined;
    if (folderInspected?.workspaceFolderValue !== undefined) {
      entries.push({
        cfg: folderCfg,
        target: vscode.ConfigurationTarget.WorkspaceFolder,
        value: folderInspected.workspaceFolderValue
      });
    }
  }
  return entries;
}

async function migrateSingleStringSecret(
  store: SecretStore,
  section: string,
  key: string,
  secretKey: string,
  label: string,
  migratedKeys: string[],
  onMigratedValue?: (value: string) => Promise<void>
): Promise<void> {
  const entries = collectScopedValues<unknown>(section, key);
  for (const entry of entries) {
    const trimmed = typeof entry.value === 'string' ? entry.value.trim() : '';
    if (!trimmed) continue;
    if (!store.getCached(secretKey)) {
      await store.set(secretKey, trimmed);
      if (!migratedKeys.includes(label)) {
        migratedKeys.push(label);
      }
    }
    if (onMigratedValue) {
      await onMigratedValue(trimmed);
    }
    await entry.cfg.update(key, undefined, entry.target);
  }
}

/**
 * 幂等迁移老版本 settings.json 中的 7 处明文密钥至 SecretStorage，并按作用域独立清理明文。
 * - 若 SecretStorage 中已有值，不会覆盖新值，但仍会清理残留明文。
 * - 单项失败不会中断其他密钥迁移。
 */
export async function migrateLegacyPlaintextSecrets(store: SecretStore = secretStore): Promise<{
  migratedCount: number;
  migratedKeys: string[];
}> {
  if (!store.isInitialized()) {
    return { migratedCount: 0, migratedKeys: [] };
  }

  const migratedKeys: string[] = [];
  const safeRun = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      console.warn('[ChunZen] 明文密钥迁移单项失败，已跳过:', err);
    }
  };

  // 1. 百度 secretKey
  await safeRun(() =>
    migrateSingleStringSecret(
      store,
      'chunzen.translation',
      'baidu.secretKey',
      SECRET_KEYS.BAIDU_SECRET_KEY,
      'baidu.secretKey',
      migratedKeys
    )
  );

  // 2. DeepL apiKey
  await safeRun(() =>
    migrateSingleStringSecret(
      store,
      'chunzen.translation',
      'deepl.apiKey',
      SECRET_KEYS.DEEPL_API_KEY,
      'deepl.apiKey',
      migratedKeys
    )
  );

  // 3. OpenAI profiles[] 中的 apiKey（按各作用域独立脱敏写回，绝不跨作用域覆盖）
  let hasAnyProfiles = false;
  await safeRun(async () => {
    const profileEntries = collectScopedValues<unknown>('chunzen.translation', 'openai.profiles');
    for (const entry of profileEntries) {
      const parsedProfiles = parseOpenAiProfiles(entry.value);
      if (parsedProfiles.length > 0) hasAnyProfiles = true;
      let scopeHadPlaintext = false;
      for (const profile of parsedProfiles) {
        const key = profile.apiKey.trim();
        if (!key) continue;
        scopeHadPlaintext = true;
        const secretKey = openAiProfileSecretKey(profile.id);
        if (!store.getCached(secretKey)) {
          await store.set(secretKey, key);
          const label = `openai.profiles.${profile.id}`;
          if (!migratedKeys.includes(label)) {
            migratedKeys.push(label);
          }
        }
      }
      if (scopeHadPlaintext) {
        const sanitized = stripOpenAiProfileSecrets(parsedProfiles);
        await entry.cfg.update('openai.profiles', sanitized, entry.target);
      }
    }
  });

  // 4. OpenAI 旧单组 apiKey
  await safeRun(() =>
    migrateSingleStringSecret(
      store,
      'chunzen.translation',
      'openai.apiKey',
      SECRET_KEYS.OPENAI_LEGACY_API_KEY,
      'openai.apiKey',
      migratedKeys,
      async (legacyKey) => {
        if (!hasAnyProfiles && !store.getCached(openAiProfileSecretKey('default'))) {
          await store.set(openAiProfileSecretKey('default'), legacyKey);
        }
      }
    )
  );

  // 5. 自定义引擎 headers
  await safeRun(async () => {
    const headerEntries = collectScopedValues<unknown>('chunzen.translation', 'custom.headers');
    for (const entry of headerEntries) {
      let serializedHeaders = '';
      if (typeof entry.value === 'string' && entry.value.trim()) {
        const parsed = parseSecretHeaders(entry.value);
        if (Object.keys(parsed).length > 0) serializedHeaders = JSON.stringify(parsed);
      } else if (entry.value && typeof entry.value === 'object' && !Array.isArray(entry.value)) {
        const kv = Object.entries(entry.value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== '');
        if (kv.length > 0) {
          serializedHeaders = JSON.stringify(Object.fromEntries(kv));
        }
      }
      if (!serializedHeaders) continue;
      if (!store.getCached(SECRET_KEYS.CUSTOM_HEADERS)) {
        await store.set(SECRET_KEYS.CUSTOM_HEADERS, serializedHeaders);
        if (!migratedKeys.includes('custom.headers')) {
          migratedKeys.push('custom.headers');
        }
      }
      await entry.cfg.update('custom.headers', undefined, entry.target);
    }
  });

  // 6. OpenAlex BYOK apiKey
  await safeRun(() =>
    migrateSingleStringSecret(
      store,
      'chunzen.academicData',
      'openalex.apiKey',
      SECRET_KEYS.OPENALEX_API_KEY,
      'academicData.openalex.apiKey',
      migratedKeys
    )
  );

  // 7. Semantic Scholar BYOK apiKey
  await safeRun(() =>
    migrateSingleStringSecret(
      store,
      'chunzen.academicData',
      'semanticScholar.apiKey',
      SECRET_KEYS.SEMANTIC_SCHOLAR_API_KEY,
      'academicData.semanticScholar.apiKey',
      migratedKeys
    )
  );

  return { migratedCount: migratedKeys.length, migratedKeys };
}
