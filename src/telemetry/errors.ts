import type { ErrorType } from './schema';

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

export function classifyTranslateError(err: unknown): { category: TranslateErrorCategory; status?: number } {
  const match = err instanceof Error && /(?:HTTP|请求失败)[:：]?\s*([45]\d{2})\b/.exec(err.message);
  const status = extractSafeHttpStatus(err) ?? (match ? Number(match[1]) : undefined);
  if (status === 401 || status === 403) return { category: 'auth', status };
  if (status === 429) return { category: 'rate_limit', status };
  if (status !== undefined && status >= 400 && status <= 499) return { category: 'http_4xx', status };
  if (status !== undefined && status >= 500 && status <= 599) return { category: 'http_5xx', status };

  if (err && typeof err === 'object') {
    const errObj = err as { name?: unknown; code?: unknown; message?: unknown };
    if (errObj.name === 'TimeoutError') return { category: 'timeout', status };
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

export function errorType(category: TranslateErrorCategory, status?: number): ErrorType {
  if (status === 408 || status === 504 || category === 'timeout') return 'timeout';
  if (category === 'auth' || category === 'network' || category === 'rate_limit') return category;
  if (category === 'http_4xx') return 'bad_request';
  return 'other';
}
