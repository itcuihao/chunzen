/**
 * Shared paper identity, conflict protection, and lightweight feed snapshot helpers
 * used across TopicTrackerService and TopicWatchService (no vscode dependency).
 */

import type { TopicPaper, TopicPaperSnapshot, TopicPaperSource } from '../types/models';
import { normalizePmcId, normalizePmid } from './academicLinks';
import { mergePaperKeywords } from './keywordExtractor';
import { normalizeRetractionDoi } from './retractionWatchService';
import { normalizeIssns } from './topicWatchRules';

const ARXIV_EXPLICIT_RE =
  /^(?:https?:\/\/)?(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?(?:[?#].*)?$/i;
const ARXIV_PREFIX_RE = /^arxiv:\s*(\d{4}\.\d{4,5})(?:v\d+)?$/i;
const ARXIV_BARE_RE = /^(\d{4}\.\d{4,5})(?:v\d+)?$/i;

function normalizeArxivIdLocal(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return ARXIV_EXPLICIT_RE.exec(trimmed)?.[1]
    ?? ARXIV_PREFIX_RE.exec(trimmed)?.[1]
    ?? ARXIV_BARE_RE.exec(trimmed)?.[1];
}

function normalizeTitleKey(title: string | undefined): string | undefined {
  if (!title) return undefined;
  const norm = title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
  return norm.length >= 6 ? norm : undefined;
}

/**
 * Extract strong, cross-source identity keys for a paper.
 * Intentionally excludes truncated-title fallback IDs so unrelated papers never collide.
 */
export function getPaperIdentityKeys(
  paper: Pick<TopicPaper | TopicPaperSnapshot, 'id' | 'doi' | 'pmid' | 'pmcId' | 'arxivId'>
): string[] {
  const keys: string[] = [];
  const doi = normalizeRetractionDoi(paper.doi);
  if (doi) keys.push(`doi:${doi}`);
  const pmid = normalizePmid(paper.pmid);
  if (pmid) keys.push(`pmid:${pmid}`);
  const pmcId = normalizePmcId(paper.pmcId);
  if (pmcId) keys.push(`pmc:${pmcId}`);
  const arxivId = normalizeArxivIdLocal(paper.arxivId);
  if (arxivId) keys.push(`arxiv:${arxivId}`);

  // Keep only stable structured source IDs as fallback keys (never arbitrary title prefixes).
  if (typeof paper.id === 'string') {
    if (/^oa:W\d+$/i.test(paper.id)) keys.push(`oa:${paper.id.slice(3).toUpperCase()}`);
    else if (/^pmid:\d+$/i.test(paper.id) && !pmid) keys.push(`pmid:${paper.id.slice(5)}`);
    else if (/^arxiv:\d{4}\.\d{4,5}$/i.test(paper.id) && !arxivId) keys.push(`arxiv:${paper.id.slice(6)}`);
    else if (/^s2:[0-9a-f]{20,}$/i.test(paper.id)) keys.push(`s2:${paper.id.slice(3).toLowerCase()}`);
  }
  return [...new Set(keys)];
}

export function getPaperTitleYearKey(
  paper: Pick<TopicPaper | TopicPaperSnapshot, 'title' | 'year'>
): string | undefined {
  const titleKey = normalizeTitleKey(paper.title);
  return titleKey ? `${titleKey}::${paper.year ?? ''}` : undefined;
}

export function hasConflictingStrongIdentifiers(
  a: Pick<TopicPaper | TopicPaperSnapshot, 'doi' | 'pmid' | 'pmcId' | 'arxivId'>,
  b: Pick<TopicPaper | TopicPaperSnapshot, 'doi' | 'pmid' | 'pmcId' | 'arxivId'>
): boolean {
  const doiA = normalizeRetractionDoi(a.doi);
  const doiB = normalizeRetractionDoi(b.doi);
  if (doiA && doiB && doiA !== doiB) return true;
  const pmidA = normalizePmid(a.pmid);
  const pmidB = normalizePmid(b.pmid);
  if (pmidA && pmidB && pmidA !== pmidB) return true;
  const pmcA = normalizePmcId(a.pmcId);
  const pmcB = normalizePmcId(b.pmcId);
  if (pmcA && pmcB && pmcA !== pmcB) return true;
  const arxivA = normalizeArxivIdLocal(a.arxivId);
  const arxivB = normalizeArxivIdLocal(b.arxivId);
  if (arxivA && arxivB && arxivA !== arxivB) return true;
  return false;
}

/** Create a compact snapshot safe to store inside `globalState` (omits full abstract). */
export function toTopicPaperSnapshot(paper: TopicPaper | TopicPaperSnapshot): TopicPaperSnapshot {
  const keywords = paper.keywords?.length ? mergePaperKeywords(paper.keywords) : undefined;
  const issns = normalizeIssns(paper.issns);
  return {
    id: paper.id,
    sources: [...new Set<TopicPaperSource>(paper.sources)],
    title: paper.title,
    authors: Array.isArray(paper.authors) ? paper.authors.slice(0, 8) : [],
    ...(paper.venue ? { venue: paper.venue } : {}),
    ...(paper.year !== undefined ? { year: paper.year } : {}),
    ...(paper.publishedDate ? { publishedDate: paper.publishedDate } : {}),
    ...(paper.citedByCount !== undefined ? { citedByCount: paper.citedByCount } : {}),
    ...(paper.doi ? { doi: paper.doi } : {}),
    ...(paper.arxivId ? { arxivId: paper.arxivId } : {}),
    ...(paper.pmid ? { pmid: paper.pmid } : {}),
    ...(paper.pmcId ? { pmcId: paper.pmcId } : {}),
    ...(paper.url ? { url: paper.url } : {}),
    ...(paper.openAccessPdfUrl ? { openAccessPdfUrl: paper.openAccessPdfUrl } : {}),
    ...(keywords?.length ? { keywords } : {}),
    ...(issns?.length ? { issns } : {}),
    retractionStatus: paper.retractionStatus,
    ...(paper.pubPeerUrl ? { pubPeerUrl: paper.pubPeerUrl } : {}),
  };
}

export function mergePaperSnapshots(
  existing: TopicPaperSnapshot,
  incoming: TopicPaperSnapshot
): TopicPaperSnapshot {
  const sources = Array.from(new Set<TopicPaperSource>([...existing.sources, ...incoming.sources]));
  const mergedKeywords = mergePaperKeywords(existing.keywords, incoming.keywords);
  const mergedIssns = normalizeIssns([...(existing.issns ?? []), ...(incoming.issns ?? [])]);
  const maxCitations = Math.max(existing.citedByCount ?? -1, incoming.citedByCount ?? -1);
  return {
    ...existing,
    sources,
    authors: existing.authors.length >= incoming.authors.length ? existing.authors : incoming.authors.slice(0, 8),
    venue: existing.venue || incoming.venue,
    year: existing.year ?? incoming.year,
    publishedDate: existing.publishedDate || incoming.publishedDate,
    citedByCount: maxCitations >= 0 ? maxCitations : undefined,
    doi: existing.doi || incoming.doi,
    arxivId: existing.arxivId || incoming.arxivId,
    pmid: existing.pmid || incoming.pmid,
    pmcId: existing.pmcId || incoming.pmcId,
    url: existing.url || incoming.url,
    openAccessPdfUrl: existing.openAccessPdfUrl || incoming.openAccessPdfUrl,
    keywords: mergedKeywords.length ? mergedKeywords : undefined,
    issns: mergedIssns,
    retractionStatus:
      incoming.retractionStatus === 'retracted'
        ? 'retracted'
        : existing.retractionStatus === 'unknown'
          ? incoming.retractionStatus
          : existing.retractionStatus,
    pubPeerUrl: existing.pubPeerUrl || incoming.pubPeerUrl,
  };
}

export function isSameLocalDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}
