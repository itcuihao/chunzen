import * as vscode from 'vscode';
import type { TranslationEngine, TranslationResult, GlossaryEntry } from '../types';
import { CacheService } from './cacheService';
import { GlossaryService } from './glossaryService';
import { getActiveTranslationPriority, getDisabledEngineSet, getEngines } from './engines/registry';
import { applyGlossary } from './glossaryPostProcess';
import { encodeCacheEntry, decodeCacheEntry } from './translationCacheEntry';
import { chunkTextForTranslate } from './translateChunks';
import { logInfo, logWarn } from '../utils/logger';
import {
  joinTranslatedChunks,
  normalizeTargetLanguage,
  type TargetLanguage
} from './engines/targetLanguages';

export { joinTranslatedChunks } from './engines/targetLanguages';

type TranslateErrorCategory =
  | 'abort'
  | 'timeout'
  | 'auth'
  | 'rate_limit'
  | 'http_4xx'
  | 'http_5xx'
  | 'network'
  | 'config'
  | 'unknown';

function extractSafeHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const rawStatus = (err as { status?: unknown }).status;
  if (typeof rawStatus !== 'number' || !Number.isInteger(rawStatus)) return undefined;
  return rawStatus >= 100 && rawStatus <= 599 ? rawStatus : undefined;
}

function classifyTranslateError(err: unknown): { category: TranslateErrorCategory; status?: number } {
  const status = extractSafeHttpStatus(err);
  if (status === 401 || status === 403) return { category: 'auth', status };
  if (status === 429) return { category: 'rate_limit', status };
  if (status !== undefined && status >= 400 && status <= 499) return { category: 'http_4xx', status };
  if (status !== undefined && status >= 500 && status <= 599) return { category: 'http_5xx', status };

  if (err && typeof err === 'object') {
    const errObj = err as { name?: unknown; code?: unknown; message?: unknown };
    if (errObj.name === 'AbortError') return { category: 'abort', status };
    const code = typeof errObj.code === 'string' ? errObj.code : '';
    if (code === 'ETIMEDOUT' || code === 'ECONNABORTED' || code === 'UND_ERR_CONNECT_TIMEOUT') {
      return { category: 'timeout', status };
    }
    if (code === 'ENOTFOUND' || code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'EAI_AGAIN') {
      return { category: 'network', status };
    }
    // 仅做内部分类匹配，绝不向日志输出 err.message 原文
    if (typeof errObj.message === 'string') {
      const msg = errObj.message.toLowerCase();
      if (msg.includes('abort')) return { category: 'abort', status };
      if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('超时')) {
        return { category: 'timeout', status };
      }
      if (msg.includes('api key') || msg.includes('unauthorized') || msg.includes('forbidden') || msg.includes('未配置')) {
        return { category: 'config', status };
      }
      if (msg.includes('network') || msg.includes('fetch failed') || msg.includes('socket')) {
        return { category: 'network', status };
      }
    }
  }

  return { category: 'unknown', status };
}

/**
 * 翻译服务 — 多引擎自动降级与术语表动态集成
 */
export class TranslationService {
  private engines: Map<string, TranslationEngine> = new Map();
  private cache: CacheService;

  constructor(context: vscode.ExtensionContext, private glossaryService: GlossaryService) {
    this.cache = new CacheService(context);
    for (const engine of getEngines()) {
      this.engines.set(engine.name, engine);
    }
  }

  async translate(text: string, targetLanguage: TargetLanguage = 'zh-CN'): Promise<TranslationResult> {
    const trimmed = text.trim();
    const lang = normalizeTargetLanguage(targetLanguage);
    if (!trimmed) {
      return { text: '', engine: '', cached: false };
    }

    const cached = this.getCachedEntry(trimmed, lang);
    if (cached) {
      logInfo(`[Translate] 缓存命中 engine=${cached.engine} len=${trimmed.length}`);
      return { text: cached.text, engine: cached.engine, cached: true };
    }

    // 超长段落按句分块翻译（百度约 30KB 起静默截断），块间稍作停顿避免撞 QPS。
    // 块边界原本只是句间空白，译文按目标语言规则拼接，前端再按句末标点重新分句。
    const chunks = chunkTextForTranslate(trimmed);
    const parts: string[] = [];
    let engineName = '';
    let allCached = true;
    for (let i = 0; i < chunks.length; i++) {
      const part = await this.translateSingle(chunks[i], lang);
      parts.push(part.text);
      engineName = part.engine;
      allCached = allCached && part.cached;
      if (i < chunks.length - 1 && !part.cached) {
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }
    const combined = joinTranslatedChunks(parts, lang);
    this.cache.set(trimmed, encodeCacheEntry(engineName, combined), lang);
    return { text: combined, engine: engineName, cached: chunks.length > 1 && allCached };
  }

  /** 单块翻译：引擎按优先级降级。块粒度缓存让重试只需补缺失的块。 */
  private async translateSingle(text: string, targetLanguage: TargetLanguage): Promise<TranslationResult> {
    const cached = this.getCachedEntry(text, targetLanguage);
    if (cached) {
      logInfo(`[Translate] 缓存命中 engine=${cached.engine} len=${text.length}`);
      return { text: cached.text, engine: cached.engine, cached: true };
    }

    // 第一版术语表仅对 zh-CN 生效（含 zh-TW 在内的其他语言均禁用）
    const matchingTerms = targetLanguage === 'zh-CN'
      ? this.glossaryService.getMatchingTerms(text)
      : [];
    const errors: string[] = [];

    for (const engineName of getActiveTranslationPriority()) {
      const engine = this.engines.get(engineName);
      if (!engine || !engine.isConfigured()) continue;

      const startedAt = Date.now();
      logInfo(`[Translate] 发起请求 engine=${engine.name} len=${text.length}`);
      try {
        const result = await this.runEngine(engine, text, matchingTerms, targetLanguage);
        const elapsedMs = Date.now() - startedAt;
        if (result) {
          logInfo(`[Translate] 请求成功 engine=${engine.name} elapsed=${elapsedMs}ms`);
          this.cache.set(text, encodeCacheEntry(engine.name, result), targetLanguage);
          return { text: result, engine: engine.displayName, cached: false };
        }
      } catch (err) {
        const elapsedMs = Date.now() - startedAt;
        const { category, status } = classifyTranslateError(err);
        const statusStr = status !== undefined ? String(status) : 'none';
        logWarn(
          `[Translate] 请求失败 engine=${engine.name} elapsed=${elapsedMs}ms category=${category} status=${statusStr}`
        );
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`[${engine.displayName}] ${msg}`);
      }
    }

    throw new Error(
      errors.length > 0
        ? `所有翻译引擎均失败:\n${errors.join('\n')}`
        : '没有可用的翻译引擎，请在设置中配置至少一个翻译 API Key'
    );
  }

  async translateWithEngine(
    engineName: string,
    text: string,
    configOverride?: Record<string, any>,
    targetLanguage: TargetLanguage = 'zh-CN'
  ): Promise<string> {
    const trimmed = text.trim();
    if (!trimmed) {
      return '';
    }

    const engine = this.engines.get(engineName);
    if (!engine) {
      throw new Error(`未找到指定的翻译引擎: ${engineName}`);
    }

    if (!configOverride && !engine.isConfigured()) {
      throw new Error(`翻译引擎 ${engine.displayName} 未配置`);
    }

    const lang = normalizeTargetLanguage(targetLanguage);
    const matchingTerms = lang === 'zh-CN' ? this.glossaryService.getMatchingTerms(trimmed) : [];
    return this.runEngine(engine, trimmed, matchingTerms, lang, configOverride);
  }

  /**
   * 用第一个已配置且支持对话的引擎（按优先级）完成自定义 prompt 的请求。
   * 没有任何大模型引擎可用时返回 undefined，由调用方决定降级策略。
   */
  async completeWithLlm(
    systemPrompt: string,
    userText: string,
    configOverride?: Record<string, any>
  ): Promise<string | undefined> {
    for (const engineName of getActiveTranslationPriority()) {
      const engine = this.engines.get(engineName);
      if (engine?.complete && engine.isConfigured()) {
        return engine.complete(systemPrompt, userText, configOverride);
      }
    }
    return undefined;
  }

  getCachedTranslation(text: string, targetLanguage: TargetLanguage = 'zh-CN'): string | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    return this.getCachedEntry(trimmed, normalizeTargetLanguage(targetLanguage))?.text;
  }

  clearCache(): void {
    this.cache.clear();
    vscode.window.showInformationMessage('春蝉：翻译缓存已清除');
  }

  getCacheSize(): number {
    return this.cache.size;
  }

  trimCache(): void {
    this.cache.trimToMaxSize();
  }

  getConfiguredEngines(): string[] {
    const disabled = getDisabledEngineSet();
    return [...this.engines.values()]
      .filter(e => !disabled.has(e.name) && e.isConfigured())
      .map(e => e.displayName);
  }

  private getCachedEntry(trimmedText: string, targetLanguage: TargetLanguage) {
    const raw = this.cache.get(trimmedText, targetLanguage);
    return raw === undefined ? undefined : decodeCacheEntry(raw);
  }

  /**
   * 调用引擎翻译；不支持在 prompt 中携带术语表的引擎（百度/DeepL/自定义），
   * 在本地对结果做术语后处理。术语提示与后处理仅对 zh-CN 生效。
   */
  private async runEngine(
    engine: TranslationEngine,
    text: string,
    glossary: GlossaryEntry[],
    targetLanguage: TargetLanguage,
    configOverride?: Record<string, any>
  ): Promise<string> {
    const effectiveGlossary = targetLanguage === 'zh-CN' ? glossary : [];
    const raw = await engine.translate(text, undefined, targetLanguage, effectiveGlossary, configOverride);
    if (targetLanguage !== 'zh-CN') return raw;
    return engine.usesGlossaryPrompt ? raw : applyGlossary(raw, effectiveGlossary);
  }
}
