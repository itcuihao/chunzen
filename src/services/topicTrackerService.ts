/**
 * Topic Tracker & dual-source literature search service (no vscode dependency).
 *
 * Primary sources: OpenAlex + arXiv (concurrent, zero mandatory API key).
 * Optional supplement: Semantic Scholar Graph API (ONLY when a BYOK API key is provided,
 * avoiding unauthenticated shared 429 rate limits).
 */

import type {
  TopicPaper,
  TopicPaperSource,
  TopicSearchFilters,
  TopicSearchSort
} from '../types/models';
import {
  rebuildAbstractFromInvertedIndex,
  sanitizeHttpsPdfUrl
} from './citationHelpers';
import {
  buildNeutralPubPeerUrl,
  normalizeRetractionDoi,
  type RetractionWatchService
} from './retractionWatchService';
import { customFetch } from '../utils/fetch';

export type FetchLike = (url: string, init?: any) => Promise<any>;

export interface TopicSourceStatus {
  source: TopicPaperSource;
  status: 'ok' | 'skipped' | 'rate-limited' | 'network' | 'timeout';
  count: number;
}

export interface TopicSearchResult {
  query: string;
  sort: TopicSearchSort;
  papers: TopicPaper[];
  sources: TopicSourceStatus[];
}

export interface TopicTrackerOptions {
  fetch?: FetchLike;
  openalexApiKey?: string;
  semanticScholarApiKey?: string;
  retractionWatch?: RetractionWatchService;
  timeoutMs?: number;
  limitPerSource?: number;
}

const OPENALEX_SEARCH_URL = 'https://api.openalex.org/works';
const ARXIV_SEARCH_URL = 'https://export.arxiv.org/api/query';
const S2_PAPER_URL = 'https://api.semanticscholar.org/graph/v1/paper';
const S2_FIELDS = 'title,year,publicationDate,authors,venue,citationCount,externalIds,abstract,openAccessPdf,url';

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' '
};

/**
 * Clean academic abstracts from OpenAlex JATS/HTML fragments and arXiv Atom feeds.
 */
export function cleanAcademicAbstract(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  let cleaned = raw
    .replace(/<\/?[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/gi, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m)
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();

  cleaned = cleaned.replace(/^(?:abstract|summary)\s*[:.—–-]?\s+/i, '').trim();
  return cleaned || undefined;
}

/**
 * Strictly extract an arXiv identifier only from explicit arXiv URLs/prefixes
 * or standalone `YYMM.NNNNN` strings (never matching digits inside unrelated URLs).
 */
export function normalizeArxivId(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const urlMatch = /^(?:https?:\/\/)?(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?(?:[?#].*)?$/i.exec(trimmed);
  if (urlMatch) return urlMatch[1];
  const prefixMatch = /^arxiv:\s*(\d{4}\.\d{4,5})(?:v\d+)?$/i.exec(trimmed);
  if (prefixMatch) return prefixMatch[1];
  const bareMatch = /^(\d{4}\.\d{4,5})(?:v\d+)?$/i.exec(trimmed);
  if (bareMatch) return bareMatch[1];
  return undefined;
}

function normalizeTitleKey(title: string | undefined): string | undefined {
  if (!title) return undefined;
  const norm = title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
  return norm.length >= 6 ? norm : undefined;
}

function safeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed.replace(/^http:\/\//i, 'https://'));
    if (!parsed.hostname || parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function decodeXmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/gi, (m) => HTML_ENTITIES[m.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlTag(block: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = re.exec(block);
  return match ? decodeXmlText(match[1]) : undefined;
}

/** Parse arXiv Atom XML entries into normalized TopicPaper objects. */
export function parseArxivAtomFeed(xml: string): TopicPaper[] {
  if (!xml || typeof xml !== 'string') return [];
  const entries = xml.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) || [];
  const papers: TopicPaper[] = [];

  for (const entry of entries) {
    const rawId = extractXmlTag(entry, 'id');
    const title = extractXmlTag(entry, 'title');
    if (!title) continue;

    const arxivId = normalizeArxivId(rawId);
    const publishedDate = extractXmlTag(entry, 'published')?.slice(0, 10);
    const yearMatch = publishedDate?.match(/^(\d{4})/);
    const year = yearMatch ? Number(yearMatch[1]) : undefined;

    const authorMatches = entry.match(/<author\b[^>]*>[\s\S]*?<\/author>/gi) || [];
    const authors = authorMatches
      .map((a) => extractXmlTag(a, 'name'))
      .filter((name): name is string => Boolean(name));

    const rawDoi = extractXmlTag(entry, 'arxiv:doi') || extractXmlTag(entry, 'doi');
    const doi = normalizeRetractionDoi(rawDoi);

    const summary = cleanAcademicAbstract(extractXmlTag(entry, 'summary'));
    const pdfMatch = entry.match(/<link[^>]*title=["']pdf["'][^>]*href=["']([^"']+)["']/i)
      || entry.match(/<link[^>]*href=["']([^"']+)["'][^>]*type=["']application\/pdf["']/i);
    const pdfUrl = sanitizeHttpsPdfUrl(pdfMatch?.[1]?.replace(/^http:\/\//i, 'https://'));

    papers.push({
      id: arxivId ? `arxiv:${arxivId}` : `arxiv:${title.slice(0, 40)}`,
      sources: ['arxiv'],
      title,
      authors,
      venue: 'arXiv',
      year,
      publishedDate,
      doi,
      arxivId,
      url: arxivId ? `https://arxiv.org/abs/${arxivId}` : safeHttpsUrl(rawId),
      openAccessPdfUrl: pdfUrl || (arxivId ? `https://arxiv.org/pdf/${arxivId}.pdf` : undefined),
      abstract: summary,
      retractionStatus: 'unknown',
      pubPeerUrl: buildNeutralPubPeerUrl({ doi, title })
    });
  }

  return papers;
}

function parseOpenAlexWorks(data: any): TopicPaper[] {
  const results = Array.isArray(data?.results) ? data.results : [];
  const papers: TopicPaper[] = [];

  for (const raw of results) {
    const title = typeof raw?.display_name === 'string' ? raw.display_name.trim()
      : (typeof raw?.title === 'string' ? raw.title.trim() : '');
    if (!title) continue;

    const rawId = typeof raw?.id === 'string' ? raw.id.trim() : '';
    const shortId = rawId.includes('/') ? rawId.slice(rawId.lastIndexOf('/') + 1) : rawId;
    const doi = normalizeRetractionDoi(raw?.doi || raw?.ids?.doi);
    const pmcId = String(raw?.ids?.pmcid ?? '').match(/(?:^|\/)(PMC\d+)\/?$/i)?.[1].toUpperCase();
    const arxivId = normalizeArxivId(raw?.ids?.arxiv)
      || normalizeArxivId(doi?.match(/^10\.48550\/arxiv\.(.+)$/)?.[1])
      || normalizeArxivId(raw?.primary_location?.landing_page_url)
      || normalizeArxivId(raw?.best_oa_location?.landing_page_url);

    const authors = Array.isArray(raw?.authorships)
      ? raw.authorships
          .map((a: any) => (typeof a?.author?.display_name === 'string' ? a.author.display_name.trim() : ''))
          .filter(Boolean)
          .slice(0, 8)
      : [];

    const venue = typeof raw?.primary_location?.source?.display_name === 'string'
      ? raw.primary_location.source.display_name.trim()
      : undefined;
    const publishedDate = typeof raw?.publication_date === 'string' ? raw.publication_date.slice(0, 10) : undefined;
    const year = typeof raw?.publication_year === 'number' ? raw.publication_year : undefined;
    const citedByCount = typeof raw?.cited_by_count === 'number' ? raw.cited_by_count : undefined;
    const abstract = cleanAcademicAbstract(rebuildAbstractFromInvertedIndex(raw?.abstract_inverted_index));
    const oaPdf = sanitizeHttpsPdfUrl(raw?.best_oa_location?.pdf_url || raw?.primary_location?.pdf_url);
    const landingUrl = safeHttpsUrl(raw?.primary_location?.landing_page_url || (doi ? `https://doi.org/${doi}` : raw?.id));

    papers.push({
      id: shortId ? `oa:${shortId}` : `oa:${title.slice(0, 40)}`,
      sources: ['openalex'],
      title,
      authors,
      venue,
      year,
      publishedDate,
      citedByCount,
      doi,
      arxivId,
      pmcId,
      url: landingUrl,
      openAccessPdfUrl: oaPdf,
      abstract,
      retractionStatus: raw.is_retracted === true ? 'retracted' : 'unknown',
      pubPeerUrl: buildNeutralPubPeerUrl({ doi, title })
    });
  }

  return papers;
}

function parseSemanticScholarWorks(data: any): TopicPaper[] {
  const results = Array.isArray(data?.data) ? data.data : [];
  const papers: TopicPaper[] = [];

  for (const raw of results) {
    const title = typeof raw?.title === 'string' ? raw.title.trim() : '';
    if (!title) continue;

    const doi = normalizeRetractionDoi(raw?.externalIds?.DOI);
    const arxivId = normalizeArxivId(raw?.externalIds?.ArXiv);
    const authors = Array.isArray(raw?.authors)
      ? raw.authors.map((a: any) => (typeof a?.name === 'string' ? a.name.trim() : '')).filter(Boolean).slice(0, 8)
      : [];
    const publishedDate = typeof raw?.publicationDate === 'string' ? raw.publicationDate.slice(0, 10) : undefined;
    const year = typeof raw?.year === 'number' ? raw.year : undefined;
    const citedByCount = typeof raw?.citationCount === 'number' ? raw.citationCount : undefined;
    const abstract = cleanAcademicAbstract(typeof raw?.abstract === 'string' ? raw.abstract : undefined);
    const oaPdf = sanitizeHttpsPdfUrl(raw?.openAccessPdf?.url);

    papers.push({
      id: typeof raw?.paperId === 'string' ? `s2:${raw.paperId}` : `s2:${title.slice(0, 40)}`,
      sources: ['semantic-scholar'],
      title,
      authors,
      venue: typeof raw?.venue === 'string' && raw.venue.trim() ? raw.venue.trim() : undefined,
      year,
      publishedDate,
      citedByCount,
      doi,
      arxivId,
      url: safeHttpsUrl(raw?.url || (doi ? `https://doi.org/${doi}` : undefined)),
      openAccessPdfUrl: oaPdf,
      abstract,
      retractionStatus: 'unknown',
      pubPeerUrl: buildNeutralPubPeerUrl({ doi, title })
    });
  }

  return papers;
}

function hasConflictingIdentifiers(a: TopicPaper, b: TopicPaper): boolean {
  const doiA = normalizeRetractionDoi(a.doi);
  const doiB = normalizeRetractionDoi(b.doi);
  if (doiA && doiB && doiA !== doiB) return true;
  const arxivA = normalizeArxivId(a.arxivId);
  const arxivB = normalizeArxivId(b.arxivId);
  if (arxivA && arxivB && arxivA !== arxivB) return true;
  return false;
}

function mergePapers(existing: TopicPaper, incoming: TopicPaper): TopicPaper {
  const sources = Array.from(new Set<TopicPaperSource>([...existing.sources, ...incoming.sources]));
  return {
    ...existing,
    sources,
    authors: existing.authors.length >= incoming.authors.length ? existing.authors : incoming.authors,
    venue: existing.venue || incoming.venue,
    year: existing.year ?? incoming.year,
    publishedDate: existing.publishedDate || incoming.publishedDate,
    citedByCount: Math.max(existing.citedByCount ?? -1, incoming.citedByCount ?? -1) >= 0
      ? Math.max(existing.citedByCount ?? 0, incoming.citedByCount ?? 0)
      : undefined,
    doi: existing.doi || incoming.doi,
    pmcId: existing.pmcId || incoming.pmcId,
    retractionStatus: incoming.retractionStatus === 'retracted' ? 'retracted' : existing.retractionStatus,
    arxivId: existing.arxivId || incoming.arxivId,
    url: existing.url || incoming.url,
    openAccessPdfUrl: existing.openAccessPdfUrl || incoming.openAccessPdfUrl,
    abstract: (existing.abstract?.length ?? 0) >= (incoming.abstract?.length ?? 0)
      ? existing.abstract
      : incoming.abstract,
    pubPeerUrl: existing.pubPeerUrl || incoming.pubPeerUrl
  };
}

export function dedupeAndSortTopicPapers(
  papers: TopicPaper[],
  sort: TopicSearchSort,
  retractionWatch?: RetractionWatchService
): TopicPaper[] {
  const merged: TopicPaper[] = [];
  const byDoi = new Map<string, number>();
  const byArxiv = new Map<string, number>();
  const byTitleYear = new Map<string, number[]>();

  for (const paper of papers) {
    const doiKey = normalizeRetractionDoi(paper.doi);
    const arxivKey = normalizeArxivId(paper.arxivId);
    const titleKey = normalizeTitleKey(paper.title);
    const tyKey = titleKey ? `${titleKey}::${paper.year ?? ''}` : undefined;

    let matchIdx: number | undefined =
      (doiKey !== undefined ? byDoi.get(doiKey) : undefined) ??
      (arxivKey !== undefined ? byArxiv.get(arxivKey) : undefined);

    // Reject candidate if explicit identifiers conflict (e.g., same arXiv but different DOIs).
    if (matchIdx !== undefined && hasConflictingIdentifiers(merged[matchIdx], paper)) {
      matchIdx = undefined;
    }

    if (matchIdx === undefined && tyKey !== undefined) {
      const candidates = byTitleYear.get(tyKey);
      if (candidates) {
        matchIdx = candidates.find((idx) => !hasConflictingIdentifiers(merged[idx], paper));
      }
    }

    if (matchIdx !== undefined) {
      const updated = mergePapers(merged[matchIdx], paper);
      merged[matchIdx] = updated;
      const updatedDoi = normalizeRetractionDoi(updated.doi);
      const updatedArxiv = normalizeArxivId(updated.arxivId);
      if (updatedDoi) byDoi.set(updatedDoi, matchIdx);
      if (updatedArxiv) byArxiv.set(updatedArxiv, matchIdx);
    } else {
      const idx = merged.length;
      merged.push({ ...paper, sources: [...paper.sources] });
      if (doiKey) byDoi.set(doiKey, idx);
      if (arxivKey) byArxiv.set(arxivKey, idx);
      if (tyKey) {
        const list = byTitleYear.get(tyKey) ?? [];
        list.push(idx);
        byTitleYear.set(tyKey, list);
      }
    }
  }

  const enriched = merged.map((paper) => {
    const rw = retractionWatch ? retractionWatch.lookup(paper.doi) : { status: 'unknown' as const };
    return {
      ...paper,
      retractionStatus: paper.retractionStatus === 'retracted' ? paper.retractionStatus : rw.status,
      retractionEntry: rw.entry,
      pubPeerUrl: paper.pubPeerUrl || buildNeutralPubPeerUrl({ doi: paper.doi, title: paper.title })
    };
  });

  if (sort === 'relevance') return enriched;
  enriched.sort((a, b) => {
    if (sort === 'cited') {
      const diff = (b.citedByCount ?? -1) - (a.citedByCount ?? -1);
      if (diff !== 0) return diff;
    }
    const dateA = a.publishedDate || (a.year ? `${a.year}-01-01` : '');
    const dateB = b.publishedDate || (b.year ? `${b.year}-01-01` : '');
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    return (b.citedByCount ?? 0) - (a.citedByCount ?? 0);
  });

  return enriched;
}

/**
 * Fetch and read response body (`json` or `text`) under a single end-to-end timeout
 * and `sensitive: true` redaction flag so API keys and queries are never logged.
 */
async function fetchBodyWithTimeout<T>(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  parseBody: (res: any) => Promise<T>
): Promise<{ status: 'ok'; body: T } | { status: 'rate-limited' | 'network' | 'timeout' }> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutErr = Object.assign(new Error('Request timed out'), { name: 'AbortError' });

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(timeoutErr);
    }, timeoutMs);
  });

  try {
    const run = async () => {
      const res = await fetchImpl(url, { headers, signal: controller?.signal, sensitive: true });
      if (res?.status === 429) return { status: 'rate-limited' as const };
      if (!res || !res.ok) return { status: 'network' as const };
      const body = await parseBody(res);
      return { status: 'ok' as const, body };
    };
    return await Promise.race([run(), timeoutPromise]);
  } catch (err: any) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return { status: 'timeout' };
    return { status: 'network' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class TopicTrackerService {
  private readonly fetchImpl: FetchLike;
  private readonly openalexApiKey: string;
  private readonly semanticScholarApiKey: string;
  private readonly retractionWatch?: RetractionWatchService;
  private readonly timeoutMs: number;
  private readonly limitPerSource: number;

  constructor(options: TopicTrackerOptions = {}) {
    this.fetchImpl = options.fetch ?? (customFetch as FetchLike);
    this.openalexApiKey = options.openalexApiKey?.trim() ?? '';
    this.semanticScholarApiKey = options.semanticScholarApiKey?.trim() ?? '';
    this.retractionWatch = options.retractionWatch;
    this.timeoutMs = options.timeoutMs ?? 12000;
    this.limitPerSource = options.limitPerSource ?? 10;
  }

  public async search(query: string, sort: TopicSearchSort = 'newest', filters: TopicSearchFilters = {}): Promise<TopicSearchResult> {
    const trimmed = query.trim();
    if (!trimmed) {
      return { query: '', sort, papers: [], sources: [] };
    }

    const doi = normalizeRetractionDoi(trimmed);
    const arxiv = normalizeArxivId(trimmed);
    const term = doi ?? arxiv ?? trimmed;
    const enabled = (source: TopicPaperSource) => !filters.sources || filters.sources.includes(source);
    const tasks = [];
    if (enabled('openalex')) tasks.push(this.searchOpenAlex(term, sort));
    if (enabled('arxiv')) tasks.push(this.searchArxiv(term, sort));
    if (enabled('semantic-scholar') && this.semanticScholarApiKey) tasks.push(this.searchSemanticScholar(term));

    const settled = await Promise.all(tasks);
    const allPapers: TopicPaper[] = [];
    const sources: TopicSourceStatus[] = [];

    for (const item of settled) {
      sources.push({ source: item.source, status: item.status, count: item.papers.length });
      allPapers.push(...item.papers);
    }

    if (enabled('semantic-scholar') && !this.semanticScholarApiKey) {
      sources.push({ source: 'semantic-scholar', status: 'skipped', count: 0 });
    }
    const since = new Date();
    const years = filters.yearRange === '1y' ? 1 : filters.yearRange === '3y' ? 3 : 0;
    since.setUTCFullYear(since.getUTCFullYear() - years);
    const cutoff = since.toISOString().slice(0, 10);
    const papers = dedupeAndSortTopicPapers(allPapers, sort, this.retractionWatch).filter(paper => {
      if (doi && paper.doi !== doi) return false;
      if (arxiv && paper.arxivId !== arxiv) return false;
      if (filters.onlyOaPdf && !paper.openAccessPdfUrl) return false;
      if (filters.hideRetracted && paper.retractionStatus === 'retracted') return false;
      return !years || (paper.publishedDate ? paper.publishedDate >= cutoff : (paper.year ?? 0) >= since.getUTCFullYear());
    });

    return {
      query: trimmed,
      sort,
      papers,
      sources
    };
  }

  private async searchOpenAlex(
    query: string,
    sort: TopicSearchSort
  ): Promise<{ source: TopicPaperSource; status: TopicSourceStatus['status']; papers: TopicPaper[] }> {
    const params = new URLSearchParams({ 'per-page': String(this.limitPerSource) });
    const arxiv = normalizeArxivId(query);
    const doi = arxiv ? `10.48550/arXiv.${arxiv}` : normalizeRetractionDoi(query);
    if (doi) params.set('filter', `doi:${doi}`);
    else params.set('search', query);
    if (sort !== 'relevance') params.set('sort', sort === 'cited' ? 'cited_by_count:desc' : 'publication_date:desc');
    if (this.openalexApiKey) params.set('api_key', this.openalexApiKey);

    const out = await fetchBodyWithTimeout(
      this.fetchImpl,
      `${OPENALEX_SEARCH_URL}?${params.toString()}`,
      { Accept: 'application/json' },
      this.timeoutMs,
      (res) => res.json()
    );
    if (out.status !== 'ok') return { source: 'openalex', status: out.status, papers: [] };
    return { source: 'openalex', status: 'ok', papers: parseOpenAlexWorks(out.body) };
  }

  private async searchArxiv(
    query: string,
    sort: TopicSearchSort
  ): Promise<{ source: TopicPaperSource; status: TopicSourceStatus['status']; papers: TopicPaper[] }> {
    const params = new URLSearchParams({
      ...(normalizeArxivId(query) ? { id_list: query } : { search_query: `all:${query}` }),
      start: '0',
      max_results: String(this.limitPerSource),
      sortBy: sort === 'newest' ? 'submittedDate' : 'relevance',
      sortOrder: 'descending'
    });

    const out = await fetchBodyWithTimeout(
      this.fetchImpl,
      `${ARXIV_SEARCH_URL}?${params.toString()}`,
      { Accept: 'application/atom+xml, application/xml, text/xml' },
      this.timeoutMs,
      (res): Promise<string> => res.text()
    );
    if (out.status !== 'ok') return { source: 'arxiv', status: out.status, papers: [] };
    return { source: 'arxiv', status: 'ok', papers: parseArxivAtomFeed(out.body) };
  }

  private async searchSemanticScholar(
    query: string
  ): Promise<{ source: TopicPaperSource; status: TopicSourceStatus['status']; papers: TopicPaper[] }> {
    const params = new URLSearchParams({
      query,
      limit: String(this.limitPerSource),
      fields: S2_FIELDS
    });

    const id = normalizeArxivId(query) ? 'ARXIV:' + query : normalizeRetractionDoi(query) ? 'DOI:' + query : '';
    const url = id
      ? `${S2_PAPER_URL}/${encodeURIComponent(id)}?fields=${S2_FIELDS}`
      : `${S2_PAPER_URL}/search?${params.toString()}`;
    const out = await fetchBodyWithTimeout(
      this.fetchImpl,
      url,
      {
        Accept: 'application/json',
        'x-api-key': this.semanticScholarApiKey
      },
      this.timeoutMs,
      (res) => res.json()
    );
    if (out.status !== 'ok') return { source: 'semantic-scholar', status: out.status, papers: [] };
    return { source: 'semantic-scholar', status: 'ok', papers: parseSemanticScholarWorks(id ? { data: [out.body] } : out.body) };
  }
}
