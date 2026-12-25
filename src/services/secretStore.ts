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

  async init(storage: vscode.SecretStorage, profileIds: string[] = []): Promise<vscode.Disposable> {
    this.storage = storage;
    this.cache.clear();
    this.watchedKeys.clear();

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
        try {
          const val = await this.storage.get(e.key);
          if (typeof val === 'string' && val.trim()) {
            this.cache.set(e.key, val.trim());
          } else {
            this.cache.delete(e.key);
          }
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
  }
}

export const secretStore = new SecretStore();

export async function clearPlaintextSetting(
  cfg: vscode.WorkspaceConfiguration,
  key: string,
  emptyValue: unknown = undefined
): Promise<void> {
  const inspected = typeof cfg.inspect === 'function' ? cfg.inspect(key) : undefined;
  if (inspected && typeof inspected === 'object') {
    if (inspected.globalValue !== undefined) {
      await cfg.update(key, emptyValue, vscode.ConfigurationTarget.Global);
    }
    if (inspected.workspaceValue !== undefined) {
      await cfg.update(key, emptyValue, vscode.ConfigurationTarget.Workspace);
    }
    if (inspected.workspaceFolderValue !== undefined) {
      await cfg.update(key, emptyValue, vscode.ConfigurationTarget.WorkspaceFolder);
    }
    return;
  }
  await cfg.update(key, emptyValue, vscode.ConfigurationTarget.Global);
}

/**
 * 幂等迁移老版本 settings.json 中的 7 处明文密钥至 SecretStorage，并清理明文。
 * - 若 SecretStorage 中已有值，不会覆盖新值，但仍会清理残留明文。
 */
export async function migrateLegacyPlaintextSecrets(store: SecretStore = secretStore): Promise<{
  migratedCount: number;
  migratedKeys: string[];
}> {
  if (!store.isInitialized()) {
    return { migratedCount: 0, migratedKeys: [] };
  }

  const migratedKeys: string[] = [];
  const tCfg = vscode.workspace.getConfiguration('chunzen.translation');
  const aCfg = vscode.workspace.getConfiguration('chunzen.academicData');

  // 1. 百度 secretKey
  const baiduSecret = (tCfg.get<string>('baidu.secretKey', '') || '').trim();
  if (baiduSecret) {
    if (!store.getCached(SECRET_KEYS.BAIDU_SECRET_KEY)) {
      await store.set(SECRET_KEYS.BAIDU_SECRET_KEY, baiduSecret);
      migratedKeys.push('baidu.secretKey');
    }
    await clearPlaintextSetting(tCfg, 'baidu.secretKey');
  }

  // 2. DeepL apiKey
  const deeplKey = (tCfg.get<string>('deepl.apiKey', '') || '').trim();
  if (deeplKey) {
    if (!store.getCached(SECRET_KEYS.DEEPL_API_KEY)) {
      await store.set(SECRET_KEYS.DEEPL_API_KEY, deeplKey);
      migratedKeys.push('deepl.apiKey');
    }
    await clearPlaintextSetting(tCfg, 'deepl.apiKey');
  }

  // 3. OpenAI profiles[] 中的 apiKey
  const rawProfiles = tCfg.get('openai.profiles');
  const parsedProfiles = parseOpenAiProfiles(rawProfiles);
  let profilesHadPlaintext = false;
  for (const profile of parsedProfiles) {
    const key = profile.apiKey.trim();
    if (!key) continue;
    profilesHadPlaintext = true;
    const secretKey = openAiProfileSecretKey(profile.id);
    if (!store.getCached(secretKey)) {
      await store.set(secretKey, key);
      migratedKeys.push(`openai.profiles.${profile.id}`);
    }
  }
  if (profilesHadPlaintext) {
    const sanitized = stripOpenAiProfileSecrets(parsedProfiles);
    await clearPlaintextSetting(tCfg, 'openai.profiles', sanitized);
  }

  // 4. OpenAI 旧单组 apiKey
  const openaiLegacyKey = (tCfg.get<string>('openai.apiKey', '') || '').trim();
  if (openaiLegacyKey) {
    if (!store.getCached(SECRET_KEYS.OPENAI_LEGACY_API_KEY)) {
      await store.set(SECRET_KEYS.OPENAI_LEGACY_API_KEY, openaiLegacyKey);
      migratedKeys.push('openai.apiKey');
    }
    // 若用户从未建立 profiles，同时写入 default profile 槽位确保无缝衔接
    if (parsedProfiles.length === 0 && !store.getCached(openAiProfileSecretKey('default'))) {
      await store.set(openAiProfileSecretKey('default'), openaiLegacyKey);
    }
    await clearPlaintextSetting(tCfg, 'openai.apiKey');
  }

  // 5. 自定义引擎 headers
  const rawHeaders = tCfg.get<unknown>('custom.headers');
  let serializedHeaders = '';
  if (typeof rawHeaders === 'string' && rawHeaders.trim()) {
    const parsed = parseSecretHeaders(rawHeaders);
    if (Object.keys(parsed).length > 0) serializedHeaders = JSON.stringify(parsed);
  } else if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
    const entries = Object.entries(rawHeaders as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== '');
    if (entries.length > 0) {
      serializedHeaders = JSON.stringify(Object.fromEntries(entries));
    }
  }
  if (serializedHeaders) {
    if (!store.getCached(SECRET_KEYS.CUSTOM_HEADERS)) {
      await store.set(SECRET_KEYS.CUSTOM_HEADERS, serializedHeaders);
      migratedKeys.push('custom.headers');
    }
    await clearPlaintextSetting(tCfg, 'custom.headers');
  }

  // 6. OpenAlex BYOK apiKey
  const openalexKey = (aCfg.get<string>('openalex.apiKey', '') || '').trim();
  if (openalexKey) {
    if (!store.getCached(SECRET_KEYS.OPENALEX_API_KEY)) {
      await store.set(SECRET_KEYS.OPENALEX_API_KEY, openalexKey);
      migratedKeys.push('academicData.openalex.apiKey');
    }
    await clearPlaintextSetting(aCfg, 'openalex.apiKey');
  }

  // 7. Semantic Scholar BYOK apiKey
  const s2Key = (aCfg.get<string>('semanticScholar.apiKey', '') || '').trim();
  if (s2Key) {
    if (!store.getCached(SECRET_KEYS.SEMANTIC_SCHOLAR_API_KEY)) {
      await store.set(SECRET_KEYS.SEMANTIC_SCHOLAR_API_KEY, s2Key);
      migratedKeys.push('academicData.semanticScholar.apiKey');
    }
    await clearPlaintextSetting(aCfg, 'semanticScholar.apiKey');
  }

  return { migratedCount: migratedKeys.length, migratedKeys };
}
