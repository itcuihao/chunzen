import * as vscode from 'vscode';
import type { JournalInfo } from '../types';
import { lookupRecentDoiMetadata, type DoiMetadata } from './doiResolver';
import { resolveJournalCoverUrl } from './journalCover';
import { mergePaperKeywords } from './keywordExtractor';
import type { JournalSourceType } from '../types/config';
import { customFetch } from '../utils/fetch';
import {
  JOURNAL_CACHE_DEFAULT_LIMIT,
  JOURNAL_CACHE_TTL_MS,
  type JournalCacheMap,
  decodeCache,
  encodeCache,
  makeKey,
  pruneCache,
  putCache,
  readCache,
} from './journalCache';

const JOURNAL_CACHE_FILE = 'journal-cache.json';
const JOURNAL_CACHE_DEBOUNCE_MS = 500;

/**
 * 将 DOI 解析得到的论文级元数据透传到期刊信息对象（纯函数，不污染缓存）。
 * 保留期刊查询侧已有字段，仅补充 DOI 侧可提供的值。
 */
export function mergeJournalMetadata(
  info: JournalInfo,
  paperMeta: DoiMetadata,
  doi?: string
): JournalInfo {
  const merged: JournalInfo = { ...info };
  if (doi) merged.doi = doi;
  if (!merged.issn && paperMeta.issn) merged.issn = paperMeta.issn;
  if (!merged.eissn && paperMeta.eissn) merged.eissn = paperMeta.eissn;
  if (paperMeta.publishYear) merged.publishYear = paperMeta.publishYear;
  if (paperMeta.firstAuthor) merged.firstAuthor = paperMeta.firstAuthor;
  if (paperMeta.firstAuthorAffiliation) merged.firstAuthorAffiliation = paperMeta.firstAuthorAffiliation;
  if (paperMeta.lastAuthor) merged.lastAuthor = paperMeta.lastAuthor;
  if (paperMeta.lastAuthorAffiliation) merged.lastAuthorAffiliation = paperMeta.lastAuthorAffiliation;
  if (paperMeta.paperSource) merged.paperSource = paperMeta.paperSource;
  if (paperMeta.citedByCount !== undefined) merged.citedByCount = paperMeta.citedByCount;
  if (paperMeta.publisher) merged.publisher = paperMeta.publisher;
  if (paperMeta.isOpenAccess !== undefined) merged.isOpenAccess = paperMeta.isOpenAccess;
  if (paperMeta.openAccessUrl) merged.openAccessUrl = paperMeta.openAccessUrl;
  if (paperMeta.pmid) merged.pmid = paperMeta.pmid;
  if (paperMeta.pmcId) merged.pmcId = paperMeta.pmcId;
  if (paperMeta.openAlexId) merged.openAlexId = paperMeta.openAlexId;
  if (paperMeta.keywords?.length) {
    merged.keywords = mergePaperKeywords(merged.keywords, paperMeta.keywords);
  }
  if (!merged.coverUrl) {
    merged.coverUrl = resolveJournalCoverUrl({
      issn: merged.issn,
      eissn: merged.eissn,
      doi: merged.doi,
      publisher: merged.publisher,
    });
  }
  return merged;
}

/**
 * 期刊信息查询服务
 * 支持数据源：科研通 (AbleSci)、LetPub — 并支持双向自动灾备容灾与可选磁盘 TTL 缓存
 */
export class JournalService {
  private cache: JournalCacheMap = new Map();
  private persistPath?: vscode.Uri;
  private loadPromise?: Promise<void>;
  private inFlight = new Map<string, Promise<JournalInfo | undefined>>();
  private cacheGeneration = 0;
  private dirty = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(context?: vscode.ExtensionContext) {
    if (context) {
      this.persistPath = vscode.Uri.joinPath(
        context.globalStorageUri,
        JOURNAL_CACHE_FILE
      );
      this.loadPromise = this.loadFromDisk();
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loadPromise) {
      await this.loadPromise;
    }
  }

  private async loadFromDisk(): Promise<void> {
    if (!this.persistPath) return;
    const generationAtStart = this.cacheGeneration;
    try {
      const data = await vscode.workspace.fs.readFile(this.persistPath);
      const parsed: unknown = JSON.parse(Buffer.from(data).toString('utf-8'));
      if (generationAtStart !== this.cacheGeneration) return;
      const now = Date.now();
      const loaded = decodeCache(parsed, now, JOURNAL_CACHE_DEFAULT_LIMIT, JOURNAL_CACHE_TTL_MS);
      if (loaded.size === 0) return;

      // 合并磁盘缓存到当前内存缓存（内存新写入优先）
      let merged = loaded;
      for (const [key, entry] of this.cache.entries()) {
        merged = putCache(merged, key, entry.info, entry.savedAt, JOURNAL_CACHE_DEFAULT_LIMIT, JOURNAL_CACHE_TTL_MS);
      }
      this.cache = pruneCache(merged, now, JOURNAL_CACHE_DEFAULT_LIMIT, JOURNAL_CACHE_TTL_MS);
    } catch {
      // 文件不存在、损坏或读取失败，降级为空缓存
    }
  }

  private scheduleSave(): void {
    if (!this.persistPath) return;
    this.dirty = true;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.enqueueWrite();
    }, JOURNAL_CACHE_DEBOUNCE_MS);
  }

  private enqueueWrite(): Promise<void> {
    if (!this.persistPath || !this.dirty) {
      return this.writeQueue;
    }
    const targetPath = this.persistPath;
    const run = async () => {
      if (!this.dirty) return;
      this.dirty = false;
      const now = Date.now();
      this.cache = pruneCache(this.cache, now, JOURNAL_CACHE_DEFAULT_LIMIT, JOURNAL_CACHE_TTL_MS);
      const payload = JSON.stringify(encodeCache(this.cache));
      try {
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(targetPath, '..'));
        await vscode.workspace.fs.writeFile(targetPath, Buffer.from(payload, 'utf-8'));
      } catch {
        // 写入失败保留脏标记，不影响查询
        this.dirty = true;
      }
    };
    this.writeQueue = this.writeQueue.then(run, run);
    return this.writeQueue;
  }

  /**
   * 立即取消防抖定时器并等待待写快照落盘
   */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    await this.enqueueWrite();
  }

  private readEntry(key: string, now: number): JournalInfo | undefined {
    const hit = readCache(this.cache, key, now, JOURNAL_CACHE_TTL_MS);
    if (hit) return hit;
    if (this.cache.has(key)) {
      // 存在但已过期/非法，清理并安排持久化
      this.cache = pruneCache(this.cache, now, JOURNAL_CACHE_DEFAULT_LIMIT, JOURNAL_CACHE_TTL_MS);
      this.scheduleSave();
    }
    return undefined;
  }

  private fetchWithDedupe(
    source: JournalSourceType,
    queryStr: string,
    generation: number
  ): Promise<JournalInfo | undefined> {
    const key = `${generation}:${makeKey(source, queryStr)}`;
    if (generation !== this.cacheGeneration) {
      return Promise.resolve(undefined);
    }
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }
    const request = (
      source === 'ablesci'
        ? this.fetchFromAblesci(queryStr)
        : this.fetchFromLetpub(queryStr)
    ).finally(() => {
      if (this.inFlight.get(key) === request) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, request);
    return request;
  }

  /**
   * 按期刊名或 ISSN 查询期刊信息，优先使用设定的 source，出错或查无时自动 fallback
   */
  async query(journalNameOrIssn: string, preferredSource: JournalSourceType = 'ablesci'): Promise<JournalInfo | undefined> {
    const queryStr = journalNameOrIssn.trim();
    if (!queryStr) return undefined;

    const generationAtStart = this.cacheGeneration;
    await this.ensureLoaded();
    if (this.cacheGeneration !== generationAtStart) {
      return undefined;
    }
    const now = Date.now();

    const meta = lookupRecentDoiMetadata(queryStr);
    const cachedWithPaperMeta = (info: JournalInfo): JournalInfo => {
      if (!meta) return { ...info };
      const merged: JournalInfo = { ...info };
      if (merged.citedByCount === undefined && meta.citedByCount !== undefined) merged.citedByCount = meta.citedByCount;
      if (!merged.publisher && meta.publisher) merged.publisher = meta.publisher;
      if (merged.isOpenAccess === undefined && meta.isOpenAccess !== undefined) merged.isOpenAccess = meta.isOpenAccess;
      if (!merged.openAccessUrl && meta.openAccessUrl) merged.openAccessUrl = meta.openAccessUrl;
      return merged;
    };

    const cacheKey = makeKey(preferredSource, queryStr);
    const cached = this.readEntry(cacheKey, now);
    if (cached) {
      return cachedWithPaperMeta(cached);
    }

    const fallbackSource: JournalSourceType = preferredSource === 'ablesci' ? 'letpub' : 'ablesci';
    const fallbackCacheKey = makeKey(fallbackSource, queryStr);
    const fallbackCached = this.readEntry(fallbackCacheKey, now);
    if (fallbackCached) {
      return cachedWithPaperMeta(fallbackCached);
    }

    console.log(`[ChunZen] 查询期刊信息: "${queryStr}", 首选数据源: ${preferredSource}`);

    try {
      if (this.cacheGeneration !== generationAtStart) {
        return undefined;
      }
      const info = await this.fetchWithDedupe(preferredSource, queryStr, generationAtStart);
      if (this.cacheGeneration !== generationAtStart) {
        return undefined;
      }
      if (info) {
        this.cache = putCache(this.cache, cacheKey, info, Date.now(), JOURNAL_CACHE_DEFAULT_LIMIT, JOURNAL_CACHE_TTL_MS);
        this.scheduleSave();
        return cachedWithPaperMeta(info);
      }
    } catch (err) {
      if (this.cacheGeneration !== generationAtStart) {
        return undefined;
      }
      console.warn(`[ChunZen] 首选数据源 ${preferredSource} 查询异常:`, err);
    }

    if (this.cacheGeneration !== generationAtStart) {
      return undefined;
    }

    // 首选请求期间其他查询可能已写入备用源，补写首选键时保留原有效期。
    const fallbackNow = Date.now();
    const latest = this.readEntry(fallbackCacheKey, fallbackNow);
    if (latest) {
      const entry = this.cache.get(fallbackCacheKey)!;
      this.cache = pruneCache(new Map(this.cache).set(cacheKey, entry), fallbackNow);
      this.scheduleSave();
      return cachedWithPaperMeta(latest);
    }

    // 容灾机制：首选失败或无结果，尝试备用数据源
    console.log(`[ChunZen] 尝试备用数据源: ${fallbackSource}`);
    try {
      const info = await this.fetchWithDedupe(fallbackSource, queryStr, generationAtStart);
      if (this.cacheGeneration !== generationAtStart) {
        return undefined;
      }
      if (info) {
        const savedAt = Date.now();
        let next = putCache(this.cache, fallbackCacheKey, info, savedAt, JOURNAL_CACHE_DEFAULT_LIMIT, JOURNAL_CACHE_TTL_MS);
        next = putCache(next, cacheKey, info, savedAt, JOURNAL_CACHE_DEFAULT_LIMIT, JOURNAL_CACHE_TTL_MS);
        this.cache = next;
        this.scheduleSave();
        return cachedWithPaperMeta(info);
      }
    } catch (err) {
      console.warn(`[ChunZen] 备用数据源 ${fallbackSource} 查询也异常:`, err);
    }

    return undefined;
  }

  /**
   * 从 科研通 (AbleSci) 查询
   */
  private async fetchFromAblesci(query: string): Promise<JournalInfo | undefined> {
    const url = `https://www.ablesci.com/journal/index?keywords=${encodeURIComponent(query)}`;
    console.log(`[ChunZen] 请求科研通: ${url}`);
    
    const resp = await customFetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        Referer: 'https://www.ablesci.com/journal'
      },
      signal: AbortSignal.timeout(35000)
    });

    if (!resp.ok) {
      throw new Error(`科研通请求失败: ${resp.status}`);
    }

    const html = await resp.text();
    const result = this.parseAblesciHtml(html, query);
    if (!result) return undefined;

    const { info, detailId } = result;
    info.url = detailId
      ? `https://www.ablesci.com/journal/detail?id=${detailId}`
      : url;

    if (detailId) {
      try {
        const detailUrl = `https://www.ablesci.com/journal/detail?id=${detailId}`;
        console.log(`[ChunZen] 请求科研通详情页: ${detailUrl}`);
        const detailResp = await customFetch(detailUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36',
            Referer: url
          },
          signal: AbortSignal.timeout(20000)
        });

        if (detailResp.ok) {
          const detailHtml = await detailResp.text();
          this.parseAblesciDetailPage(detailHtml, info);
        } else {
          console.warn(`[ChunZen] 科研通详情页请求失败: ${detailResp.status}`);
        }
      } catch (err) {
        console.warn(`[ChunZen] 科研通详情页查询异常:`, err);
      }
    }

    return info;
  }

  /**
   * 从 LetPub 查询
   */
  private async fetchFromLetpub(query: string): Promise<JournalInfo | undefined> {
    const isIssn = /^\d{4}-\d{3}[\dX]$/i.test(query);
    const url = isIssn
      ? `https://www.letpub.com.cn/index.php?page=journalapp&view=query&journalname=&journalissn=${encodeURIComponent(query)}&searchname=Search`
      : `https://www.letpub.com.cn/index.php?page=journalapp&view=query&journalname=${encodeURIComponent(query)}&journalissn=&searchname=Search`;
    
    console.log(`[ChunZen] 请求LetPub: ${url}`);

    const resp = await customFetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        Referer: 'https://www.letpub.com.cn/index.php?page=journalapp'
      },
      signal: AbortSignal.timeout(35000)
    });

    if (!resp.ok) {
      throw new Error(`LetPub 请求失败: ${resp.status}`);
    }

    const html = await resp.text();
    const info = this.parseLetpubHtml(html, query);
    if (info) {
      info.url = url;
    }
    return info;
  }

  /**
   * 解析科研通 HTML 页面
   */
  private parseAblesciHtml(html: string, originalQuery: string): { info: JournalInfo; detailId?: string } | undefined {
    if (html.includes('没有找到') || html.includes('No results') || !html.includes('search-results')) {
      return undefined;
    }

    const tbodyMatch = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
    if (!tbodyMatch) return undefined;

    const rowMatch = tbodyMatch[1].match(/<tr[^>]*>([\s\S]*?)<\/tr>/i);
    if (!rowMatch) return undefined;

    const rowContent = rowMatch[1];
    const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    const cols: string[] = [];
    let m;
    while ((m = tdRegex.exec(rowContent)) !== null) {
      cols.push(m[1].trim());
    }

    if (cols.length < 5) return undefined;

    const info: JournalInfo = { name: originalQuery };

    // Col 0: 期刊名称
    const fullNameMatch = cols[0].match(/class="journal-fullname"[^>]*>([\s\S]*?)<\/span>/i);
    if (fullNameMatch) {
      info.name = fullNameMatch[1].replace(/<[^>]+>/g, '').trim();
    } else {
      const linkMatch = cols[0].match(/<a[^>]*>([\s\S]*?)<\/a>/i);
      info.name = linkMatch ? linkMatch[1].replace(/<[^>]+>/g, '').trim() : cols[0].replace(/<[^>]+>/g, '').trim();
    }

    // Col 1: ISSN
    info.issn = cols[1].replace(/<[^>]+>/g, '').replace(/\s+/g, '').trim();

    // Col 2: 影响因子
    const ifSpanMatch = cols[2].match(/<span>([0-9.]+)/i);
    if (ifSpanMatch) {
      info.impactFactor = ifSpanMatch[1];
    } else {
      const rawText = cols[2].replace(/<[^>]+>/g, '').trim();
      const cleanIf = rawText.match(/^[0-9.]+/);
      info.impactFactor = cleanIf ? cleanIf[0] : rawText;
    }

    // Col 3: 新锐分区 大类
    const majorNum = cols[3].match(/class="cas-category-num"[^>]*>([\s\S]*?)<\/span>/i);
    const majorName = cols[3].match(/class="cas-category-name"[^>]*>([\s\S]*?)<\/span>/i);
    if (majorNum && majorName) {
      info.casRanking = `${majorNum[1].trim()} ${majorName[1].trim()}`;
    } else {
      info.casRanking = cols[3].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    }

    // Col 4: 新锐分区 小类
    const minorNum = cols[4].match(/class="cas-category-num"[^>]*>([\s\S]*?)<\/span>/i);
    const minorName = cols[4].match(/class="cas-category-name"[^>]*>([\s\S]*?)<\/span>/i);
    if (minorNum && minorName) {
      info.casSubRanking = `${minorNum[1].trim()} ${minorName[1].trim()}`;
    } else {
      info.casSubRanking = cols[4].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    }

    // Col 5: JCR分区
    if (cols.length >= 6) {
      const jcrMatch = cols[5].match(/Q[1-4]/i);
      if (jcrMatch) {
        info.jcrRanking = jcrMatch[0].toUpperCase();
      } else {
        info.jcrRanking = cols[5].replace(/<[^>]+>/g, '').trim();
      }
    }

    info.warning = '正常';
    info.journalSource = 'ablesci';

    const idMatch = rowContent.match(/detail\?id=([a-zA-Z0-9_-]+)/i);
    const detailId = idMatch ? idMatch[1] : undefined;

    return { info, detailId };
  }

  /**
   * 解析科研通详情页 HTML 并提取深度指标
   */
  private parseAblesciDetailPage(html: string, info: JournalInfo): void {
    const selfCitationMatch = html.match(/<td>\s*自引率\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    if (selfCitationMatch) {
      info.selfCitationRate = selfCitationMatch[1].replace(/<[^>]+>/g, '').trim();
    }

    const submissionMatch = html.match(/<td>\s*投稿网址\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    if (submissionMatch) {
      const hrefMatch = submissionMatch[1].match(/href=["']([^"']+)["']/i);
      if (hrefMatch) {
        info.submissionUrl = hrefMatch[1].trim();
      }
    }

    const publisherMatch = html.match(/<td>\s*出版商\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    if (publisherMatch) {
      info.publisher = publisherMatch[1].replace(/<[^>]+>/g, '').trim();
    }

    const periodMatch = html.match(/<td>\s*出版周期\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    if (periodMatch) {
      info.publicationPeriod = periodMatch[1].replace(/<[^>]+>/g, '').trim();
    }

    const reviewMatch = html.match(/<td>\s*平均审稿周期\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    if (reviewMatch) {
      let text = reviewMatch[1].replace(/<[^>]+>/g, '\n').trim();
      text = text.replace(/网友分享经验[：:]\s*/g, '').replace(/\n+/g, ' ').trim();
      info.reviewSpeed = text;
    }

    const acceptanceMatch = html.match(/<td>\s*平均录用比例\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    if (acceptanceMatch) {
      let text = acceptanceMatch[1].replace(/<[^>]+>/g, '\n').trim();
      text = text.replace(/网友分享经验[：:]\s*/g, '').replace(/\n+/g, ' ').trim();
      info.acceptanceRate = text;
    }
  }

  /**
   * 解析 LetPub HTML 页面
   */
  private parseLetpubHtml(html: string, originalQuery: string): JournalInfo | undefined {
    if (html.includes('没有找到') || html.includes('No results')) {
      return undefined;
    }

    const info: JournalInfo = { name: originalQuery };

    // 提取期刊名（第一个结果行）
    const nameMatch = html.match(/<td[^>]*>\s*<a[^>]*>([^<]{5,100})<\/a>\s*<\/td>/);
    if (nameMatch) {
      info.name = nameMatch[1].trim();
    }

    // 提取 ISSN
    const issnMatch = html.match(/(\d{4}-\d{3}[\dX])/);
    if (issnMatch) {
      info.issn = issnMatch[1];
    }

    // 提取影响因子
    const ifMatch = html.match(/影响因子[^>]*>([0-9.]+)/);
    if (!ifMatch) {
      const ifMatch2 = html.match(/Impact Factor[^>]*>\s*([0-9.]+)/i);
      if (ifMatch2) info.impactFactor = ifMatch2[1];
    } else {
      info.impactFactor = ifMatch[1];
    }

    if (!info.impactFactor) {
      const ifLoose = html.match(/>\s*(\d+\.\d+)\s*<\/td>/);
      if (ifLoose) {
        info.impactFactor = ifLoose[1];
      }
    }

    // 提取中科院分区
    const casPatterns = [
      /中科院[^>]*>[^<]*([一二三四]区)/,
      /CAS[^>]*>[^<]*([一二三四]区)/i,
      /(大类|小类)[^>]*>[^<]*([一二三四]区)/
    ];
    for (const p of casPatterns) {
      const m = html.match(p);
      if (m) {
        info.casRanking = m[m.length - 1];
        break;
      }
    }

    // 提取 JCR 分区 Q1~Q4
    const jcrMatch = html.match(/Q([1-4])/);
    if (jcrMatch) {
      info.jcrRanking = `Q${jcrMatch[1]}`;
    }

    // 提取预警信息
    if (html.includes('预警')) {
      info.warning = html.includes('正常') ? '正常' : '预警';
    }

    info.journalSource = 'letpub';
    return info;
  }

  clearCache(): void {
    this.cacheGeneration += 1;
    this.cache = new Map();
    this.inFlight.clear();
    this.scheduleSave();
  }
}
