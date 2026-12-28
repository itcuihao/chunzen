import type { ResolvedUiLanguage } from './uiLanguage';

export const DEFAULT_CLOUD_BASE_URL = 'https://api.chunzen.haocit.com';
export const AFDIAN_BETA_URL = 'https://afdian.com/item/94819bec01df11f2ab8c52540083324c';

interface Plan { plan_code: string; plan_label: string; expires_at: string | null }
export interface CloudStatus extends Plan {
  active: boolean;
  expired: boolean;
  exhausted: boolean;
  activated_at: string | null;
  remaining_percent: number;
  estimated_papers_left: number;
}
export interface Redemption extends Plan { key?: string; renewed: boolean }
export interface FigureInput {
  caption: string;
  refs?: string[];
  image?: { mime: 'image/png' | 'image/jpeg'; base64: string };
}
export interface FigureAnalysis {
  kind: string;
  summary: string;
  x_axis: string | null;
  y_axis: string | null;
  findings: string[];
  conclusion: string;
  limitations: string[];
}
export interface Chunk { id: string; text: string }
export interface PaperAnswer { answer: string; evidence_ids: string[]; insufficient_evidence: boolean }
export interface Candidate { id: string; title: string; abstract?: string; year?: number; venue?: string; citations?: number }
export interface Recommendation { id: string; reason: string; direction: string; difference: string }

export class CloudError extends Error {}

export function cloudErrorMessage(status: number, code: string, language: ResolvedUiLanguage): string {
  const en = language === 'en';
  switch (status) {
    case 400: return en ? 'Please check your input and try again.' : '请检查输入内容后重试。';
    case 401: return en ? 'Check your subscription code.' : '订阅码无效或已停用，请核对。';
    case 402:
      if (code === 'order_not_paid') return en ? 'Payment is pending.' : '订单尚未完成支付。';
      return code === 'subscription_expired'
        ? (en ? 'Your subscription has expired. Renew in Settings.' : '服务已到期，可在设置中续期。')
        : (en ? 'Cloud access is used up. Renew in Settings.' : '云端服务已用完，可在设置中续期。');
    case 404: return en ? 'Order not found. Check the number.' : '未找到订单，请核对订单号。';
    case 409: return en ? 'This order has already been redeemed.' : '该订单已兑换。';
    case 413: return en ? 'Content too large. Try less text or a smaller image.' : '内容过大，请缩短文字或缩小图片。';
    case 429: return en ? 'Please wait a moment before trying again.' : '操作频繁，请稍后重试。';
    case 503:
      if (code === 'vision_unavailable') return en
        ? 'Image analysis is unavailable. Try the caption and text instead.'
        : '当前暂不支持图像解析，可先基于图注与正文解析。';
      break;
    case 502: return en ? 'The service is busy. Please try again later.' : '服务繁忙，请稍后重试。';
  }
  return en ? 'Cloud service unavailable. Please try again later.' : '云端服务暂不可用，请稍后重试。';
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

export class CloudService {
  private readonly base: string;
  private readonly send: typeof fetch;
  private readonly language: ResolvedUiLanguage;

  constructor(baseUrl = '', fetchImpl: typeof fetch = fetch, language: ResolvedUiLanguage = 'zh-CN') {
    this.base = (baseUrl.trim() || DEFAULT_CLOUD_BASE_URL).replace(/\/+$/, '');
    this.send = fetchImpl;
    this.language = language;
  }

  private async request<T>(path: string, key?: string, body?: object): Promise<T> {
    try {
      const url = new URL(this.base + '/v1/' + path);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
        throw new Error();
      }
      const response = await this.send(url.href, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: {
          ...(key ? { Authorization: 'Bearer ' + key } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new CloudError(cloudErrorMessage(response.status, data?.error?.code, this.language));
      if (!data || typeof data !== 'object') throw new Error();
      return data;
    } catch (error) {
      if (error instanceof CloudError) throw error;
      throw new CloudError(cloudErrorMessage(0, '', this.language));
    }
  }

  async getStatus(key: string) {
    const s = await this.request<CloudStatus>('status', key);
    if (![s.active, s.expired, s.exhausted].every(v => typeof v === 'boolean') ||
        !Number.isFinite(s.remaining_percent) || !(s.expires_at === null || typeof s.expires_at === 'string')) {
      throw new CloudError(cloudErrorMessage(502, '', this.language));
    }
    return s;
  }

  async redeemOrder(orderNo: string, existingKey?: string) {
    const data = await this.request<Redemption>('redeem', existingKey, { order_no: orderNo.trim() });
    if (typeof data.renewed !== 'boolean' || !(data.renewed ? existingKey : data.key?.startsWith('cz_live_'))) {
      throw new CloudError(cloudErrorMessage(502, '', this.language));
    }
    return data;
  }

  private async translate<T>(key: string, task: string, target_lang: string, input: object, valid: (result: T) => boolean) {
    const data = await this.request<{ task: string; result: T }>('translate', key, { ...input, task, target_lang, stream: false });
    if (data.task !== task || !data.result || !valid(data.result)) {
      throw new CloudError(cloudErrorMessage(502, '', this.language));
    }
    return data.result;
  }

  async translateText(key: string, target_lang: string, text: string, glossary?: { src: string; dst: string }[]) {
    const data = await this.request<{ task: string; text: string }>('translate', key, {
      task: 'translate',
      target_lang,
      text,
      ...(glossary?.length ? { glossary: glossary.slice(0, 50) } : {}),
      stream: false
    });
    if (data.task !== 'translate' || typeof data.text !== 'string' || !data.text.trim()) {
      throw new CloudError(cloudErrorMessage(502, '', this.language));
    }
    return data.text;
  }

  figureAnalyze(key: string, lang: string, { caption, refs, image }: FigureInput) {
    return this.translate<FigureAnalysis>(key, 'figure_analyze', lang, { caption, refs, image }, r =>
      strings([r.kind, r.summary, r.conclusion]) && strings(r.findings) && strings(r.limitations) &&
      [r.x_axis, r.y_axis].every(axis => axis === null || typeof axis === 'string'));
  }

  paperQA(key: string, lang: string, question: string, chunks: Chunk[]) {
    return this.translate<PaperAnswer>(key, 'paper_qa', lang, { question, chunks }, r =>
      typeof r.answer === 'string' && strings(r.evidence_ids) && typeof r.insufficient_evidence === 'boolean');
  }

  relatedRecommend(key: string, lang: string, current: { title: string; abstract: string }, candidates: Candidate[]) {
    return this.translate<{ recommendations: Recommendation[] }>(key, 'related_recommend', lang, { current, candidates }, r =>
      Array.isArray(r.recommendations) && r.recommendations.every(p => p && strings([p.id, p.reason, p.direction, p.difference])));
  }
}

export interface PageBlock { page: number; text: string }

function terms(text: string) {
  const words = text.toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.flatMap(w => /\p{Script=Han}/u.test(w) && w.length > 1
    ? Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2))
    : [w]));
}

export function retrieveChunks(question: string, blocks: PageBlock[]): Chunk[] {
  const keywords = terms(question);
  const counts = new Map<number, number>();
  const ranked: (Chunk & { score: number })[] = [];
  for (const { page, text } of blocks) {
    if (!Number.isInteger(page) || page < 1 || page > 99999) continue;
    const index = counts.get(page) ?? 0;
    counts.set(page, index + 1);
    if (index > 99999 || !text.trim()) continue;
    // Keep the strongest passage for each page-local block ID.
    let best = { id: `p${page}-b${index}`, text: '', score: -1 };
    for (const [passage] of text.trim().matchAll(/[\s\S]{1,1000}/gu)) {
      let score = 0;
      for (const token of terms(passage)) if (keywords.has(token)) score++;
      if (score > best.score) best = { id: best.id, text: passage, score };
    }
    ranked.push(best);
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, 12).map(({ id, text }) => ({ id, text }));
}
