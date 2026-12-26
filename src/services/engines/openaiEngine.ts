import * as vscode from 'vscode';
import type { TranslationEngine, GlossaryEntry } from '../../types';
import { customFetch } from '../../utils/fetch';
import { getByPath, renderBodyTemplate } from '../../utils/engineHelpers';
import { resolveOpenAiBaseUrl, resolveOpenAiModel, resolveOpenAiTimeout } from './defaults';
import { buildGlossaryPrompt, resolveTranslationSystemPrompt } from './llmPrompt';
import { getOrderedConfiguredProfiles, parseOpenAiProfiles, resolveOpenAiProfiles } from './openaiProfiles';
import { SECRET_KEYS, openAiProfileSecretKey, parseSecretHeaders, secretStore } from '../secretStore';
import { getTargetLanguageDefinition, glossaryMatchesTargetLanguage, normalizeTargetLanguage, type TargetLanguage } from './targetLanguages';
import {
  OpenAiRequestError,
  chatCompletionsCandidates,
  extractApiError,
  extractAssistantContent,
  extractModelIds,
  httpFailureHint,
  isUnsupportedThinkingError,
  looksLikeModelError,
  modelListCandidates,
  parseJson,
  previewText,
  shouldDisableDeepSeekThinking
} from './openaiCompat';

const SCOPE = 'chunzen.translation.openai';
const GENERIC_THINKING_CACHE_TTL_MS = 45 * 60 * 1000;
const MAX_THINKING_CACHE_ENTRIES = 256;
/** key -> 过期时间戳（Infinity 表示网关显式报错不支持 thinking，否则为通用 400 降级的 TTL 过期时间） */
const unsupportedThinkingTargets = new Map<string, number>();

function isThinkingUnsupportedCached(key: string): boolean {
  const expiresAt = unsupportedThinkingTargets.get(key);
  if (expiresAt === undefined) return false;
  if (Date.now() > expiresAt) {
    unsupportedThinkingTargets.delete(key);
    return false;
  }
  return true;
}

function markThinkingUnsupported(key: string, explicitError: boolean): void {
  if (unsupportedThinkingTargets.size >= MAX_THINKING_CACHE_ENTRIES && !unsupportedThinkingTargets.has(key)) {
    const oldest = unsupportedThinkingTargets.keys().next().value;
    if (oldest !== undefined) unsupportedThinkingTargets.delete(oldest);
  }
  const expiresAt = explicitError ? Number.POSITIVE_INFINITY : Date.now() + GENERIC_THINKING_CACHE_TTL_MS;
  const existing = unsupportedThinkingTargets.get(key);
  if (existing === Number.POSITIVE_INFINITY) return;
  unsupportedThinkingTargets.set(key, expiresAt);
}

/** 401/403/404/400 等确定性错误不重试；只有网络抖动和 429/5xx 才值得重试 */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}

type OpenAiSettings = {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs: number;
};

/**
 * OpenAI 兼容接口翻译引擎（DeepSeek / 智谱 / 硅基流动 / Ollama 以及各类
 * 中转站等遵循 chat/completions 格式的服务均可）
 *
 * 请求链路要点：
 * - Base URL 三种填法（根地址 / 带 /v1 / 完整 endpoint）都自动尝试，避免用户猜路径
 * - 错误信息带上实际请求地址 + 状态码 + 处置建议，测试连接能直接定位问题
 * - 非 JSON 响应（网关 HTML、代理错误页）单独报错，不再抛 `Unexpected token '<'`
 */
export class OpenAIEngine implements TranslationEngine {
  name = 'openai';
  displayName = 'OpenAI 兼容接口';
  usesGlossaryPrompt = true;

  isConfigured(): boolean {
    return this.readConfiguredProfiles({}).length > 0;
  }

  async translate(
    text: string,
    _sourceLang?: string,
    targetLang?: string,
    glossary?: GlossaryEntry[],
    configOverride?: Record<string, any>
  ): Promise<string> {
    const override = configOverride ?? {};
    const targetLanguage = normalizeTargetLanguage(targetLang);
    // 术语表按目标语言过滤（未带 targetLang 的历史条目视为 zh-CN）
    const effectiveGlossary = (glossary ?? []).filter((entry) =>
      glossaryMatchesTargetLanguage(entry.targetLang, targetLanguage)
    );
    const glossarySuffix = buildGlossaryPrompt(effectiveGlossary);
    if (this.hasExplicitConnectionOverride(override)) {
      const settings = this.readSettings(override);
      const systemPrompt = this.resolveSystemPrompt(override, targetLanguage);
      return this.chat(settings, systemPrompt + glossarySuffix, text);
    }

    const profiles = this.readConfiguredProfiles(override, targetLanguage);
    if (profiles.length === 0) {
      return this.chat(
        this.readSettings(override),
        this.resolveSystemPrompt(override, targetLanguage) + glossarySuffix,
        text
      );
    }

    return this.runAcrossProfiles(profiles, (p) => p.systemPrompt + glossarySuffix, text);
  }

  async complete(systemPrompt: string, userText: string, configOverride?: Record<string, any>): Promise<string> {
    const override = configOverride ?? {};
    if (this.hasExplicitConnectionOverride(override)) {
      return this.chat(this.readSettings(override), systemPrompt, userText);
    }

    const profiles = this.readConfiguredProfiles(override);
    if (profiles.length === 0) {
      return this.chat(this.readSettings(override), systemPrompt, userText);
    }

    return this.runAcrossProfiles(profiles, () => systemPrompt, userText);
  }

  isModelNameError(status: number | undefined, detail: string | undefined): boolean {
    return looksLikeModelError(status, detail);
  }

  /** 设置页“测试连接 / 拉取模型列表”使用：返回结构化结果，而不是抛异常 */
  async diagnose(baseUrl?: string, apiKey?: string, timeoutMs?: number): Promise<{
    ok: boolean;
    message: string;
    hint?: string;
    requestUrl?: string;
    modelCount?: number;
    models?: string[];
  }> {
    const candidates = modelListCandidates(baseUrl);
    if (candidates.length === 0) {
      return { ok: false, message: 'Base URL 不可用：需填写 http(s) 开头的完整地址' };
    }
    if (!apiKey || !apiKey.trim()) {
      return { ok: false, message: '未填写 API Key，无法验证认证与模型列表' };
    }

    const timeout = resolveOpenAiTimeout(timeoutMs);
    const failures: string[] = [];

    for (const url of candidates) {
      try {
        const resp = await customFetch(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey.trim()}` },
          signal: AbortSignal.timeout(Math.min(timeout, 20000))
        });
        const bodyText = await resp.text().catch(() => '');
        const payload = parseJson(bodyText);

        if (!resp.ok) {
          const detail = extractApiError(payload) || previewText(bodyText, 160);
          failures.push(`${resp.status} ${url}${detail ? ` — ${detail}` : ''}`);
          // 401/403 说明地址是对的，只是 Key 有问题：直接返回，不再试别的路径
          if (resp.status === 401 || resp.status === 403) {
            return {
              ok: false,
              message: `认证失败 ${resp.status}`,
              hint: httpFailureHint(resp.status),
              requestUrl: url
            };
          }
          continue;
        }

        const models = extractModelIds(payload);
        return {
          ok: true,
          message: models.length > 0
            ? `连接正常，接口返回 ${models.length} 个模型`
            : '连接正常（该服务未提供模型列表，可直接用下方“测试翻译”验证）',
          requestUrl: url,
          modelCount: models.length,
          models
        };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        failures.push(`${url} — ${reason}`);
      }
    }

    const lastStatus = /^(\d{3}) /.exec(failures[0] ?? '')?.[1];
    return {
      ok: false,
      message: failures[0] || '连接失败',
      hint: lastStatus ? httpFailureHint(Number(lastStatus)) : '请检查网络、代理设置与 Base URL 是否可访问',
      requestUrl: candidates[0]
    };
  }

  private hasExplicitConnectionOverride(override: Record<string, any>): boolean {
    return ['apiKey', 'baseUrl', 'model'].some((k) => {
      const v = override[k];
      return typeof v === 'string' && v.trim().length > 0;
    });
  }

  private readConfiguredProfiles(
    override: Record<string, any>,
    targetLanguage: TargetLanguage = 'zh-CN'
  ): Array<OpenAiSettings & { configured: boolean; systemPrompt: string }> {
    const cfg = vscode.workspace.getConfiguration(SCOPE);
    const legacyApiKey = secretStore.getCached(SECRET_KEYS.OPENAI_LEGACY_API_KEY) || cfg.get('apiKey');
    const resolved = resolveOpenAiProfiles(override.profiles ?? cfg.get('profiles'), {
      apiKey: legacyApiKey,
      baseUrl: cfg.get('baseUrl'),
      model: cfg.get('model'),
      systemPrompt: cfg.get('systemPrompt'),
      timeoutMs: cfg.get('timeoutMs')
    });
    const profiles = resolved.map((p) => ({
      ...p,
      apiKey: p.apiKey.trim() || secretStore.getCached(openAiProfileSecretKey(p.id))
    }));
    const preferredId = typeof override.profileId === 'string' && override.profileId.trim()
      ? override.profileId.trim()
      : undefined;
    const ordered = getOrderedConfiguredProfiles(profiles, preferredId);
    const fallbackPrompt = this.resolveSystemPrompt(override, targetLanguage);
    return ordered.map((p) => ({
      apiKey: p.apiKey.trim(),
      baseUrl: resolveOpenAiBaseUrl(p.baseUrl),
      model: resolveOpenAiModel(p.model),
      timeoutMs: resolveOpenAiTimeout(p.timeoutMs ?? cfg.get('timeoutMs')),
      configured: true,
      systemPrompt: p.systemPrompt?.trim()
        ? resolveTranslationSystemPrompt(p.systemPrompt, targetLanguage)
        : fallbackPrompt
    }));
  }

  private async runAcrossProfiles(
    profiles: Array<OpenAiSettings & { configured: boolean; systemPrompt: string }>,
    getPrompt: (profile: OpenAiSettings & { configured: boolean; systemPrompt: string }) => string,
    userText: string
  ): Promise<string> {
    let firstError: unknown;
    for (const profile of profiles) {
      try {
        return await this.chat(profile, getPrompt(profile), userText);
      } catch (err) {
        if (firstError === undefined) firstError = err;
      }
    }
    throw firstError;
  }

  private resolveSystemPrompt(override: Record<string, any>, targetLanguage: TargetLanguage = 'zh-CN'): string {
    const cfg = vscode.workspace.getConfiguration(SCOPE);
    const raw = override.systemPrompt ?? cfg.get<string>('systemPrompt', '');
    return resolveTranslationSystemPrompt(raw, targetLanguage);
  }

  /**
   * 读取设置。空字符串视为“未填写”，不会覆盖同配置槽位已保存的值；
   * 但严禁在测试不同 Profile 或不同 Base URL 时回退到主 Profile 的旧密钥，防止跨服务商凭据泄漏。
   */
  private readSettings(override: Record<string, any>): OpenAiSettings & { configured: boolean } {
    const cfg = vscode.workspace.getConfiguration(SCOPE);
    const pick = (key: string): unknown => {
      const fromOverride = override[key];
      if (typeof fromOverride === 'string' && fromOverride.trim()) return fromOverride;
      if (fromOverride !== undefined && typeof fromOverride !== 'string') return fromOverride;
      return cfg.get(key);
    };

    let baseUrl = resolveOpenAiBaseUrl(pick('baseUrl'));
    const model = resolveOpenAiModel(pick('model'));
    const timeoutMs = resolveOpenAiTimeout(pick('timeoutMs'));

    const explicitApiKey = typeof override.apiKey === 'string' ? override.apiKey.trim() : '';
    const profileId = typeof override.profileId === 'string' ? override.profileId.trim() : '';
    const savedBaseUrl = resolveOpenAiBaseUrl(cfg.get('baseUrl'));
    const overrideBaseUrl = typeof override.baseUrl === 'string' ? resolveOpenAiBaseUrl(override.baseUrl) : undefined;
    const isSameSavedEndpoint = !overrideBaseUrl || (savedBaseUrl !== undefined && overrideBaseUrl === savedBaseUrl);

    let apiKey = explicitApiKey;
    if (!apiKey) {
      if (profileId) {
        const savedProfile = parseOpenAiProfiles(cfg.get('profiles')).find((p) => p.id === profileId);
        const profileBaseUrl = resolveOpenAiBaseUrl(savedProfile?.baseUrl);
        if (profileBaseUrl && (override.baseUrl === undefined || overrideBaseUrl === profileBaseUrl)) {
          baseUrl = profileBaseUrl;
          apiKey = secretStore.getCached(openAiProfileSecretKey(profileId)).trim();
        }
      } else if (isSameSavedEndpoint) {
        apiKey = String(cfg.get('apiKey') || secretStore.getCached(SECRET_KEYS.OPENAI_LEGACY_API_KEY) || '').trim();
      }
    }

    return { apiKey, baseUrl, model, timeoutMs, configured: !!apiKey && !!baseUrl && !!model };
  }

  /** 单次对话请求：按候选地址依次尝试，只有网络抖动/429/5xx 才重试同一地址 */
  private async chat(settings: OpenAiSettings & { configured: boolean }, systemPrompt: string, userText: string): Promise<string> {
    const { apiKey, baseUrl, model, timeoutMs } = settings;

    if (!apiKey) {
      throw new OpenAiRequestError('未填写 API Key', undefined, undefined, '在设置 → 翻译引擎 → OpenAI 兼容接口 中填入 API Key');
    }
    // API Key 只发往用户亲手填写的地址；地址为空或非法时在发请求之前就失败
    if (!baseUrl) {
      throw new OpenAiRequestError(
        'Base URL 为空或不是 http(s) 地址，API Key 不会被发送',
        undefined,
        undefined,
        '填写服务商控制台给出的接口地址，通常以 /v1 结尾'
      );
    }
    if (!model) {
      throw new OpenAiRequestError(
        '模型名称为空，API Key 不会被发送',
        undefined,
        undefined,
        '填写服务商控制台里的模型 ID，例如 deepseek-flash；也可点“拉取模型列表”挑选'
      );
    }

    const candidates = chatCompletionsCandidates(baseUrl);
    const failures: string[] = [];
    let unauthorized: OpenAiRequestError | undefined;
    const wantDisableThinking = shouldDisableDeepSeekThinking(baseUrl, model);

    for (const url of candidates) {
      const thinkingTargetKey = `${url}::${model}`.toLowerCase();
      const disableThinking = wantDisableThinking && !isThinkingUnsupportedCached(thinkingTargetKey);
      const payloadLevels: Array<Record<string, unknown>> = disableThinking
        ? [
            { temperature: 0.3, max_tokens: 2048, stream: false, thinking: { type: 'disabled' } },
            { temperature: 0.3, max_tokens: 2048, stream: false },
            { max_tokens: 2048, stream: false },
            {}
          ]
        : [
            { temperature: 0.3, max_tokens: 2048, stream: false },
            { max_tokens: 2048, stream: false },
            {}
          ];

      let attempt = 0;
      let level = 0;
      // 仅当同一候选 URL 在 level=0（带 thinking）被拒、降级后成功时，才记为不支持 thinking
      let downgradedFromThinking = false;
      while (attempt <= 1) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 1200));

        try {
          const body = JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userText }
            ],
            ...payloadLevels[level]
          });

          const resp = await customFetch(url, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              Accept: 'application/json'
            },
            body,
            signal: AbortSignal.timeout(timeoutMs)
          });

          const rawText = await resp.text().catch(() => '');
          const payload = parseJson(rawText);

          if (!resp.ok) {
            const detail = extractApiError(payload) || previewText(rawText, 300);
            const err = new OpenAiRequestError(
              `HTTP ${resp.status}${detail ? `：${detail}` : ''}`,
              url,
              resp.status,
              httpFailureHint(resp.status)
            );
            if (resp.status === 401 || resp.status === 403) {
              // 地址可达但认证失败，换路径没有意义
              unauthorized = err;
              break;
            }
            // 400/422 且还有更宽松的参数组合：降级参数后重试同一地址
            const isParamRejection = resp.status === 400 || resp.status === 422;
            if (isParamRejection && disableThinking && level === 0) {
              downgradedFromThinking = true;
              if (isUnsupportedThinkingError(resp.status, detail)) {
                markThinkingUnsupported(thinkingTargetKey, true);
              }
            }
            if (isParamRejection && level < payloadLevels.length - 1) {
              level += 1; // 降级参数后立即重试，不消耗重试次数
              continue;
            }
            if (isRetryableStatus(resp.status) && attempt < 1) {
              attempt += 1;
              continue;
            }
            failures.push(`${url} → HTTP ${resp.status}${detail ? `：${detail}` : ''}`);
            break;
          }

          if (payload === undefined) {
            throw new OpenAiRequestError(
              `响应不是 JSON：${previewText(rawText, 160) || '(空响应)'}`,
              url,
              resp.status,
              '该地址返回的可能是网页或错误页，请确认 Base URL 指向 OpenAI 兼容接口而不是站点首页'
            );
          }

          const apiError = extractApiError(payload);
          if (apiError) {
            throw new OpenAiRequestError(`接口返回错误：${apiError}`, url, resp.status);
          }

          const content = extractAssistantContent(payload);
          if (!content || !content.trim()) {
            throw new OpenAiRequestError('接口返回 200 但内容为空', url, resp.status, '模型名可能在该服务商不存在，或该模型不支持 chat/completions');
          }
          if (downgradedFromThinking && level >= 1) {
            markThinkingUnsupported(thinkingTargetKey, false);
          }
          return content.trim();
        } catch (err) {
          const isAbort = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
          const wrapped = err instanceof OpenAiRequestError
            ? err
            : new OpenAiRequestError(
              isAbort ? `请求超时（${Math.round(timeoutMs / 1000)}s）` : (err instanceof Error ? err.message : String(err)),
              url,
              undefined,
              isAbort ? '可在本引擎设置中把超时时间调大' : '检查网络、代理设置（VS Code 的 http.proxy 或系统代理）'
            );

          if (attempt < 1 && !(err instanceof OpenAiRequestError)) {
            attempt += 1;
            continue;
          }
          failures.push(`${url} → ${wrapped.message}`);
          break;
        }
      }
      if (unauthorized) break;
    }

    if (unauthorized) throw unauthorized;

    const first = failures[0] || '请求失败';
    // 从 failures 里把状态码捞回来：原先这里硬编码 undefined，导致
    // 调用方拿不到 status，"模型名不存在" 这类 400 无法被识别，
    // 也就不会自动去拉模型列表（设置页只能让用户自己猜名字）。
    const firstStatus = Number(/HTTP (\d{3})/.exec(first)?.[1] ?? NaN);
    throw new OpenAiRequestError(
      failures.length > 1 ? `${first}（共尝试 ${failures.length} 个地址）` : first,
      candidates[0],
      Number.isFinite(firstStatus) ? firstStatus : undefined,
      httpFailureHint(firstStatus)
    );
  }
}

/**
 * 自定义 HTTP 接口翻译引擎
 */
export class CustomHttpEngine implements TranslationEngine {
  name = 'custom';
  displayName = '自定义接口';

  isConfigured(): boolean {
    const cfg = vscode.workspace.getConfiguration('chunzen.translation.custom');
    const url = (cfg.get<string>('url') || '').trim();
    return !!url;
  }

  async translate(text: string, sourceLang?: string, targetLang?: string, glossary?: GlossaryEntry[], configOverride?: Record<string, any>): Promise<string> {
    const cfg = vscode.workspace.getConfiguration('chunzen.translation.custom');
    const url = (configOverride?.url ?? cfg.get<string>('url', '')).trim();
    
    let headers: Record<string, string> = {};
    const secretHeadersRaw = secretStore.getCached(SECRET_KEYS.CUSTOM_HEADERS);
    const fallbackHeaders = secretHeadersRaw ? parseSecretHeaders(secretHeadersRaw) : cfg.get<any>('headers', {});
    const rawHeaders = configOverride?.headers ?? fallbackHeaders;
    if (typeof rawHeaders === 'string') {
      try {
        headers = JSON.parse(rawHeaders);
      } catch (e) {
        // ignore
      }
    } else if (rawHeaders && typeof rawHeaders === 'object') {
      headers = rawHeaders;
    }

    const bodyTemplate = configOverride?.bodyTemplate ?? cfg.get<string>(
      'bodyTemplate',
      '{"text": "{{text}}", "target_lang": "{{target_lang}}"}'
    );
    const responsePath = (configOverride?.responsePath ?? cfg.get<string>('responsePath', 'result')).trim();

    if (!url) {
      throw new Error('自定义接口未配置 URL');
    }

    const targetLanguage = normalizeTargetLanguage(targetLang);
    const target = getTargetLanguageDefinition(targetLanguage);
    const body = renderBodyTemplate(bodyTemplate, text, target.customHttp);

    const resp = await customFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers
      },
      body,
      signal: AbortSignal.timeout(30000)
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`自定义接口请求失败 ${resp.status}${errText ? `: ${previewText(errText, 160)}` : ''}`);
    }

    const data = (await resp.json()) as Record<string, unknown>;

    // 按路径提取结果，如 "data.translation"
    const result = getByPath(data, responsePath);

    if (typeof result !== 'string') {
      throw new Error(`自定义接口响应路径 "${responsePath}" 未找到字符串结果`);
    }

    return result;
  }
}
