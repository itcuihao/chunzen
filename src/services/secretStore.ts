import * as vscode from 'vscode';
import { parseOpenAiProfiles } from './engines/openaiProfiles';

export const SECRET_KEYS = {
  CLOUD_KEY: 'chunzen.secret.cloud.subscription',
  BAIDU_SECRET_KEY: 'chunzen.secret.baidu.secretKey',
  DEEPL_API_KEY: 'chunzen.secret.deepl.apiKey',
  OPENAI_LEGACY_API_KEY: 'chunzen.secret.openai.legacyApiKey',
  CUSTOM_HEADERS: 'chunzen.secret.custom.headers',
  OPENALEX_API_KEY: 'chunzen.secret.academicData.openalex.apiKey',
  SEMANTIC_SCHOLAR_API_KEY: 'chunzen.secret.academicData.semanticScholar.apiKey'
} as const;

export const DOWNLOAD_SOURCE_SECRET_PREFIX = 'chunzen.secret.downloadSource.';
export const DOWNLOAD_SOURCE_SECRET_SUFFIX = '.headers';

export function downloadSourceHeaderSecretKey(sourceId: string): string {
  return `${DOWNLOAD_SOURCE_SECRET_PREFIX}${sourceId}${DOWNLOAD_SOURCE_SECRET_SUFFIX}`;
}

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
        if (!this.watchedKeys.has(e.key) && !e.key.startsWith(PROFILE_SECRET_PREFIX)
          && !e.key.startsWith(DOWNLOAD_SOURCE_SECRET_PREFIX)) return;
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

  async readDownloadHeaders(sourceId: string, origin: string): Promise<Record<string, string>> {
    const key = downloadSourceHeaderSecretKey(sourceId);
    const raw = await this.storage?.get(key);
    if (!raw) return {};
    try {
      const saved = JSON.parse(raw);
      if (saved?.version === 1 && saved.headers) {
        return saved.origin === origin ? parseSecretHeaders(JSON.stringify(saved.headers)) : {};
      }
      return parseSecretHeaders(raw);
    } catch {
      return {};
    }
  }

  getCached(key: string): string {
    return this.cache.get(key) ?? '';
  }

  // 被其他作用域遮蔽的 Profile 可能未在初始化时加载。
  async saveIfMissing(key: string, value: string): Promise<boolean> {
    if (!this.storage || this.getCached(key)) return false;
    const stored = await this.storage.get(key);
    if (stored?.trim()) {
      this.cache.set(key, stored.trim());
      return false;
    }
    await this.set(key, value);
    return true;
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
  conflicts: string[],
  onMigratedValue?: (value: string) => Promise<void>
): Promise<void> {
  const entries = collectScopedValues<unknown>(section, key)
    .filter((entry): entry is ScopedEntry<string> => typeof entry.value === 'string' && !!entry.value.trim());
  const values = new Set(entries.map((entry) => entry.value.trim()));
  if (values.size > 1) {
    conflicts.push(label);
    return;
  }
  const [value] = values;
  if (!value) return;
  if (await store.saveIfMissing(secretKey, value)) migratedKeys.push(label);
  await onMigratedValue?.(value);
  for (const entry of entries) {
    await entry.cfg.update(key, undefined, entry.target);
  }
}

/**
 * 幂等迁移老版本 settings.json 中的 7 处明文密钥至 SecretStorage，并按作用域独立清理明文。
 * - 同一配置项或 Profile 的明文值跨作用域冲突时保留原值并报告。
 * - 若 SecretStorage 中已有值，不会覆盖新值，但仍会清理残留明文。
 * - 单项失败不会中断其他密钥迁移。
 */
export async function migrateLegacyPlaintextSecrets(store: SecretStore = secretStore): Promise<{
  migratedCount: number;
  migratedKeys: string[];
  conflicts: string[];
}> {
  if (!store.isInitialized()) {
    return { migratedCount: 0, migratedKeys: [], conflicts: [] };
  }

  const migratedKeys: string[] = [];
  const conflicts: string[] = [];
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
      migratedKeys,
      conflicts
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
      migratedKeys,
      conflicts
    )
  );

  // 3. OpenAI profiles[] 中的 apiKey（按各作用域独立脱敏写回，绝不跨作用域覆盖）
  let hasAnyProfiles = false;
  await safeRun(async () => {
    const profileEntries = collectScopedValues<unknown>('chunzen.translation', 'openai.profiles')
      .map((entry) => ({ ...entry, profiles: parseOpenAiProfiles(entry.value) }));
    const valuesById = new Map<string, Set<string>>();
    for (const { profiles } of profileEntries) {
      if (profiles.length) hasAnyProfiles = true;
      for (const { id, apiKey } of profiles) {
        if (!apiKey) continue;
        const values = valuesById.get(id) ?? new Set<string>();
        values.add(apiKey);
        valuesById.set(id, values);
      }
    }

    const clearIds = new Set<string>();
    for (const [id, values] of valuesById) {
      const label = `openai.profiles.${id}`;
      if (values.size > 1) {
        conflicts.push(label);
        continue;
      }
      await safeRun(async () => {
        const [value] = values;
        if (await store.saveIfMissing(openAiProfileSecretKey(id), value)) migratedKeys.push(label);
        clearIds.add(id);
      });
    }

    for (const { cfg, target, value, profiles } of profileEntries) {
      if (!profiles.some((p) => p.apiKey && clearIds.has(p.id))) continue;
      // 只移除已迁移的字段，保留同一数组中冲突项的原始内容和额外字段。
      const raw = typeof value === 'string' ? JSON.parse(value) : value;
      let index = 0;
      const sanitized = raw.map((item: unknown) => {
        if (!item || typeof item !== 'object') return item;
        const profile = profiles[index++];
        if (!profile.apiKey || !clearIds.has(profile.id)) return item;
        const copy = { ...item } as { apiKey?: string };
        delete copy.apiKey;
        return copy;
      });
      await cfg.update('openai.profiles', sanitized, target);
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
      conflicts,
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
      migratedKeys,
      conflicts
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
      migratedKeys,
      conflicts
    )
  );

  return { migratedCount: migratedKeys.length, migratedKeys, conflicts };
}
