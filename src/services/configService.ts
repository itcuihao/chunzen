import { DEFAULT_CLOUD_BASE_URL } from './cloudService';
import * as vscode from 'vscode';
import type { AcademicDataConfig, GeneralSettings, JournalSourceType, LayoutConfig, MineruConfig, UiLanguage, ResolvedUiLanguage } from '../types/config';
import { normalizeUiLanguage, resolveUiLanguage } from './uiLanguage';
import { getDisabledEngineSet, getEngineNames, getEngines, getTranslationPriority } from './engines/registry';
import { normalizeDisabledEngines, normalizePriority } from './enginePriority';
import { parseOpenAiProfiles, resolveOpenAiProfiles } from './engines/openaiProfiles';
import {
  SECRET_KEYS,
  clearPlaintextSetting,
  openAiProfileSecretKey,
  parseSecretHeaders,
  secretStore,
  stripOpenAiProfileSecrets
} from './secretStore';
import { normalizeTargetLanguage, resolveTargetLanguageFromLocale, type TargetLanguage } from './engines/targetLanguages';
import { CACHE_MAX_SIZE, DEFAULT_LAYOUT_ENDPOINT, LAYOUT_TIMEOUT_MS, OPENAI_TIMEOUT_MS, THEMES, clampNumber, oneOf } from './settingsNormalize';

const HOVER_STYLES = ['overlay', 'bar'] as const;
const RENDER_SCALES = ['auto', 'balanced', 'high'] as const;

export class ConfigService {
  cloudEnabled(): boolean {
    return vscode.workspace.getConfiguration('chunzen.cloud').get('enabled') === true;
  }

  setCloudEnabled(enabled: boolean) {
    return vscode.workspace.getConfiguration('chunzen.cloud').update('enabled', enabled, vscode.ConfigurationTarget.Global);
  }

  getCloudBaseUrl(): string {
    return vscode.workspace.getConfiguration('chunzen.cloud').get<string>('baseUrl', '').trim() || DEFAULT_CLOUD_BASE_URL;
  }

  setCloudBaseUrl(url: string) {
    return vscode.workspace.getConfiguration('chunzen.cloud').update('baseUrl', url.trim(), vscode.ConfigurationTarget.Global);
  }

  hasCloudKey(): boolean {
    return Boolean(secretStore.getCached(SECRET_KEYS.CLOUD_KEY));
  }

  telemetryEnabled(): boolean {
    return vscode.workspace.getConfiguration('chunzen').get('telemetry.enabled') === true;
  }

  /**
   * 解析生效的目标语言：
   * - 用户在全局/工作区/文件夹任一作用域显式配置过（含显式选择 zh-CN）：严格尊重用户配置
   * - 均未显式配置（首次安装/新机器）：跟随 VS Code 界面语言 vscode.env.language
   */
  private resolveEffectiveTargetLanguage(cfg: vscode.WorkspaceConfiguration): TargetLanguage {
    const inspected = typeof cfg.inspect === 'function' ? cfg.inspect<string>('targetLanguage') : undefined;
    if (inspected && typeof inspected === 'object') {
      const explicitCandidates = [
        inspected.workspaceFolderLanguageValue,
        inspected.workspaceFolderValue,
        inspected.workspaceLanguageValue,
        inspected.workspaceValue,
        inspected.globalLanguageValue,
        inspected.globalValue
      ];
      const explicit = explicitCandidates.find((v) => v !== undefined && v !== null);
      if (explicit !== undefined) return normalizeTargetLanguage(explicit);
      return resolveTargetLanguageFromLocale(vscode.env?.language);
    }
    const raw = cfg.get('targetLanguage');
    if (raw === undefined || raw === null) {
      return resolveTargetLanguageFromLocale(vscode.env?.language);
    }
    return normalizeTargetLanguage(raw);
  }

  getTranslationConfig() {
    const cfg = vscode.workspace.getConfiguration('chunzen.translation');
    const baiduSecretKey = secretStore.getCached(SECRET_KEYS.BAIDU_SECRET_KEY) || cfg.get<string>('baidu.secretKey', '').trim();
    const deeplApiKey = secretStore.getCached(SECRET_KEYS.DEEPL_API_KEY) || cfg.get<string>('deepl.apiKey', '').trim();
    const secretHeadersRaw = secretStore.getCached(SECRET_KEYS.CUSTOM_HEADERS);
    const customHeaders = secretHeadersRaw
      ? parseSecretHeaders(secretHeadersRaw)
      : cfg.get<Record<string, string>>('custom.headers', {});

    return {
      priority: getTranslationPriority(),
      targetLanguage: this.resolveEffectiveTargetLanguage(cfg),
      baidu: {
        appId: cfg.get<string>('baidu.appId', '').trim(),
        secretKey: baiduSecretKey
      },
      deepl: {
        apiKey: deeplApiKey,
        freeApi: cfg.get<boolean>('deepl.freeApi', true)
      },
      openai: (() => {
        const apiKey = secretStore.getCached(SECRET_KEYS.OPENAI_LEGACY_API_KEY) || cfg.get<string>('openai.apiKey', '').trim();
        const baseUrl = cfg.get<string>('openai.baseUrl', '').trim();
        const model = cfg.get<string>('openai.model', '').trim();
        const systemPrompt = cfg.get<string>('openai.systemPrompt', '').trim();
        const timeoutMs = clampNumber(cfg.get<number>('openai.timeoutMs'), OPENAI_TIMEOUT_MS);
        const resolvedProfiles = resolveOpenAiProfiles(cfg.get('openai.profiles'), {
          apiKey,
          baseUrl,
          model,
          systemPrompt,
          timeoutMs
        });
        const profiles = resolvedProfiles.map((p) => ({
          ...p,
          apiKey: secretStore.getCached(openAiProfileSecretKey(p.id)) || p.apiKey
        }));
        const explainProfileId = cfg.get<string>('openai.explainProfileId', '').trim();
        return { apiKey, baseUrl, model, systemPrompt, timeoutMs, profiles, explainProfileId };
      })(),
      custom: {
        url: cfg.get<string>('custom.url', '').trim(),
        headers: customHeaders,
        bodyTemplate: cfg.get<string>('custom.bodyTemplate', '{"text": "{{text}}", "target_lang": "{{target_lang}}"}'),
        responsePath: cfg.get<string>('custom.responsePath', 'result').trim()
      }
    };
  }

  getJournalConfig() {
    const cfg = vscode.workspace.getConfiguration('chunzen.journal');
    return {
      enabled: cfg.get<boolean>('enabled', true),
      source: cfg.get<JournalSourceType>('source', 'ablesci')
    };
  }

  getSidePanelConfig() {
    const cfg = vscode.workspace.getConfiguration('chunzen.sidePanel');
    const defaultTab = cfg.get<string>('defaultTab', 'journal') === 'translation' ? 'translation' as const : 'journal' as const;
    return {
      autoOpen: cfg.get<boolean>('autoOpen', true),
      defaultTab
    };
  }

  /** 学术数据源（BYOK）：API Key 加密保存在 VS Code SecretStorage，不落盘 settings.json */
  getAcademicDataConfig(): AcademicDataConfig {
    const cfg = vscode.workspace.getConfiguration('chunzen.academicData');
    return {
      openalexApiKey: secretStore.getCached(SECRET_KEYS.OPENALEX_API_KEY) || cfg.get<string>('openalex.apiKey', '').trim(),
      semanticScholarApiKey: secretStore.getCached(SECRET_KEYS.SEMANTIC_SCHOLAR_API_KEY) || cfg.get<string>('semanticScholar.apiKey', '').trim()
    };
  }

  async saveAcademicDataConfig(config: Partial<AcademicDataConfig>): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('chunzen.academicData');
    if (typeof config.openalexApiKey === 'string') {
      const val = config.openalexApiKey.trim();
      if (secretStore.isInitialized()) {
        await secretStore.set(SECRET_KEYS.OPENALEX_API_KEY, val);
        await clearPlaintextSetting(cfg, 'openalex.apiKey');
      } else {
        await cfg.update('openalex.apiKey', val, vscode.ConfigurationTarget.Global);
      }
    }
    if (typeof config.semanticScholarApiKey === 'string') {
      const val = config.semanticScholarApiKey.trim();
      if (secretStore.isInitialized()) {
        await secretStore.set(SECRET_KEYS.SEMANTIC_SCHOLAR_API_KEY, val);
        await clearPlaintextSetting(cfg, 'semanticScholar.apiKey');
      } else {
        await cfg.update('semanticScholar.apiKey', val, vscode.ConfigurationTarget.Global);
      }
    }
  }

  getCacheConfig() {
    const cfg = vscode.workspace.getConfiguration('chunzen.cache');
    return { maxSize: clampNumber(cfg.get<number>('maxSize'), CACHE_MAX_SIZE) };
  }

  getLayoutConfig(): LayoutConfig {
    const cfg = vscode.workspace.getConfiguration('chunzen.layout');
    return {
      useModel: cfg.get<boolean>('useModel', false),
      modelEndpoint: cfg.get<string>('modelEndpoint', '').trim(),
      timeoutMs: clampNumber(cfg.get<number>('timeoutMs'), LAYOUT_TIMEOUT_MS),
      hoverHighlightStyle: oneOf(cfg.get<string>('hoverHighlightStyle'), HOVER_STYLES, 'overlay'),
      theme: oneOf(cfg.get<string>('theme'), THEMES, 'auto'),
      renderScale: oneOf(cfg.get<string>('renderScale'), RENDER_SCALES, 'auto'),
      experimentalOverlay: cfg.get<boolean>('experimentalOverlay', false)
    };
  }

  getMineruConfig(): MineruConfig {
    // MinerU 当前整体停用（入口已从 UI 移除），不再暴露用户配置项
    return { enable: false, apiType: 'agent', token: '' };
  }

  /** 界面语言配置值（auto | zh-CN | en），与翻译目标语言完全独立 */
  getUiLanguage(): UiLanguage {
    const cfg = vscode.workspace.getConfiguration('chunzen.ui');
    return normalizeUiLanguage(cfg.get('language'));
  }

  /** 根据配置值与 vscode.env.language 解析出的实际生效界面语言 */
  getResolvedUiLanguage(): ResolvedUiLanguage {
    return resolveUiLanguage(this.getUiLanguage(), vscode.env?.language);
  }

  /**
   * 保存界面语言到全局设置，并重新读取实际生效值返回。
   * 不触碰任何翻译目标语言、缓存、会话或语言 epoch。
   */
  async saveUiLanguage(value: unknown): Promise<{ uiLanguage: UiLanguage; resolvedUiLanguage: ResolvedUiLanguage }> {
    const normalized = normalizeUiLanguage(value);
    await vscode.workspace
      .getConfiguration('chunzen.ui')
      .update('language', normalized, vscode.ConfigurationTarget.Global);
    return {
      uiLanguage: this.getUiLanguage(),
      resolvedUiLanguage: this.getResolvedUiLanguage()
    };
  }

  /**
   * Get all engine configs as a flat record for sending to webview
   */
  getEngineConfigs(): Record<string, Record<string, string>> {
    const tc = this.getTranslationConfig();
    return {
      baidu: { appId: tc.baidu.appId, secretKey: tc.baidu.secretKey },
      deepl: { apiKey: tc.deepl.apiKey, freeApi: String(tc.deepl.freeApi) },
      openai: {
        apiKey: tc.openai.apiKey,
        baseUrl: tc.openai.baseUrl,
        model: tc.openai.model,
        systemPrompt: tc.openai.systemPrompt,
        timeoutMs: String(tc.openai.timeoutMs),
        profiles: JSON.stringify(tc.openai.profiles),
        explainProfileId: tc.openai.explainProfileId
      },
      custom: { url: tc.custom.url, headers: JSON.stringify(tc.custom.headers), bodyTemplate: tc.custom.bodyTemplate, responsePath: tc.custom.responsePath }
    };
  }

  getEngineStatuses(): Array<{ name: string; displayName: string; configured: boolean; enabled: boolean }> {
    const disabled = getDisabledEngineSet();
    // 状态直接取自引擎注册表，新增引擎无需在此处登记
    return getEngines().map(e => ({
      name: e.name,
      displayName: e.displayName,
      configured: e.isConfigured(),
      enabled: !disabled.has(e.name)
    }));
  }

  async saveEngineEnabled(engineName: string, enabled: boolean): Promise<void> {
    const known = getEngineNames();
    if (!known.includes(engineName)) return;
    const cfg = vscode.workspace.getConfiguration('chunzen.translation');
    const current = normalizeDisabledEngines(cfg.get('disabledEngines'), known);
    const next = enabled
      ? current.filter((n) => n !== engineName)
      : current.includes(engineName)
        ? current
        : [...current, engineName];
    await cfg.update('disabledEngines', next, vscode.ConfigurationTarget.Global);
  }

  /** 保存用户拖拽后的引擎优先级（规范化后写入全局设置） */
  async saveEnginePriority(priority: string[]): Promise<void> {
    const normalized = normalizePriority(priority, getEngineNames());
    await vscode.workspace
      .getConfiguration('chunzen.translation')
      .update('priority', normalized, vscode.ConfigurationTarget.Global);
  }

  /**
   * 保存目标语言（校验后写入全局设置），并重新读取实际生效值返回，
   * 防止工作区/语言级别配置覆盖后前端显示与真实行为不一致。
   */
  async saveTargetLanguage(value: unknown): Promise<TargetLanguage> {
    const normalized = normalizeTargetLanguage(value);
    await vscode.workspace
      .getConfiguration('chunzen.translation')
      .update('targetLanguage', normalized, vscode.ConfigurationTarget.Global);
    return this.getTranslationConfig().targetLanguage;
  }

  /**
   * Save engine config.
   * Sensitive credentials (API keys, secret keys, custom headers) are persisted
   * in VS Code SecretStorage when initialized; settings.json only keeps non-sensitive fields.
   */
  async saveEngineConfig(engineName: string, config: Record<string, string>): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('chunzen.translation');
    const useSecrets = secretStore.isInitialized();

    for (const [key, value] of Object.entries(config)) {
      const fullKey = `${engineName}.${key}`;
      const trimmedValue = typeof value === 'string' ? value.trim() : value;

      if (key === 'freeApi') {
        await cfg.update(fullKey, trimmedValue === 'true', vscode.ConfigurationTarget.Global);
      } else if (engineName === 'baidu' && key === 'secretKey' && useSecrets) {
        await secretStore.set(SECRET_KEYS.BAIDU_SECRET_KEY, String(trimmedValue));
        await clearPlaintextSetting(cfg, fullKey);
      } else if (engineName === 'deepl' && key === 'apiKey' && useSecrets) {
        await secretStore.set(SECRET_KEYS.DEEPL_API_KEY, String(trimmedValue));
        await clearPlaintextSetting(cfg, fullKey);
      } else if (engineName === 'openai' && key === 'apiKey' && useSecrets) {
        await secretStore.set(SECRET_KEYS.OPENAI_LEGACY_API_KEY, String(trimmedValue));
        await clearPlaintextSetting(cfg, fullKey);
      } else if (key === 'profiles' && engineName === 'openai') {
        const prevProfiles = parseOpenAiProfiles(cfg.get('openai.profiles'));
        const profiles = parseOpenAiProfiles(trimmedValue);

        if (useSecrets) {
          const nextIds = new Set(profiles.map((p) => p.id));
          for (const prev of prevProfiles) {
            if (!nextIds.has(prev.id)) {
              await secretStore.delete(openAiProfileSecretKey(prev.id));
            }
          }
          for (const profile of profiles) {
            await secretStore.set(openAiProfileSecretKey(profile.id), profile.apiKey);
          }
          await cfg.update('openai.profiles', stripOpenAiProfileSecrets(profiles), vscode.ConfigurationTarget.Global);
        } else {
          await cfg.update('openai.profiles', profiles, vscode.ConfigurationTarget.Global);
        }

        const primary = profiles.find((p) => p.enabled && p.apiKey && p.baseUrl && p.model)
          ?? profiles.find((p) => p.enabled)
          ?? profiles[0];
        if (useSecrets) {
          await secretStore.set(SECRET_KEYS.OPENAI_LEGACY_API_KEY, primary?.apiKey ?? '');
          await clearPlaintextSetting(cfg, 'openai.apiKey');
        } else {
          await cfg.update('openai.apiKey', primary?.apiKey ?? '', vscode.ConfigurationTarget.Global);
        }
        await cfg.update('openai.baseUrl', primary?.baseUrl ?? '', vscode.ConfigurationTarget.Global);
        await cfg.update('openai.model', primary?.model ?? '', vscode.ConfigurationTarget.Global);
        if (primary?.systemPrompt !== undefined) {
          await cfg.update('openai.systemPrompt', primary.systemPrompt, vscode.ConfigurationTarget.Global);
        }
        if (primary?.timeoutMs !== undefined) {
          await cfg.update('openai.timeoutMs', clampNumber(primary.timeoutMs, OPENAI_TIMEOUT_MS), vscode.ConfigurationTarget.Global);
        }
      } else if (key === 'timeoutMs') {
        // 数值型设置必须写成 number，否则 package.json 的类型校验会报错
        const parsed = typeof trimmedValue === 'number' ? trimmedValue : Number(trimmedValue);
        await cfg.update(fullKey, clampNumber(parsed, OPENAI_TIMEOUT_MS), vscode.ConfigurationTarget.Global);
      } else if (key === 'headers') {
        if (useSecrets) {
          const rawStr = String(trimmedValue ?? '').trim();
          if (!rawStr) {
            await secretStore.set(SECRET_KEYS.CUSTOM_HEADERS, '');
            await clearPlaintextSetting(cfg, fullKey);
          } else {
            let parsedObj: unknown;
            try {
              parsedObj = JSON.parse(rawStr);
            } catch {
              throw new Error('自定义请求头（headers）必须是合法的 JSON 对象，未覆盖已有配置');
            }
            if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
              throw new Error('自定义请求头（headers）必须是 JSON 对象（键值对），未覆盖已有配置');
            }
            const parsedHeaders = parseSecretHeaders(rawStr);
            const serialized = Object.keys(parsedHeaders).length > 0 ? JSON.stringify(parsedHeaders) : '';
            await secretStore.set(SECRET_KEYS.CUSTOM_HEADERS, serialized);
            await clearPlaintextSetting(cfg, fullKey);
          }
        } else {
          try {
            const parsed = JSON.parse(trimmedValue);
            await cfg.update(fullKey, parsed, vscode.ConfigurationTarget.Global);
          } catch {
            // If invalid JSON, store as-is
            await cfg.update(fullKey, trimmedValue, vscode.ConfigurationTarget.Global);
          }
        }
      } else {
        await cfg.update(fullKey, trimmedValue, vscode.ConfigurationTarget.Global);
      }
    }
  }

  async saveGeneralSettings(settings: GeneralSettings): Promise<void> {
    const cacheCfg = vscode.workspace.getConfiguration('chunzen.cache');
    const journalCfg = vscode.workspace.getConfiguration('chunzen.journal');
    const sidePanelCfg = vscode.workspace.getConfiguration('chunzen.sidePanel');
    const layoutCfg = vscode.workspace.getConfiguration('chunzen.layout');

    if (typeof settings.cacheMaxSize === 'number') {
      await cacheCfg.update('maxSize', clampNumber(settings.cacheMaxSize, CACHE_MAX_SIZE), vscode.ConfigurationTarget.Global);
    }

    if (typeof settings.journalEnabled === 'boolean') {
      await journalCfg.update('enabled', settings.journalEnabled, vscode.ConfigurationTarget.Global);
    }

    if (settings.journalSource) {
      await journalCfg.update('source', settings.journalSource.type, vscode.ConfigurationTarget.Global);
    }

    if (typeof settings.sidePanelAutoOpen === 'boolean') {
      await sidePanelCfg.update('autoOpen', settings.sidePanelAutoOpen, vscode.ConfigurationTarget.Global);
    }

    if (settings.sidePanelDefaultTab === 'journal' || settings.sidePanelDefaultTab === 'translation') {
      await sidePanelCfg.update('defaultTab', settings.sidePanelDefaultTab, vscode.ConfigurationTarget.Global);
    }

    if (settings.targetLanguage !== undefined) {
      const normalized = normalizeTargetLanguage(settings.targetLanguage);
      await vscode.workspace
        .getConfiguration('chunzen.translation')
        .update('targetLanguage', normalized, vscode.ConfigurationTarget.Global);
    }

    if (settings.layout) {
      const currentLayout = this.getLayoutConfig();
      const useModelEnabled = typeof settings.layout.useModel === 'boolean'
        ? settings.layout.useModel
        : currentLayout.useModel;

      if (typeof settings.layout.useModel === 'boolean') {
        await layoutCfg.update('useModel', settings.layout.useModel, vscode.ConfigurationTarget.Global);
      }

      if (typeof settings.layout.modelEndpoint === 'string') {
        const trimmed = settings.layout.modelEndpoint.trim();
        const normalizedEndpoint = useModelEnabled ? (trimmed || DEFAULT_LAYOUT_ENDPOINT) : trimmed;
        await layoutCfg.update('modelEndpoint', normalizedEndpoint, vscode.ConfigurationTarget.Global);
      } else if (settings.layout.useModel === true && !currentLayout.modelEndpoint) {
        await layoutCfg.update('modelEndpoint', DEFAULT_LAYOUT_ENDPOINT, vscode.ConfigurationTarget.Global);
      }

      if (typeof settings.layout.timeoutMs === 'number') {
        await layoutCfg.update('timeoutMs', clampNumber(settings.layout.timeoutMs, LAYOUT_TIMEOUT_MS), vscode.ConfigurationTarget.Global);
      }
      if (settings.layout.hoverHighlightStyle && HOVER_STYLES.includes(settings.layout.hoverHighlightStyle)) {
        await layoutCfg.update('hoverHighlightStyle', settings.layout.hoverHighlightStyle, vscode.ConfigurationTarget.Global);
      }
      if (settings.layout.theme && THEMES.includes(settings.layout.theme)) {
        await layoutCfg.update('theme', settings.layout.theme, vscode.ConfigurationTarget.Global);
      }
      if (settings.layout.renderScale && RENDER_SCALES.includes(settings.layout.renderScale)) {
        await layoutCfg.update('renderScale', settings.layout.renderScale, vscode.ConfigurationTarget.Global);
      }
      if (typeof settings.layout.experimentalOverlay === 'boolean') {
        await layoutCfg.update('experimentalOverlay', settings.layout.experimentalOverlay, vscode.ConfigurationTarget.Global);
      }
    }
  }
}
