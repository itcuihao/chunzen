// @ts-ignore
import { HttpsProxyAgent } from 'https-proxy-agent';
// @ts-ignore
import { HttpProxyAgent } from 'http-proxy-agent';
// @ts-ignore
import nodeFetch, { type RequestInit as NodeFetchRequestInit, type Response } from 'node-fetch';
import * as net from 'net';

let vscode: any;
try {
  vscode = require('vscode');
} catch (e) {
  // 忽略，说明在非 VSCode 插件环境下运行测试
}

/**
 * 关闭 Node 的 Happy Eyeballs（autoSelectFamily）。
 *
 * 背景：Node 20+ 默认开启 autoSelectFamily，会并发尝试域名解析出的所有地址。
 * 对部分站点（实测 open.bigmodel.cn，A 记录有 8.209.116.154 / 47.254.134.77 两个）
 * 该实现会一直等到整体超时，表现为 `fetch failed / ETIMEDOUT`，
 * 而 curl、Node 原生 https.request 均正常 —— 即“网络没问题但插件里一定会失败”。
 *
 * 关闭后走传统串行连接，上述站点恢复正常。Node 未提供该 API 时静默跳过。
 */
function disableHappyEyeballs(): void {
  try {
    const maybe = net as unknown as {
      getDefaultAutoSelectFamily?: () => boolean;
      setDefaultAutoSelectFamily?: (v: boolean) => void;
    };
    if (maybe.getDefaultAutoSelectFamily?.() === true) {
      maybe.setDefaultAutoSelectFamily?.(false);
      console.log('[ChunZen] 已关闭 autoSelectFamily（规避多 A 记录站点的 Happy Eyeballs 超时）');
    }
  } catch (err) {
    console.warn('[ChunZen] 关闭 autoSelectFamily 失败:', err);
  }
}

disableHappyEyeballs();

/**
 * 获取代理 Agent
 */
export function getProxyAgent(targetUrl: string) {
  let proxyUrl = '';

  // 1. 优先从 VS Code 配置中获取代理
  if (vscode && vscode.workspace) {
    try {
      const httpConfig = vscode.workspace.getConfiguration('http');
      proxyUrl = (httpConfig.get('proxy') as string) || '';
    } catch (err) {
      console.warn('[ChunZen] 读取 VSCode 代理配置失败:', err);
    }
  }

  // 2. 如果没有 VS Code 配置，或为空，则从系统环境变量中获取
  if (!proxyUrl) {
    proxyUrl = process.env.HTTPS_PROXY || 
               process.env.https_proxy || 
               process.env.HTTP_PROXY || 
               process.env.http_proxy || '';
  }

  if (!proxyUrl) {
    return undefined;
  }

  try {
    const isHttps = targetUrl.startsWith('https:');
    let rejectUnauthorized = true;

    if (vscode && vscode.workspace) {
      try {
        rejectUnauthorized = vscode.workspace.getConfiguration('http').get('proxyStrictSSL') !== false;
      } catch (e) {}
    }

    if (isHttps) {
      // @ts-ignore
      return new HttpsProxyAgent(proxyUrl, { rejectUnauthorized });
    } else {
      return new HttpProxyAgent(proxyUrl);
    }
  } catch (err) {
    console.error('[ChunZen] 创建代理 Agent 失败:', err);
    return undefined;
  }
}

/** 这些错误通常意味着“这条链路走不通”，换一条链路值得再试一次 */
function isLinkFailure(err: any): boolean {
  const code = err?.code || err?.cause?.code || err?.errno;
  const message = String(err?.message || '');
  return code === 'ECONNREFUSED'
    || code === 'ENOTFOUND'
    || code === 'ECONNRESET'
    || code === 'ETIMEDOUT'
    || code === 'ECONNABORTED'
    || code === 'EPIPE'
    || /fetch failed/i.test(message)
    || /proxy/i.test(message)
    || /tunneling socket could not be established/i.test(message);
}

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'apikey',
  'x-goog-api-key',
  'cookie',
  'set-cookie'
]);

const SENSITIVE_QUERY_PATTERN = /^(?:api[-_]?key|apikey|key|token|access_token|refresh_token|secret|auth|password|signature|search|search_query|query)$/i;

export interface FetchRedactionOptions {
  sensitive?: boolean;
  secrets?: string[];
}

/** 把各种 headers 表示法展开为 [name, value] 列表 */
function headerEntries(headers: any): Array<[string, string]> {
  if (!headers) return [];
  if (typeof headers.forEach === 'function' && typeof headers.get === 'function') {
    const entries: Array<[string, string]> = [];
    headers.forEach((value: any, key: any) => entries.push([String(key), String(value)]));
    return entries;
  }
  if (Array.isArray(headers)) {
    return headers
      .filter((pair) => Array.isArray(pair) && pair.length >= 2)
      .map((pair) => [String(pair[0]), String(pair[1])]);
  }
  if (typeof headers === 'object') {
    return Object.entries(headers).map(([key, value]) => [key, String(value)]);
  }
  return [];
}

function hasSensitiveHeaders(headers: any): boolean {
  return headerEntries(headers).some(([name]) => SENSITIVE_HEADER_NAMES.has(name.toLowerCase()));
}

function collectQuerySecrets(url: string): string[] {
  const secrets: string[] = [];
  try {
    const parsed = new URL(url);
    for (const [key, value] of parsed.searchParams.entries()) {
      if (SENSITIVE_QUERY_PATTERN.test(key) && value) secrets.push(value);
    }
  } catch {
    // ignore malformed URL
  }
  return secrets;
}

function collectSecrets(init: any, url: string): string[] {
  const secrets = new Set<string>(collectQuerySecrets(url));
  for (const [name, value] of headerEntries(init?.headers)) {
    if (!SENSITIVE_HEADER_NAMES.has(name.toLowerCase())) continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    secrets.add(trimmed);
    // Authorization: Bearer <token> —— 单独把 token 也加入脱敏集合
    for (const part of trimmed.split(/\s+/)) {
      if (part.length >= 3) secrets.add(part);
    }
  }
  return [...secrets].filter((s) => s.length >= 3).sort((a, b) => b.length - a.length);
}

/** 对文本中出现的敏感值、URL 查询参数做脱敏 */
export function redactSensitiveText(value: string, secrets: string[] = []): string {
  let out = String(value ?? '');
  for (const secret of secrets) {
    if (!secret) continue;
    out = out.split(secret).join('[REDACTED]');
  }
  out = out.replace(
    /([?&](?:api[-_]?key|apikey|key|token|access_token|refresh_token|secret|auth|password|signature|search|search_query|query|term)=)[^&\s"'<>]+/gi,
    '$1[REDACTED]'
  );
  return out;
}

/** 对 URL 中的敏感查询参数做脱敏（保留主机与路径便于排查） */
export function redactSensitiveUrl(url: string): string {
  return String(url ?? '').replace(
    /([?&](?:api[-_]?key|apikey|key|token|access_token|refresh_token|secret|auth|password|signature|search|search_query|query|term)=)[^&#\s]*/gi,
    '$1[REDACTED]'
  );
}

/** 构造一个只保留安全字段的脱敏错误对象，避免底层 request/headers 随 cause 泄露 */
function sanitizeErrorObject(err: any, secrets: string[]): any {
  if (!err || typeof err !== 'object') {
    return new Error(redactSensitiveText(String(err), secrets));
  }
  const message = redactSensitiveText(String(err.message || err.code || 'Request failed'), secrets);
  const sanitized = new Error(message);
  sanitized.name = typeof err.name === 'string' ? err.name : 'Error';
  for (const key of ['code', 'errno', 'status', 'statusCode', 'syscall'] as const) {
    if (err[key] !== undefined && typeof err[key] !== 'object') {
      (sanitized as any)[key] = err[key];
    }
  }
  if (typeof err.stack === 'string') {
    sanitized.stack = redactSensitiveText(err.stack, secrets);
  }
  if (err.cause !== undefined) {
    (sanitized as any).cause = sanitizeErrorObject(err.cause, secrets);
  }
  return sanitized;
}

function isSensitiveInit(init: any): boolean {
  return init?.sensitive === true || hasSensitiveHeaders(init?.headers);
}

function stripCustomInit(init: any): any {
  if (!init || typeof init !== 'object') return init;
  const { sensitive: _sensitive, retry: _retry, ...rest } = init;
  return rest;
}

/** 把底层错误包装成能看懂的一句话：区分超时、证书、DNS、代理 */
export function describeFetchError(
  err: any,
  url: string,
  options?: FetchRedactionOptions
): Error {
  const sensitive = options?.sensitive === true;
  const secrets = options?.secrets ?? [];
  const safeUrl = sensitive ? redactSensitiveUrl(url) : url;
  const code = err?.code || err?.cause?.code || err?.errno || '';
  const isAbort = err?.name === 'AbortError' || err?.name === 'TimeoutError';
  if (isAbort) {
    return sensitive ? sanitizeErrorObject(err, secrets) : err;
  }

  const hints: Record<string, string> = {
    ETIMEDOUT: '连接超时：该地址可能被网络阻断，或需要配置代理（VS Code 设置 http.proxy / 环境变量 HTTPS_PROXY）',
    ENOTFOUND: '域名解析失败：请检查地址拼写或 DNS',
    ECONNREFUSED: '连接被拒绝：地址可达但端口未监听，或代理未启动',
    ECONNRESET: '连接被重置：常见于代理/防火墙拦截或服务端主动断开',
    CERT_HAS_EXPIRED: '证书已过期：企业代理或自签证书环境可关闭 http.proxyStrictSSL',
    DEPTH_ZERO_SELF_SIGNED_CERT: '自签名证书：企业代理环境可关闭 http.proxyStrictSSL',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: '证书链无法验证：企业代理环境可关闭 http.proxyStrictSSL'
  };
  const rawDetail = hints[code] || (err?.cause?.message || err?.message || String(err));
  const detail = sensitive ? redactSensitiveText(String(rawDetail), secrets) : rawDetail;
  const wrapped = new Error(`${safeUrl} → ${code ? `${code}：` : ''}${detail}`);
  (wrapped as any).cause = sensitive ? sanitizeErrorObject(err, secrets) : err;
  return wrapped;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

function getHeaderValue(headers: any, name: string): string | undefined {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return value === null || value === undefined ? undefined : String(value);
  }
  const lower = name.toLowerCase();
  for (const [key, value] of headerEntries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

/**
 * 敏感请求手动处理重定向：
 * - 只允许同 host 跳转，拒绝跨 host（防止 Authorization / API Key 被转发到第三方）
 * - 禁止 https 降级为 http
 * - 最多跟随 5 次
 */
async function fetchWithManualRedirects(
  doFetch: (targetUrl: string, targetInit: any) => Promise<Response>,
  initialUrl: string,
  init: any,
  secrets: string[]
): Promise<Response> {
  let initialHost = '';
  let initialProtocol = '';
  try {
    const parsed = new URL(initialUrl);
    initialHost = parsed.host;
    initialProtocol = parsed.protocol;
  } catch {
    throw new Error('Invalid request URL');
  }

  let currentUrl = initialUrl;
  let currentInit = { ...(init || {}), redirect: 'manual' };
  const mutableSecrets = new Set(secrets);

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const resp = await doFetch(currentUrl, currentInit);
    if (!REDIRECT_STATUSES.has(resp.status)) return resp;

    const location = getHeaderValue(resp.headers, 'location');
    if (!location) return resp;

    let next: URL;
    try {
      next = new URL(location, currentUrl);
    } catch {
      throw new Error('Refusing malformed redirect for sensitive request');
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new Error('Refusing unsupported redirect protocol for sensitive request');
    }
    if (initialProtocol === 'https:' && next.protocol !== 'https:') {
      throw new Error('Refusing https downgrade redirect for sensitive request');
    }
    if (next.host !== initialHost) {
      throw new Error('Refusing cross-host redirect for sensitive request');
    }
    for (const secret of collectQuerySecrets(next.toString())) {
      if (!mutableSecrets.has(secret)) {
        mutableSecrets.add(secret);
        secrets.push(secret);
      }
    }

    if (redirects === MAX_REDIRECTS) {
      throw new Error('Too many redirects for sensitive request');
    }

    const method = String(currentInit.method || 'GET').toUpperCase();
    if (resp.status === 303 || ((resp.status === 301 || resp.status === 302) && method !== 'GET' && method !== 'HEAD')) {
      currentInit = { ...currentInit, method: 'GET', body: undefined };
      if (currentInit.headers) {
        const nextHeaders: Record<string, string> = {};
        if (typeof (currentInit.headers as Headers).forEach === 'function') {
          (currentInit.headers as Headers).forEach((v, k) => {
            if (k.toLowerCase() !== 'content-length' && k.toLowerCase() !== 'content-type') nextHeaders[k] = v;
          });
        } else if (Array.isArray(currentInit.headers)) {
          for (const [k, v] of currentInit.headers) {
            if (String(k).toLowerCase() !== 'content-length' && String(k).toLowerCase() !== 'content-type') nextHeaders[String(k)] = String(v);
          }
        } else if (typeof currentInit.headers === 'object') {
          for (const [k, v] of Object.entries(currentInit.headers as Record<string, string>)) {
            if (k.toLowerCase() !== 'content-length' && k.toLowerCase() !== 'content-type') nextHeaders[k] = v;
          }
        }
        currentInit.headers = nextHeaders;
      }
    }
    currentUrl = next.toString();
  }

  throw new Error('Too many redirects for sensitive request');
}

/**
 * 包装过的 fetch：自动继承 VSCode / 系统代理，链路失败时换链路重试。
 *
 * 尝试顺序：
 * 1. 有代理 → 走代理；无代理 → 直连
 * 2. 当前链路出现超时/DNS/连接重置 → 换另一条链路再试一次（带代理↔直连）
 *
 * 敏感请求（init.sensitive === true，或携带 Authorization / API Key 等敏感头）：
 * - 所有日志、包装错误与底层 cause 都会对密钥与敏感查询参数脱敏
 * - 强制 redirect: 'manual'，只允许同 host 重定向，拒绝跨 host / https 降级
 */
export async function customFetch(url: string, init?: any): Promise<Response> {
  const sensitive = isSensitiveInit(init);
  const requestInit = stripCustomInit(init);
  const secrets = collectSecrets(requestInit, url);
  const agent = getProxyAgent(url);
  const attempts: Array<{ label: string; run: () => Promise<Response> }> = [];

  const makeRunner = (kind: 'proxy' | 'direct' | 'node-fetch'): (targetUrl: string, targetInit: any) => Promise<Response> => {
    if (kind === 'proxy') {
      return (targetUrl, targetInit) => nodeFetch(targetUrl, { ...targetInit, agent }) as unknown as Promise<Response>;
    }
    if (kind === 'direct') {
      return (targetUrl, targetInit) => fetch(targetUrl, targetInit) as unknown as Promise<Response>;
    }
    return (targetUrl, targetInit) => nodeFetch(targetUrl, targetInit as NodeFetchRequestInit) as unknown as Promise<Response>;
  };

  const wrapAttempt = (kind: 'proxy' | 'direct' | 'node-fetch'): () => Promise<Response> => {
    const runner = makeRunner(kind);
    if (!sensitive || requestInit?.redirect === 'error') return () => runner(url, requestInit);
    return () => fetchWithManualRedirects(runner, url, requestInit, secrets);
  };

  if (agent) {
    attempts.push({ label: '代理', run: wrapAttempt('proxy') });
    attempts.push({ label: '直连', run: wrapAttempt('direct') });
  } else {
    attempts.push({ label: '直连', run: wrapAttempt('direct') });
    // 原生 fetch 与 node-fetch 的 socket 建立路径不同，前者失败时后者往往能通
    attempts.push({ label: 'node-fetch', run: wrapAttempt('node-fetch') });
  }

  let lastError: any;
  for (const [index, attempt] of attempts.entries()) {
    try {
      return await attempt.run();
    } catch (err: any) {
      lastError = err;
      // 被 AbortSignal 取消是调用方的意图，不要掩盖也不要重试
      if (requestInit?.signal?.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        if (sensitive) throw sanitizeErrorObject(err, secrets);
        throw err;
      }

      const hasNext = index < attempts.length - 1;
      if (init?.retry !== false && hasNext && isLinkFailure(err)) {
        const detail = sensitive ? '' : '（' + String(err?.code || err?.message) + '）';
        const target = sensitive ? '' : ': ' + url;
        console.warn(`[ChunZen] ${attempt.label}请求失败${detail}，尝试${attempts[index + 1].label}${target}`);
        continue;
      }
      throw describeFetchError(err, url, { sensitive, secrets });
    }
  }

  throw describeFetchError(lastError, url, { sensitive, secrets });
}

/** A paid request may already have settled when the connection breaks. */
export const cloudFetch: typeof fetch = (url, init) =>
  customFetch(String(url), { ...init, retry: init?.method === 'GET' }) as unknown as ReturnType<typeof fetch>;
