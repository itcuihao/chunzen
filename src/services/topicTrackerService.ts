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
  TopicSearchSort,
  TopicSearchSpec
} from '../types/models';
import {
  getTopicRuleKey,
  matchesAuthorList,
  matchesExcludeTerms,
  matchesIssnList,
  normalizeIssns,
  normalizeTopicRules
} from './topicWatchRules';
import {
  rebuildAbstractFromInvertedIndex,
  sanitizeHttpsPdfUrl
} from './citationHelpers';
import {
  buildNeutralPubPeerUrl,
  normalizeRetractionDoi,
  type RetractionWatchService
} from './retractionWatchService';
import { normalizePmcId, normalizePmid } from './academicLinks';
import { extractKeywordsFromOpenAlex, mergePaperKeywords } from './keywordExtractor';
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
const PUBMED_ESEARCH_URL = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi';
const PUBMED_ESUMMARY_URL = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi';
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

/** Full author lists kept temporarily per paper object before display truncation. */
const fullAuthorsByPaper = new WeakMap<TopicPaper, string[]>();

function recordFullAuthors(paper: TopicPaper, fullAuthors: string[]): TopicPaper {
  fullAuthorsByPaper.set(paper, fullAuthors);
  return paper;
}

function getFullAuthors(paper: TopicPaper): string[] {
  return fullAuthorsByPaper.get(paper) ?? paper.authors;
}

/**
 * Build a precise arXiv query so multi-word queries use `AND` instead of loose `OR`.
 * Preserves quoted phrases as `all:"..."`.
 */
export function buildArxivSearchQuery(spec: TopicSearchSpec): string {
  const parts: string[] = [];
  const positive = spec.query.trim();
  if (positive) {
    const tokens: string[] = [];
    const re = /"([^"]+)"|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(positive)) !== null) {
      const phrase = m[1]?.trim();
      const word = m[2]?.trim();
      if (phrase) tokens.push(`all:"${phrase.replace(/"/g, '')}"`);
      else if (word) tokens.push(`all:${word.replace(/[()]/g, '')}`);
    }
    if (tokens.length === 1) parts.push(tokens[0]);
    else if (tokens.length > 1) parts.push(`(${tokens.join(' AND ')})`);
  }
  if (spec.authors?.length) {
    const authorClauses = spec.authors.map((a) => `au:"${a.name.replace(/"/g, '')}"`);
    parts.push(authorClauses.length === 1 ? authorClauses[0] : `(${authorClauses.join(' OR ')})`);
  }
  let combined = parts.join(' AND ');
  if (combined && spec.excludeTerms?.length) {
    const excludeClauses = spec.excludeTerms.flatMap((t) => {
      const clean = t.replace(/"/g, '').trim();
      const expr = clean.includes(' ') ? `"${clean}"` : clean;
      return [`ti:${expr}`, `abs:${expr}`];
    });
    combined = `${combined} ANDNOT (${excludeClauses.join(' OR ')})`;
  }
  return combined;
}

/** Build a PubMed ESearch boolean query from a normalized TopicSearchSpec. */
export function buildPubMedSearchTerm(spec: TopicSearchSpec): string {
  const positiveParts: string[] = [];
  const trimmed = spec.query.trim();
  const doi = normalizeRetractionDoi(trimmed);
  if (doi) positiveParts.push(`${doi}[DOI]`);
  else if (trimmed) positiveParts.push(`(${trimmed})`);
  if (spec.issns?.length) {
    const issnClauses = spec.issns.map((issn) => `${issn}[ta]`);
    positiveParts.push(`(${issnClauses.join(' OR ')})`);
  }
  if (spec.authors?.length) {
    const authorClauses = spec.authors.map((a) => `"${a.name.replace(/"/g, '')}"[au]`);
    positiveParts.push(`(${authorClauses.join(' OR ')})`);
  }
  let term = positiveParts.join(' AND ');
  if (term && spec.excludeTerms?.length) {
    const excludeClauses = spec.excludeTerms.map((t) => {
      const clean = t.replace(/"/g, '').trim();
      return clean.includes(' ') ? `"${clean}"[tiab]` : `${clean}[tiab]`;
    });
    term = `${term} NOT (${excludeClauses.join(' OR ')})`;
  }
  return term;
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
    const fullAuthors = authorMatches
      .map((a) => extractXmlTag(a, 'name'))
      .filter((name): name is string => Boolean(name));

    const rawDoi = extractXmlTag(entry, 'arxiv:doi') || extractXmlTag(entry, 'doi');
    const doi = normalizeRetractionDoi(rawDoi);

    const summary = cleanAcademicAbstract(extractXmlTag(entry, 'summary'));
    const pdfMatch = entry.match(/<link[^>]*title=["']pdf["'][^>]*href=["']([^"']+)["']/i)
      || entry.match(/<link[^>]*href=["']([^"']+)["'][^>]*type=["']application\/pdf["']/i);
    const pdfUrl = sanitizeHttpsPdfUrl(pdfMatch?.[1]?.replace(/^http:\/\//i, 'https://'));

    papers.push(recordFullAuthors({
      id: arxivId ? `arxiv:${arxivId}` : `arxiv:${title.slice(0, 40)}`,
      sources: ['arxiv'],
      title,
      authors: fullAuthors,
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
    }, fullAuthors));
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
    const pmid = normalizePmid(raw?.ids?.pmid);
    const pmcId = normalizePmcId(raw?.ids?.pmcid);
    const keywords = extractKeywordsFromOpenAlex(raw?.keywords);
    const arxivId = normalizeArxivId(raw?.ids?.arxiv)
      || normalizeArxivId(doi?.match(/^10\.48550\/arxiv\.(.+)$/)?.[1])
      || normalizeArxivId(raw?.primary_location?.landing_page_url)
      || normalizeArxivId(raw?.best_oa_location?.landing_page_url);

    const fullAuthors = Array.isArray(raw?.authorships)
      ? raw.authorships
          .map((a: any) => (typeof a?.author?.display_name === 'string' ? a.author.display_name.trim() : ''))
          .filter(Boolean)
      : [];
    const authors = fullAuthors.slice(0, 8);

    const issns = normalizeIssns(raw?.primary_location?.source?.issn);
    const venue = typeof raw?.primary_location?.source?.display_name === 'string'
      ? raw.primary_location.source.display_name.trim()
      : undefined;
    const publishedDate = typeof raw?.publication_date === 'string' ? raw.publication_date.slice(0, 10) : undefined;
    const year = typeof raw?.publication_year === 'number' ? raw.publication_year : undefined;
    const citedByCount = typeof raw?.cited_by_count === 'number' ? raw.cited_by_count : undefined;
    const abstract = cleanAcademicAbstract(rebuildAbstractFromInvertedIndex(raw?.abstract_inverted_index));
    const oaPdf = sanitizeHttpsPdfUrl(raw?.best_oa_location?.pdf_url || raw?.primary_location?.pdf_url);
    const landingUrl = safeHttpsUrl(raw?.primary_location?.landing_page_url || (doi ? `https://doi.org/${doi}` : raw?.id));

    papers.push(recordFullAuthors({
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
      pmid,
      pmcId,
      url: landingUrl,
      openAccessPdfUrl: oaPdf,
      abstract,
      keywords: keywords?.length ? keywords : undefined,
      issns,
      retractionStatus: raw.is_retracted === true ? 'retracted' : 'unknown',
      pubPeerUrl: buildNeutralPubPeerUrl({ doi, title })
    }, fullAuthors));
  }

  return papers;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'
};

function parsePubMedDate(rawDate: string | undefined): { year?: number; publishedDate?: string } {
  if (!rawDate || typeof rawDate !== 'string') return {};
  const m = rawDate.trim().match(/^(\d{4})(?:\s+([A-Za-z]{3})(?:\s+(\d{1,2}))?)?/);
  if (!m) return {};
  const year = Number(m[1]);
  if (!Number.isFinite(year)) return {};
  const month = m[2] ? MONTH_MAP[m[2].toLowerCase()] : undefined;
  const day = m[3] ? m[3].padStart(2, '0') : undefined;
  const publishedDate = month ? `${year}-${month}-${day ?? '01'}` : `${year}-01-01`;
  return { year, publishedDate };
}

/** Parse NCBI PubMed ESummary JSON response into normalized TopicPaper objects. */
export function parsePubMedSummary(data: any): TopicPaper[] {
  const result = data?.result;
  const uids: string[] = Array.isArray(result?.uids) ? result.uids : [];
  const papers: TopicPaper[] = [];

  for (const uid of uids) {
    const raw = result?.[uid];
    if (!raw || typeof raw !== 'object') continue;
    const rawTitle = typeof raw.title === 'string' ? raw.title.replace(/<[^>]+>/g, '').trim() : '';
    const title = rawTitle.replace(/\.$/, '').trim();
    if (!title) continue;

    const pmid = normalizePmid(String(raw.uid ?? uid));
    const articleIds = Array.isArray(raw.articleids) ? raw.articleids : [];
    const doiRaw = articleIds.find((a: any) => a?.idtype === 'doi')?.value;
    const pmcRaw = articleIds.find((a: any) => a?.idtype === 'pmc' || a?.idtype === 'pmcid')?.value;
    const doi = normalizeRetractionDoi(doiRaw);
    const pmcId = normalizePmcId(pmcRaw);

    const fullAuthors = Array.isArray(raw.authors)
      ? raw.authors
          .map((a: any) => (typeof a?.name === 'string' ? a.name.trim() : ''))
          .filter(Boolean)
      : [];
    const authors = fullAuthors.slice(0, 8);
    const issns = normalizeIssns([raw.issn, raw.essn].filter((v): v is string => typeof v === 'string'));

    const venue = (typeof raw.fulljournalname === 'string' && raw.fulljournalname.trim())
      || (typeof raw.source === 'string' && raw.source.trim())
      || undefined;

    const { year, publishedDate } = parsePubMedDate(raw.epubdate || raw.pubdate);

    papers.push(recordFullAuthors({
      id: pmid ? `pmid:${pmid}` : `pmid:${title.slice(0, 40)}`,
      sources: ['pubmed'],
      title,
      authors,
      venue,
      year,
      publishedDate,
      doi,
      pmid,
      pmcId,
      issns,
      url: pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : (doi ? `https://doi.org/${doi}` : undefined),
      retractionStatus: 'unknown',
      pubPeerUrl: buildNeutralPubPeerUrl({ doi, title })
    }, fullAuthors));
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
    const pmid = normalizePmid(raw?.externalIds?.PubMed);
    const pmcId = normalizePmcId(raw?.externalIds?.PubMedCentral);
    const fullAuthors = Array.isArray(raw?.authors)
      ? raw.authors.map((a: any) => (typeof a?.name === 'string' ? a.name.trim() : '')).filter(Boolean)
      : [];
    const authors = fullAuthors.slice(0, 8);
    const publishedDate = typeof raw?.publicationDate === 'string' ? raw.publicationDate.slice(0, 10) : undefined;
    const year = typeof raw?.year === 'number' ? raw.year : undefined;
    const citedByCount = typeof raw?.citationCount === 'number' ? raw.citationCount : undefined;
    const abstract = cleanAcademicAbstract(typeof raw?.abstract === 'string' ? raw.abstract : undefined);
    const oaPdf = sanitizeHttpsPdfUrl(raw?.openAccessPdf?.url);

    papers.push(recordFullAuthors({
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
      pmid,
      pmcId,
      url: safeHttpsUrl(raw?.url || (doi ? `https://doi.org/${doi}` : undefined)),
      openAccessPdfUrl: oaPdf,
      abstract,
      retractionStatus: 'unknown',
      pubPeerUrl: buildNeutralPubPeerUrl({ doi, title })
    }, fullAuthors));
  }

  return papers;
}

function hasConflictingIdentifiers(a: TopicPaper, b: TopicPaper): boolean {
  const doiA = normalizeRetractionDoi(a.doi);
  const doiB = normalizeRetractionDoi(b.doi);
  if (doiA && doiB && doiA !== doiB) return true;
  const pmidA = normalizePmid(a.pmid);
  const pmidB = normalizePmid(b.pmid);
  if (pmidA && pmidB && pmidA !== pmidB) return true;
  const pmcA = normalizePmcId(a.pmcId);
  const pmcB = normalizePmcId(b.pmcId);
  if (pmcA && pmcB && pmcA !== pmcB) return true;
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
    pmid: existing.pmid || incoming.pmid,
    pmcId: existing.pmcId || incoming.pmcId,
    retractionStatus: incoming.retractionStatus === 'retracted' ? 'retracted' : existing.retractionStatus,
    arxivId: existing.arxivId || incoming.arxivId,
    url: existing.url || incoming.url,
    openAccessPdfUrl: existing.openAccessPdfUrl || incoming.openAccessPdfUrl,
    abstract: (existing.abstract?.length ?? 0) >= (incoming.abstract?.length ?? 0)
      ? existing.abstract
      : incoming.abstract,
    keywords: (() => {
      const merged = mergePaperKeywords(existing.keywords, incoming.keywords);
      return merged.length > 0 ? merged : undefined;
    })(),
    issns: normalizeIssns([...(existing.issns ?? []), ...(incoming.issns ?? [])]),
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
  const byPmid = new Map<string, number>();
  const byPmcId = new Map<string, number>();
  const byArxiv = new Map<string, number>();
  const byTitleYear = new Map<string, number[]>();

  for (const paper of papers) {
    const doiKey = normalizeRetractionDoi(paper.doi);
    const pmidKey = normalizePmid(paper.pmid);
    const pmcKey = normalizePmcId(paper.pmcId);
    const arxivKey = normalizeArxivId(paper.arxivId);
    const titleKey = normalizeTitleKey(paper.title);
    const tyKey = titleKey ? `${titleKey}::${paper.year ?? ''}` : undefined;

    let matchIdx = [
      doiKey && byDoi.get(doiKey),
      pmidKey && byPmid.get(pmidKey),
      pmcKey && byPmcId.get(pmcKey),
      arxivKey && byArxiv.get(arxivKey)
    ].find((idx): idx is number => typeof idx === 'number' && !hasConflictingIdentifiers(merged[idx], paper));

    if (matchIdx === undefined && tyKey !== undefined) {
      const candidates = byTitleYear.get(tyKey);
      if (candidates) {
        matchIdx = candidates.find((idx) => !hasConflictingIdentifiers(merged[idx], paper));
      }
    }

    const idx = matchIdx ?? merged.length;
    if (matchIdx !== undefined) {
      const existingFull = getFullAuthors(merged[idx]);
      const incomingFull = getFullAuthors(paper);
      const updated = mergePapers(merged[idx], paper);
      recordFullAuthors(updated, existingFull.length >= incomingFull.length ? existingFull : incomingFull);
      merged[idx] = updated;
    } else {
      const clone: TopicPaper = { ...paper, sources: [...paper.sources] };
      recordFullAuthors(clone, getFullAuthors(paper));
      merged.push(clone);
      if (tyKey) {
        const list = byTitleYear.get(tyKey) ?? [];
        list.push(idx);
        byTitleYear.set(tyKey, list);
      }
    }
    if (doiKey) byDoi.set(doiKey, idx);
    if (pmidKey) byPmid.set(pmidKey, idx);
    if (pmcKey) byPmcId.set(pmcKey, idx);
    if (arxivKey) byArxiv.set(arxivKey, idx);
  }

  const enriched = merged.map((paper) => {
    const rw = retractionWatch ? retractionWatch.lookup(paper.doi) : { status: 'unknown' as const };
    return recordFullAuthors({
      ...paper,
      retractionStatus: paper.retractionStatus === 'retracted' ? paper.retractionStatus : rw.status,
      retractionEntry: rw.entry,
      pubPeerUrl: paper.pubPeerUrl || buildNeutralPubPeerUrl({ doi: paper.doi, title: paper.title })
    }, getFullAuthors(paper));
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
    return this.searchBySpec({ query }, sort, filters);
  }

  public async searchBySpec(
    rawSpec: TopicSearchSpec,
    sort: TopicSearchSort = 'newest',
    filters: TopicSearchFilters = {}
  ): Promise<TopicSearchResult> {
    const spec = normalizeTopicRules(rawSpec);
    const trimmed = spec.query.trim();
    const hasIssns = Boolean(spec.issns?.length);
    const hasAuthors = Boolean(spec.authors?.length);
    if (!trimmed && !hasIssns && !hasAuthors) {
      return { query: '', sort, papers: [], sources: [] };
    }

    const doi = trimmed && !hasIssns && !hasAuthors ? normalizeRetractionDoi(trimmed) : undefined;
    const arxiv = trimmed && !hasIssns && !hasAuthors ? normalizeArxivId(trimmed) : undefined;
    const effectiveSpec: TopicSearchSpec = doi || arxiv
      ? { ...spec, query: doi ?? arxiv ?? trimmed }
      : spec;
    const limit = spec.excludeTerms?.length ? Math.max(this.limitPerSource, 20) : this.limitPerSource;
    const enabled = (source: TopicPaperSource) => !filters.sources || filters.sources.includes(source);
    const tasks = [];
    const skippedSources: TopicSourceStatus[] = [];

    if (enabled('openalex')) tasks.push(this.searchOpenAlex(effectiveSpec, sort, limit));
    if (enabled('arxiv')) {
      if (hasIssns) skippedSources.push({ source: 'arxiv', status: 'skipped', count: 0 });
      else tasks.push(this.searchArxiv(effectiveSpec, sort, limit));
    }
    if (enabled('pubmed')) tasks.push(this.searchPubMed(effectiveSpec, sort, limit));
    if (enabled('semantic-scholar')) {
      if (hasIssns || !this.semanticScholarApiKey) {
        skippedSources.push({ source: 'semantic-scholar', status: 'skipped', count: 0 });
      } else {
        tasks.push(this.searchSemanticScholar(effectiveSpec, limit));
      }
    }

    const settled = await Promise.all(tasks);
    const sources: TopicSourceStatus[] = [
      ...settled.map((item) => ({ source: item.source, status: item.status, count: item.papers.length })),
      ...skippedSources
    ];
    const allPapers: TopicPaper[] = [];

    for (const item of settled) {
      allPapers.push(...item.papers);
    }

    const since = new Date();
    const years = filters.yearRange === '1y' ? 1 : filters.yearRange === '3y' ? 3 : 0;
    since.setUTCFullYear(since.getUTCFullYear() - years);
    const cutoff = since.toISOString().slice(0, 10);
    const serverIssnVerified = hasIssns;
    const papers = dedupeAndSortTopicPapers(allPapers, sort, this.retractionWatch).filter(paper => {
      if (doi && paper.doi !== doi) return false;
      if (arxiv && paper.arxivId !== arxiv) return false;
      if (spec.excludeTerms?.length && matchesExcludeTerms(paper, spec.excludeTerms)) return false;
      if (hasIssns && !matchesIssnList(paper.issns, spec.issns, serverIssnVerified)) return false;
      if (hasAuthors && !matchesAuthorList(getFullAuthors(paper), spec.authors)) return false;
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
    spec: TopicSearchSpec,
    sort: TopicSearchSort,
    limit: number
  ): Promise<{ source: TopicPaperSource; status: TopicSourceStatus['status']; papers: TopicPaper[] }> {
    const params = new URLSearchParams({ 'per-page': String(limit) });
    const query = spec.query.trim();
    const hasRules = Boolean(spec.issns?.length || spec.authors?.length);
    const arxiv = !hasRules && query ? normalizeArxivId(query) : undefined;
    const doi = !hasRules && query
      ? (arxiv ? `10.48550/arXiv.${arxiv}` : normalizeRetractionDoi(query))
      : undefined;
    const filterParts: string[] = [];
    if (doi) {
      filterParts.push(`doi:${doi}`);
    } else if (query) {
      const searchText = spec.excludeTerms?.length
        ? `(${query}) NOT (${spec.excludeTerms.join(' OR ')})`
        : query;
      params.set('search', searchText);
    }
    if (spec.issns?.length) {
      filterParts.push(`primary_location.source.issn:${spec.issns.join('|')}`);
    }
    if (filterParts.length) {
      params.set('filter', filterParts.join(','));
    }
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
    spec: TopicSearchSpec,
    sort: TopicSearchSort,
    limit: number
  ): Promise<{ source: TopicPaperSource; status: TopicSourceStatus['status']; papers: TopicPaper[] }> {
    const exactArxiv = !spec.authors?.length && !spec.excludeTerms?.length
      ? normalizeArxivId(spec.query)
      : undefined;
    const params = new URLSearchParams({
      ...(exactArxiv ? { id_list: exactArxiv } : { search_query: buildArxivSearchQuery(spec) }),
      start: '0',
      max_results: String(limit),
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

  private async searchPubMed(
    spec: TopicSearchSpec,
    sort: TopicSearchSort,
    limit: number
  ): Promise<{ source: TopicPaperSource; status: TopicSourceStatus['status']; papers: TopicPaper[] }> {
    const searchTerm = buildPubMedSearchTerm(spec);
    if (!searchTerm) return { source: 'pubmed', status: 'ok', papers: [] };
    const searchParams = new URLSearchParams({
      db: 'pubmed',
      term: searchTerm,
      retmode: 'json',
      retmax: String(limit),
      sort: sort === 'newest' ? 'pub_date' : 'relevance'
    });

    const searchOut = await fetchBodyWithTimeout<any>(
      this.fetchImpl,
      `${PUBMED_ESEARCH_URL}?${searchParams.toString()}`,
      { Accept: 'application/json' },
      this.timeoutMs,
      (res) => res.json()
    );
    if (searchOut.status !== 'ok') return { source: 'pubmed', status: searchOut.status, papers: [] };

    const searchResult = searchOut.body?.esearchresult;
    if (searchOut.body?.error || searchResult?.ERROR || !Array.isArray(searchResult?.idlist)) {
      return { source: 'pubmed', status: 'network', papers: [] };
    }
    const ids = searchResult.idlist.filter((id: unknown) => typeof id === 'string' && /^\d+$/.test(id));
    if (ids.length === 0) return { source: 'pubmed', status: 'ok', papers: [] };

    const summaryParams = new URLSearchParams({
      db: 'pubmed',
      id: ids.join(','),
      retmode: 'json'
    });
    const summaryOut = await fetchBodyWithTimeout<any>(
      this.fetchImpl,
      `${PUBMED_ESUMMARY_URL}?${summaryParams.toString()}`,
      { Accept: 'application/json' },
      this.timeoutMs,
      (res) => res.json()
    );
    if (summaryOut.status !== 'ok') return { source: 'pubmed', status: summaryOut.status, papers: [] };
    if (summaryOut.body?.error || !Array.isArray(summaryOut.body?.result?.uids)) {
      return { source: 'pubmed', status: 'network', papers: [] };
    }
    return { source: 'pubmed', status: 'ok', papers: parsePubMedSummary(summaryOut.body) };
  }

  private async searchSemanticScholar(
    spec: TopicSearchSpec,
    limit: number
  ): Promise<{ source: TopicPaperSource; status: TopicSourceStatus['status']; papers: TopicPaper[] }> {
    const query = [spec.query.trim(), ...(spec.authors?.map((a) => a.name) ?? [])].filter(Boolean).join(' ').trim();
    if (!query) return { source: 'semantic-scholar', status: 'skipped', papers: [] };
    const params = new URLSearchParams({
      query,
      limit: String(limit),
      fields: S2_FIELDS
    });

    const id = !spec.authors?.length
      ? (normalizeArxivId(spec.query) ? 'ARXIV:' + spec.query.trim() : normalizeRetractionDoi(spec.query) ? 'DOI:' + spec.query.trim() : '')
      : '';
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

export { getTopicRuleKey };
