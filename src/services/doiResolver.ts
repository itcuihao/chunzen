import { customFetch } from '../utils/fetch';
import { DoiExtractor } from './doiExtractor';
import { normalizeOpenAlexId, normalizePmcId, normalizePmid } from './academicLinks';
import { extractKeywordsFromOpenAlex } from './keywordExtractor';

export interface DoiMetadata {
  issn?: string;
  eissn?: string;
  journalName?: string;
  publishYear?: string;
  firstAuthor?: string;
  firstAuthorAffiliation?: string;
  lastAuthor?: string;
  lastAuthorAffiliation?: string;
  paperSource?: 'crossref' | 'openalex';
  citedByCount?: number;
  publisher?: string;
  isOpenAccess?: boolean;
  openAccessUrl?: string;
  pmid?: string;
  pmcId?: string;
  openAlexId?: string;
  keywords?: string[];
}

// 论文级数据只能按 DOI 关联，同刊文章共享 ISSN 和期刊名。
const recentMetaByKey = new Map<string, DoiMetadata>();
const RECENT_META_LIMIT = 50;

function rememberPaperMeta(meta: DoiMetadata, doi: string): void {
  const key = DoiExtractor.normalizeDoi(doi)?.toLowerCase();
  if (!key) return;
  recentMetaByKey.delete(key);
  recentMetaByKey.set(key, meta);
  while (recentMetaByKey.size > RECENT_META_LIMIT) {
    const oldest = recentMetaByKey.keys().next().value;
    if (oldest === undefined) break;
    recentMetaByKey.delete(oldest);
  }
}

export function lookupRecentDoiMetadata(query: string): DoiMetadata | undefined {
  const key = DoiExtractor.normalizeDoi(query)?.toLowerCase();
  if (!key) return undefined;
  const direct = recentMetaByKey.get(key);
  if (direct) return { ...direct };
  return undefined;
}

/** 仅供测试重置模块级关联缓存 */
export function clearRecentDoiMetadata(): void {
  recentMetaByKey.clear();
}

/**
 * DOI 元数据解析器
 * 使用 CrossRef API 和 OpenAlex API 将 DOI 解析为期刊 ISSN 和名称，以及论文发布年份、作者及机构等元数据
 */
export class DoiResolver {
  /** 纯函数：从 CrossRef works.message 提取期刊/论文元数据 */
  static parseCrossRefMessage(msg: any): DoiMetadata {
    if (!msg || typeof msg !== 'object') return {};
    const journalNames = msg['container-title'] || [];
    const issns = msg['ISSN'] || [];
    const res: DoiMetadata = {
      issn: issns[0],
      eissn: issns[1],
      journalName: journalNames[0],
      paperSource: 'crossref'
    };
    if (typeof msg['is-referenced-by-count'] === 'number') {
      res.citedByCount = msg['is-referenced-by-count'];
    }
    if (typeof msg['publisher'] === 'string' && msg['publisher'].trim()) {
      res.publisher = msg['publisher'].trim();
    }
    const publishedPrint = msg['published-print'] || {};
    const publishedOnline = msg['published-online'] || {};
    const created = msg['created'] || {};
    const printYear = publishedPrint['date-parts']?.[0]?.[0];
    const onlineYear = publishedOnline['date-parts']?.[0]?.[0];
    const createdYear = created['date-parts']?.[0]?.[0];
    const year = printYear || onlineYear || createdYear;
    if (year) res.publishYear = String(year);
    const authors = msg['author'] || [];
    if (authors.length > 0) {
      const formatAuthor = (a: any): string | undefined => {
        if (!a || typeof a !== 'object') return undefined;
        const full = `${a.given || ''} ${a.family || ''}`.trim();
        if (full) return full;
        if (typeof a.name === 'string' && a.name.trim()) return a.name.trim();
        return undefined;
      };
      const first = authors[0];
      res.firstAuthor = formatAuthor(first);
      if (first && Array.isArray(first.affiliation) && first.affiliation.length > 0) {
        res.firstAuthorAffiliation = first.affiliation[0]?.name;
      }
      const last = authors[authors.length - 1];
      res.lastAuthor = formatAuthor(last);
      if (last && Array.isArray(last.affiliation) && last.affiliation.length > 0) {
        res.lastAuthorAffiliation = last.affiliation[0]?.name;
      }
    }
    return res;
  }

  /** 纯函数：从 OpenAlex work 数据提取期刊/论文元数据 */
  static parseOpenAlexWork(data: any): DoiMetadata {
    if (!data || typeof data !== 'object') return {};
    const res: DoiMetadata = { paperSource: 'openalex' };
    const source = data.primary_location?.source;
    if (source) {
      const issns = Array.isArray(source.issn) ? source.issn.filter((v: unknown): v is string => typeof v === 'string') : [];
      res.issn = source.issn_l || issns[0];
      const altIssn = issns.find((v: string) => v !== res.issn);
      if (altIssn) res.eissn = altIssn;
      res.journalName = source.display_name;
      if (typeof source.host_organization_name === 'string' && source.host_organization_name.trim()) {
        res.publisher = source.host_organization_name.trim();
      }
    }
    const pmid = normalizePmid(data.ids?.pmid);
    if (pmid) res.pmid = pmid;
    const pmcId = normalizePmcId(data.ids?.pmcid);
    if (pmcId) res.pmcId = pmcId;
    const openAlexId = normalizeOpenAlexId(data.ids?.openalex || data.id);
    if (openAlexId) res.openAlexId = openAlexId;
    const keywords = extractKeywordsFromOpenAlex(data.keywords);
    if (keywords.length) res.keywords = keywords;
    if (typeof data.cited_by_count === 'number') {
      res.citedByCount = data.cited_by_count;
    }
    if (data.open_access && typeof data.open_access === 'object') {
      if (typeof data.open_access.is_oa === 'boolean') {
        res.isOpenAccess = data.open_access.is_oa;
      }
      if (typeof data.open_access.oa_url === 'string' && data.open_access.oa_url.trim()) {
        res.openAccessUrl = data.open_access.oa_url.trim();
      }
    }
    if (data.publication_year) res.publishYear = String(data.publication_year);
    const authorships = data.authorships || [];
    if (authorships.length > 0) {
      const first = authorships.find((a: any) => a.author_position === 'first') || authorships[0];
      const last = authorships.find((a: any) => a.author_position === 'last') || authorships[authorships.length - 1];
      if (first?.author?.display_name) {
        res.firstAuthor = first.author.display_name;
        if (Array.isArray(first.institutions) && first.institutions.length > 0) {
          res.firstAuthorAffiliation = first.institutions[0]?.display_name;
        } else if (first.raw_affiliation_string) {
          res.firstAuthorAffiliation = first.raw_affiliation_string;
        }
      }
      if (last?.author?.display_name) {
        res.lastAuthor = last.author.display_name;
        if (Array.isArray(last.institutions) && last.institutions.length > 0) {
          res.lastAuthorAffiliation = last.institutions[0]?.display_name;
        } else if (last.raw_affiliation_string) {
          res.lastAuthorAffiliation = last.raw_affiliation_string;
        }
      }
    }
    return res;
  }

  /**
   * 将 DOI 解析为期刊和论文元数据
   */
  static async resolveDoi(doi: string): Promise<DoiMetadata> {
    const cleanedDoi = DoiExtractor.normalizeDoi(doi) || doi.trim();
    if (!cleanedDoi) return {};

    let crossrefInfo: DoiMetadata | undefined;
    try {
      console.log(`[ChunZen] 尝试通过 CrossRef 解析 DOI: ${cleanedDoi}`);
      const info = await this.fetchFromCrossRef(cleanedDoi);
      if (info.issn || info.journalName || info.firstAuthor) {
        crossrefInfo = info;
      }
    } catch (err) {
      console.warn(`[ChunZen] CrossRef 解析失败, 尝试备用接口 OpenAlex:`, err);
    }

    if (crossrefInfo) {
      // Best-effort OpenAlex enrichment for fields CrossRef lacks (keywords, PMID/PMCID, OpenAlex ID, OA)
      try {
        const oaInfo = await this.fetchFromOpenAlex(cleanedDoi, 3500);
        const enriched: DoiMetadata = {
          ...oaInfo,
          ...Object.fromEntries(Object.entries(crossrefInfo).filter(([, value]) => value != null && value !== ''))
        };
        rememberPaperMeta(enriched, cleanedDoi);
        return enriched;
      } catch {
        rememberPaperMeta(crossrefInfo, cleanedDoi);
        return crossrefInfo;
      }
    }

    try {
      console.log(`[ChunZen] 尝试通过 OpenAlex 解析 DOI: ${cleanedDoi}`);
      const info = await this.fetchFromOpenAlex(cleanedDoi);
      if (info.issn || info.journalName || info.firstAuthor || info.pmid || info.pmcId || info.openAlexId || info.keywords?.length) {
        rememberPaperMeta(info, cleanedDoi);
        return info;
      }
    } catch (err) {
      console.warn(`[ChunZen] OpenAlex 解析失败:`, err);
    }

    return {};
  }

  private static async fetchFromCrossRef(doi: string): Promise<DoiMetadata> {
    const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
    const resp = await customFetch(url, {
      headers: {
        'User-Agent': 'ChunZenAcademicReader/1.0'
      },
      signal: AbortSignal.timeout(5000)
    });

    if (!resp.ok) {
      throw new Error(`CrossRef response error: ${resp.status}`);
    }

    const data = (await resp.json()) as any;
    if (data.status === 'ok' && data.message) {
      return this.parseCrossRefMessage(data.message);
    }

    return {};
  }

  private static async fetchFromOpenAlex(doi: string, timeoutMs = 5000): Promise<DoiMetadata> {
    const url = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`;
    const resp = await customFetch(url, {
      headers: {
        'User-Agent': 'ChunZenAcademicReader/1.0'
      },
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!resp.ok) {
      throw new Error(`OpenAlex response error: ${resp.status}`);
    }

    const data = (await resp.json()) as any;
    return this.parseOpenAlexWork(data);
  }
}
