/**
 * Citation metadata service (no vscode dependency; injectable fetch for unit tests).
 *
 * Primary source: OpenAlex (works lookup + references / cited-by / related).
 * Optional fallback/supplement: Semantic Scholar Graph API (only when a BYOK API key is configured).
 *
 * API keys are never logged or included in returned error strings.
 */

import type {
  CitationPaper,
  CitationSource,
  CitationWork
} from '../types/models';
import { DoiExtractor } from './doiExtractor';
import { normalizePmcId, normalizePmid } from './academicLinks';
import { extractKeywordsFromOpenAlex } from './keywordExtractor';
import {
  dedupeCitationWorks,
  rebuildAbstractFromInvertedIndex,
  sanitizeHttpsPdfUrl
} from './citationHelpers';
import { customFetch } from '../utils/fetch';

export type CitationFetchFailure = 'not-found' | 'rate-limited' | 'network' | 'timeout';
export type CitationRequestStatus = 'ok' | CitationFetchFailure;

export type FetchLike = (url: string, init?: any) => Promise<any>;

export interface CitationDirectionResult {
  status: CitationRequestStatus;
  items: CitationWork[];
  pagesFetched: number;
  truncated: boolean;
}

export interface CitationLookupResult {
  status: CitationRequestStatus;
  paper?: CitationPaper;
  references: CitationDirectionResult;
  citedBy: CitationDirectionResult;
  related: CitationDirectionResult;
  source?: CitationSource;
  error?: string;
}

export interface CitationServiceOptions {
  fetch?: FetchLike;
  openalexApiKey?: string;
  semanticScholarApiKey?: string;
  timeoutMs?: number;
  pageSize?: number;
  maxReferences?: number;
  maxCitedBy?: number;
  maxRelated?: number;
  maxPagesPerDirection?: number;
}

export interface CitationQuery {
  doi?: string;
  arxivId?: string;
  title?: string;
}

const OPENALEX_BASE = 'https://api.openalex.org';
const S2_BASE = 'https://api.semanticscholar.org/graph/v1';
const S2_RECOMMEND_BASE = 'https://api.semanticscholar.org/recommendations/v1';
const S2_PAPER_FIELDS = [
  'title',
  'year',
  'authors',
  'venue',
  'citationCount',
  'externalIds',
  'abstract',
  'isOpenAccess',
  'openAccessPdf',
  'journal',
  'publicationTypes'
].join(',');

interface RequestResult {
  status: CitationRequestStatus;
  data?: any;
  error?: string;
}

function emptyDirection(status: CitationRequestStatus): CitationDirectionResult {
  return { status, items: [], pagesFetched: 0, truncated: false };
}

function shortOpenAlexId(rawId: unknown): string | undefined {
  if (typeof rawId !== 'string' || !rawId.trim()) return undefined;
  const value = rawId.trim();
  const slash = value.lastIndexOf('/');
  return slash >= 0 ? value.slice(slash + 1) : value;
}

function safeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!/^https:\/\//i.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname || parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function extractArxivFromUrls(raw: any): string | undefined {
  const candidates: unknown[] = [
    raw?.ids?.arxiv,
    raw?.primary_location?.landing_page_url,
    raw?.best_oa_location?.landing_page_url,
    raw?.best_oa_location?.pdf_url,
    raw?.primary_location?.pdf_url
  ];
  if (Array.isArray(raw?.locations)) {
    for (const loc of raw.locations) {
      candidates.push(loc?.landing_page_url, loc?.pdf_url);
    }
  }
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    const id = DoiExtractor.extractExplicitArxivId(candidate);
    if (id) return id;
  }
  return undefined;
}

/** Pure mapper: OpenAlex work JSON -> CitationWork. */
export function parseOpenAlexWork(raw: any): CitationWork | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rawId = typeof raw.id === 'string' ? raw.id : '';
  if (!rawId && !raw.title && !raw.display_name) return undefined;
  const doi = DoiExtractor.normalizeDoi(typeof raw.doi === 'string' ? raw.doi : undefined);
  const arxivId = extractArxivFromUrls(raw);
  const authors: string[] = Array.isArray(raw.authorships)
    ? raw.authorships
      .map((a: any) => a?.author?.display_name)
      .filter((name: unknown): name is string => typeof name === 'string' && name.trim().length > 0)
    : [];

  // Only explicit PDF URLs are eligible. raw.open_access?.oa_url is often a
  // landing page (or publisher HTML error page), never treat it as a PDF link.
  // Priority: normalized arXiv PDF -> best_oa_location -> primary_location -> locations.
  const pdfCandidates: unknown[] = [
    arxivId ? `https://arxiv.org/pdf/${arxivId}` : undefined,
    raw.best_oa_location?.pdf_url,
    raw.primary_location?.pdf_url
  ];
  if (Array.isArray(raw.locations)) {
    for (const loc of raw.locations) pdfCandidates.push(loc?.pdf_url);
  }
  let pdfUrl: string | undefined;
  for (const candidate of pdfCandidates) {
    const safe = sanitizeHttpsPdfUrl(candidate);
    if (safe) { pdfUrl = safe; break; }
  }

  const biblio = raw.biblio && typeof raw.biblio === 'object' ? raw.biblio : {};
  const firstPage = typeof biblio.first_page === 'string' ? biblio.first_page : undefined;
  const lastPage = typeof biblio.last_page === 'string' ? biblio.last_page : undefined;
  const pages = firstPage && lastPage && firstPage !== lastPage
    ? `${firstPage}-${lastPage}`
    : firstPage || undefined;

  return {
    id: rawId || (doi ? `doi:${doi}` : `openalex:${raw.title || 'unknown'}`),
    source: 'openalex',
    title: typeof raw.title === 'string' ? raw.title : (typeof raw.display_name === 'string' ? raw.display_name : undefined),
    year: typeof raw.publication_year === 'number' && Number.isFinite(raw.publication_year) ? raw.publication_year : undefined,
    authors,
    venue: raw.primary_location?.source?.display_name || raw.host_venue?.display_name || undefined,
    citedByCount: typeof raw.cited_by_count === 'number' && Number.isFinite(raw.cited_by_count) ? raw.cited_by_count : undefined,
    doi,
    arxivId,
    abstract: rebuildAbstractFromInvertedIndex(raw.abstract_inverted_index),
    isRetracted: typeof raw.is_retracted === 'boolean' ? raw.is_retracted : undefined,
    isOpenAccess: typeof raw.open_access?.is_oa === 'boolean' ? raw.open_access.is_oa : undefined,
    pdfUrl,
    landingUrl: safeHttpsUrl(raw.primary_location?.landing_page_url) || (doi ? `https://doi.org/${doi}` : undefined),
    volume: typeof biblio.volume === 'string' ? biblio.volume : undefined,
    issue: typeof biblio.issue === 'string' ? biblio.issue : undefined,
    pages,
    publisher: raw.primary_location?.source?.host_organization_name || undefined
  };
}

export function parseOpenAlexPaper(raw: any): CitationPaper | undefined {
  const work = parseOpenAlexWork(raw);
  if (!work) return undefined;
  const keywords = extractKeywordsFromOpenAlex(raw?.keywords);
  return {
    title: work.title,
    year: work.year,
    authors: work.authors,
    venue: work.venue,
    doi: work.doi,
    arxivId: work.arxivId,
    citedByCount: work.citedByCount,
    isRetracted: typeof raw?.is_retracted === 'boolean' ? raw.is_retracted : undefined,
    isOpenAccess: work.isOpenAccess,
    pdfUrl: work.pdfUrl,
    landingUrl: work.landingUrl,
    abstract: work.abstract,
    source: 'openalex',
    openAlexId: shortOpenAlexId(raw?.id),
    pmid: normalizePmid(raw?.ids?.pmid),
    pmcId: normalizePmcId(raw?.ids?.pmcid),
    keywords: keywords?.length ? keywords : undefined
  };
}

/** Pure mapper: Semantic Scholar paper JSON -> CitationWork. */
export function parseSemanticScholarPaper(raw: any): CitationWork | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const paperId = typeof raw.paperId === 'string' ? raw.paperId : '';
  if (!paperId && !raw.title) return undefined;
  const external = raw.externalIds && typeof raw.externalIds === 'object' ? raw.externalIds : {};
  const doi = DoiExtractor.normalizeDoi(typeof external.DOI === 'string' ? external.DOI : undefined);
  const arxivId = typeof external.ArXiv === 'string' ? DoiExtractor.extractArxivId(`arxiv:${external.ArXiv}`) : undefined;
  const authors: string[] = Array.isArray(raw.authors)
    ? raw.authors
      .map((a: any) => a?.name)
      .filter((name: unknown): name is string => typeof name === 'string' && name.trim().length > 0)
    : [];
  const pdfUrl = sanitizeHttpsPdfUrl(raw.openAccessPdf?.url)
    || (arxivId ? sanitizeHttpsPdfUrl(`https://arxiv.org/pdf/${arxivId}`) : undefined);
  const venue = raw.venue || raw.journal?.name || undefined;
  return {
    id: paperId ? `s2:${paperId}` : `s2:${doi || raw.title}`,
    source: 'semantic-scholar',
    title: typeof raw.title === 'string' ? raw.title : undefined,
    year: typeof raw.year === 'number' && Number.isFinite(raw.year) ? raw.year : undefined,
    authors,
    venue,
    citedByCount: typeof raw.citationCount === 'number' && Number.isFinite(raw.citationCount) ? raw.citationCount : undefined,
    doi,
    arxivId,
    abstract: typeof raw.abstract === 'string' && raw.abstract.trim() ? raw.abstract.trim() : undefined,
    // Semantic Scholar does not expose OpenAlex's is_retracted field; keep unknown (undefined).
    isRetracted: undefined,
    isOpenAccess: typeof raw.isOpenAccess === 'boolean' ? raw.isOpenAccess : undefined,
    pdfUrl,
    landingUrl: paperId ? `https://www.semanticscholar.org/paper/${paperId}` : undefined,
    publisher: undefined
  };
}

export class CitationService {
  private readonly fetchImpl: FetchLike;
  private readonly openalexApiKey: string;
  private readonly semanticScholarApiKey: string;
  private readonly timeoutMs: number;
  private readonly pageSize: number;
  private readonly maxReferences: number;
  private readonly maxCitedBy: number;
  private readonly maxRelated: number;
  private readonly maxPagesPerDirection: number;

  constructor(options: CitationServiceOptions = {}) {
    this.fetchImpl = options.fetch || ((url, init) => customFetch(url, init) as any);
    this.openalexApiKey = (options.openalexApiKey || '').trim();
    this.semanticScholarApiKey = (options.semanticScholarApiKey || '').trim();
    this.timeoutMs = options.timeoutMs ?? 12000;
    this.pageSize = Math.max(1, Math.min(200, options.pageSize ?? 50));
    this.maxReferences = Math.max(0, options.maxReferences ?? 200);
    this.maxCitedBy = Math.max(0, options.maxCitedBy ?? 200);
    this.maxRelated = Math.max(0, options.maxRelated ?? 100);
    this.maxPagesPerDirection = Math.max(1, options.maxPagesPerDirection ?? 4);
  }

  private sanitizeErrorText(input: unknown): string {
    let text = input instanceof Error ? input.message : String(input ?? 'Request failed');
    for (const secret of [this.openalexApiKey, this.semanticScholarApiKey]) {
      if (secret && secret.length >= 3) text = text.split(secret).join('[REDACTED]');
    }
    text = text.replace(
      /([?&](?:api[-_]?key|apikey|key|token|secret)=)[^&\s"'<>]+/gi,
      '$1[REDACTED]'
    );
    return text;
  }

  private openAlexUrl(path: string, params?: Record<string, string | number | undefined>): string {
    const url = new URL(path.startsWith('http') ? path : `${OPENALEX_BASE}${path.startsWith('/') ? '' : '/'}${path}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
      }
    }
    if (this.openalexApiKey) url.searchParams.set('api_key', this.openalexApiKey);
    // Keep filter syntax readable (colon / pipe are valid raw in query strings).
    return url.toString().replace(/%7C/gi, '|').replace(/%3A/gi, ':');
  }

  private async requestJson(url: string, headers?: Record<string, string>): Promise<RequestResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const resp = await this.fetchImpl(url, {
        headers,
        signal: controller.signal,
        sensitive: true
      });
      const status = typeof resp?.status === 'number' ? resp.status : 0;
      if (status === 404) return { status: 'not-found' };
      if (status === 429) return { status: 'rate-limited' };
      if (!resp?.ok) {
        return { status: 'network', error: this.sanitizeErrorText(`HTTP ${status || 'error'}`) };
      }
      try {
        const data = await resp.json();
        return { status: 'ok', data };
      } catch (err) {
        return { status: 'network', error: this.sanitizeErrorText(err) };
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || controller.signal.aborted) {
        return { status: 'timeout', error: 'Request timed out' };
      }
      return { status: 'network', error: this.sanitizeErrorText(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  private async lookupOpenAlexWork(query: CitationQuery): Promise<RequestResult> {
    const doi = DoiExtractor.normalizeDoi(query.doi);
    if (doi) {
      const url = this.openAlexUrl(`/works/https://doi.org/${encodeURIComponent(doi)}`);
      return this.requestJson(url);
    }
    const arxivId = query.arxivId?.trim();
    if (arxivId) {
      const bareArxiv = arxivId.replace(/^arxiv\s*:\s*/i, '').replace(/v\d+$/i, '');
      const arxivDoi = `10.48550/arXiv.${bareArxiv}`;
      const doiResult = await this.requestJson(
        this.openAlexUrl(`/works/https://doi.org/${encodeURIComponent(arxivDoi)}`)
      );
      if (doiResult.status === 'ok') return doiResult;
      if (doiResult.status === 'rate-limited' || doiResult.status === 'timeout') return doiResult;
      const searchUrl = this.openAlexUrl('/works', { search: arxivId, 'per-page': 1 });
      const searchResult = await this.requestJson(searchUrl);
      if (searchResult.status !== 'ok') {
        return doiResult.status === 'network' ? doiResult : searchResult;
      }
      const first = Array.isArray(searchResult.data?.results) ? searchResult.data.results[0] : undefined;
      return first ? { status: 'ok', data: first } : { status: 'not-found' };
    }
    if (query.title && query.title.trim()) {
      const url = this.openAlexUrl('/works', { search: query.title.trim(), 'per-page': 1 });
      const result = await this.requestJson(url);
      if (result.status !== 'ok') return result;
      const first = Array.isArray(result.data?.results) ? result.data.results[0] : undefined;
      return first ? { status: 'ok', data: first } : { status: 'not-found' };
    }
    return { status: 'not-found', error: 'No DOI, arXiv ID, or title provided' };
  }

  private async fetchOpenAlexWorksByIds(
    ids: string[],
    maxItems: number
  ): Promise<CitationDirectionResult> {
    const uniqueIds = [...new Set(ids.map((id) => shortOpenAlexId(id) || '').filter(Boolean))];
    if (uniqueIds.length === 0 || maxItems === 0) {
      return emptyDirection('ok');
    }
    const limited = uniqueIds.slice(0, maxItems);
    const truncated = uniqueIds.length > limited.length;
    const items: CitationWork[] = [];
    let pagesFetched = 0;
    const batchSize = Math.max(1, Math.min(this.pageSize, 50));

    for (let i = 0; i < limited.length; i += batchSize) {
      const batch = limited.slice(i, i + batchSize);
      const url = this.openAlexUrl('/works', {
        filter: `openalex_id:${batch.join('|')}`,
        'per-page': batch.length
      });
      const result = await this.requestJson(url);
      pagesFetched += 1;
      if (result.status !== 'ok') {
        return { status: result.status, items: dedupeCitationWorks(items), pagesFetched, truncated };
      }
      const results = Array.isArray(result.data?.results) ? result.data.results : [];
      for (const raw of results) {
        const parsed = parseOpenAlexWork(raw);
        if (parsed) items.push(parsed);
      }
    }
    return { status: 'ok', items: dedupeCitationWorks(items), pagesFetched, truncated };
  }

  private async fetchOpenAlexWorksByFilter(
    filter: string,
    maxItems: number
  ): Promise<CitationDirectionResult> {
    if (maxItems === 0) return emptyDirection('ok');
    const items: CitationWork[] = [];
    let pagesFetched = 0;
    let truncated = false;
    // Keep perPage fixed across pages so 1-indexed page numbers never overlap or skip items.
    const perPage = Math.max(1, Math.min(this.pageSize, maxItems));
    for (let page = 1; page <= this.maxPagesPerDirection; page++) {
      if (items.length >= maxItems) { truncated = true; break; }
      const url = this.openAlexUrl('/works', {
        filter,
        'per-page': perPage,
        page
      });
      const result = await this.requestJson(url);
      pagesFetched += 1;
      if (result.status !== 'ok') {
        return { status: result.status, items: dedupeCitationWorks(items), pagesFetched, truncated };
      }
      const results = Array.isArray(result.data?.results) ? result.data.results : [];
      for (const raw of results) {
        const parsed = parseOpenAlexWork(raw);
        if (parsed) items.push(parsed);
      }
      const metaCount = result.data?.meta?.count;
      const reachedEndByMeta = typeof metaCount === 'number' && page * perPage >= metaCount;
      if (results.length < perPage || reachedEndByMeta) {
        if (items.length > maxItems) truncated = true;
        break;
      }
      if (items.length >= maxItems) {
        truncated = typeof metaCount === 'number' ? metaCount > maxItems : true;
        break;
      }
      if (page === this.maxPagesPerDirection) truncated = true;
    }
    if (items.length > maxItems) {
      items.length = maxItems;
      truncated = true;
    }
    return { status: 'ok', items: dedupeCitationWorks(items), pagesFetched, truncated };
  }

  private async fetchOpenAlexDirections(rawWork: any): Promise<{
    references: CitationDirectionResult;
    citedBy: CitationDirectionResult;
    related: CitationDirectionResult;
  }> {
    const openAlexId = shortOpenAlexId(rawWork?.id);
    const referencedIds: string[] = Array.isArray(rawWork?.referenced_works)
      ? rawWork.referenced_works.filter((id: unknown): id is string => typeof id === 'string')
      : [];
    const relatedIds: string[] = Array.isArray(rawWork?.related_works)
      ? rawWork.related_works.filter((id: unknown): id is string => typeof id === 'string')
      : [];

    const [references, citedBy, related] = await Promise.all([
      this.fetchOpenAlexWorksByIds(referencedIds, this.maxReferences),
      openAlexId
        ? this.fetchOpenAlexWorksByFilter(`cites:${openAlexId}`, this.maxCitedBy)
        : Promise.resolve(emptyDirection('ok')),
      this.fetchOpenAlexWorksByIds(relatedIds, this.maxRelated)
    ]);
    return { references, citedBy, related };
  }

  private async lookupSemanticScholar(query: CitationQuery): Promise<RequestResult & { paperId?: string }> {
    if (!this.semanticScholarApiKey) return { status: 'not-found' };
    const doi = DoiExtractor.normalizeDoi(query.doi);
    const arxivBase = query.arxivId?.trim().replace(/^arxiv\s*:\s*/i, '').replace(/v\d+$/i, '');
    let identifier = '';
    if (doi) identifier = `DOI:${encodeURIComponent(doi)}`;
    else if (arxivBase) identifier = `ARXIV:${encodeURIComponent(arxivBase)}`;
    else if (query.title?.trim()) identifier = `search:${query.title.trim()}`;
    if (!identifier) return { status: 'not-found' };

    const path = identifier.startsWith('search:')
      ? `${S2_BASE}/paper/search?query=${encodeURIComponent(identifier.slice(7))}&fields=${S2_PAPER_FIELDS}&limit=1`
      : `${S2_BASE}/paper/${identifier}?fields=${S2_PAPER_FIELDS}`;
    const result = await this.requestJson(path, { 'x-api-key': this.semanticScholarApiKey });
    if (result.status !== 'ok') return result;
    if (identifier.startsWith('search:')) {
      const first = Array.isArray(result.data?.data) ? result.data.data[0] : undefined;
      if (!first) return { status: 'not-found' };
      return { status: 'ok', data: first, paperId: first.paperId };
    }
    return { status: 'ok', data: result.data, paperId: result.data?.paperId };
  }

  private async fetchSemanticScholarDirection(
    paperId: string,
    direction: 'references' | 'citedBy' | 'related',
    maxItems: number
  ): Promise<CitationDirectionResult> {
    if (!paperId || maxItems === 0) return emptyDirection('ok');
    const items: CitationWork[] = [];
    let pagesFetched = 0;
    let truncated = false;

    if (direction === 'related') {
      const limit = Math.min(this.pageSize, maxItems);
      const url = `${S2_RECOMMEND_BASE}/papers/forpaper/${encodeURIComponent(paperId)}?fields=${S2_PAPER_FIELDS}&limit=${limit}`;
      const result = await this.requestJson(url, { 'x-api-key': this.semanticScholarApiKey });
      pagesFetched = 1;
      if (result.status !== 'ok') return { status: result.status, items: [], pagesFetched, truncated };
      const list = Array.isArray(result.data?.recommendedPapers) ? result.data.recommendedPapers : [];
      for (const raw of list) {
        const parsed = parseSemanticScholarPaper(raw);
        if (parsed) items.push(parsed);
      }
      return { status: 'ok', items: dedupeCitationWorks(items).slice(0, maxItems), pagesFetched, truncated: list.length > maxItems };
    }

    const endpoint = direction === 'references' ? 'references' : 'citations';
    const nestedKey = direction === 'references' ? 'citedPaper' : 'citingPaper';
    let offset = 0;
    for (let page = 0; page < this.maxPagesPerDirection; page++) {
      const remaining = maxItems - items.length;
      if (remaining <= 0) { truncated = true; break; }
      const limit = Math.max(1, Math.min(this.pageSize, remaining));
      const url = `${S2_BASE}/paper/${encodeURIComponent(paperId)}/${endpoint}?fields=${S2_PAPER_FIELDS}&limit=${limit}&offset=${offset}`;
      const result = await this.requestJson(url, { 'x-api-key': this.semanticScholarApiKey });
      pagesFetched += 1;
      if (result.status !== 'ok') {
        return { status: result.status, items: dedupeCitationWorks(items), pagesFetched, truncated };
      }
      const list = Array.isArray(result.data?.data) ? result.data.data : [];
      offset += list.length;
      for (const row of list) {
        const parsed = parseSemanticScholarPaper(row?.[nestedKey]);
        if (parsed) items.push(parsed);
      }
      if (list.length < limit) break;
      if (items.length >= maxItems || page === this.maxPagesPerDirection - 1) {
        truncated = true;
        break;
      }
    }
    return { status: 'ok', items: dedupeCitationWorks(items).slice(0, maxItems), pagesFetched, truncated };
  }

  private async fetchSemanticScholarDirections(paperId: string): Promise<{
    references: CitationDirectionResult;
    citedBy: CitationDirectionResult;
    related: CitationDirectionResult;
  }> {
    const [references, citedBy, related] = await Promise.all([
      this.fetchSemanticScholarDirection(paperId, 'references', this.maxReferences),
      this.fetchSemanticScholarDirection(paperId, 'citedBy', this.maxCitedBy),
      this.fetchSemanticScholarDirection(paperId, 'related', this.maxRelated)
    ]);
    return { references, citedBy, related };
  }

  /** Look up current paper + references / cited-by / related lists. */
  async lookupPaper(query: CitationQuery): Promise<CitationLookupResult> {
    const openAlex = await this.lookupOpenAlexWork(query);
    if (openAlex.status === 'ok' && openAlex.data) {
      const paper = parseOpenAlexPaper(openAlex.data);
      if (paper) {
        let directions = await this.fetchOpenAlexDirections(openAlex.data);
        const hasFailedDirection =
          directions.references.status !== 'ok'
          || directions.citedBy.status !== 'ok'
          || directions.related.status !== 'ok';
        if (hasFailedDirection && this.semanticScholarApiKey) {
          const s2 = await this.lookupSemanticScholar(query);
          if (s2.status === 'ok' && s2.paperId) {
            const s2Directions = await this.fetchSemanticScholarDirections(s2.paperId);
            directions = {
              references: directions.references.status === 'ok' ? directions.references : s2Directions.references,
              citedBy: directions.citedBy.status === 'ok' ? directions.citedBy : s2Directions.citedBy,
              related: directions.related.status === 'ok' ? directions.related : s2Directions.related
            };
          }
        }
        return {
          status: 'ok',
          paper,
          ...directions,
          source: 'openalex'
        };
      }
    }

    // Primary OpenAlex lookup failed or returned no work: optional Semantic Scholar fallback.
    if (this.semanticScholarApiKey) {
      const s2 = await this.lookupSemanticScholar(query);
      if (s2.status === 'ok' && s2.data && s2.paperId) {
        const work = parseSemanticScholarPaper(s2.data);
        if (work) {
          const directions = await this.fetchSemanticScholarDirections(s2.paperId);
          const paper: CitationPaper = {
            title: work.title,
            year: work.year,
            authors: work.authors,
            venue: work.venue,
            doi: work.doi,
            arxivId: work.arxivId,
            citedByCount: work.citedByCount,
            // Unknown from Semantic Scholar: never report as "not retracted".
            isRetracted: undefined,
            isOpenAccess: work.isOpenAccess,
            pdfUrl: work.pdfUrl,
            landingUrl: work.landingUrl,
            abstract: work.abstract,
            source: 'semantic-scholar'
          };
          return {
            status: 'ok',
            paper,
            ...directions,
            source: 'semantic-scholar'
          };
        }
      }
      if (openAlex.status === 'not-found' && s2.status !== 'ok' && s2.status !== 'not-found') {
        // Primary was not found and fallback failed due to network/rate limit: surface failure, not false "not found".
        return {
          status: s2.status,
          references: emptyDirection(s2.status),
          citedBy: emptyDirection(s2.status),
          related: emptyDirection(s2.status),
          error: s2.error
        };
      }
    }

    const failureStatus: CitationFetchFailure = openAlex.status === 'ok' ? 'not-found' : openAlex.status;
    return {
      status: failureStatus,
      references: emptyDirection(failureStatus),
      citedBy: emptyDirection(failureStatus),
      related: emptyDirection(failureStatus),
      error: openAlex.error
    };
  }
}
