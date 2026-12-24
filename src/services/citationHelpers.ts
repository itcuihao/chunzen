/**
 * Pure helpers for the citation hub (no vscode dependency, unit-testable with node:test).
 * Handles OpenAlex abstract reconstruction, BibTeX generation, safe OA PDF URL validation,
 * sorting/deduplication, and matching local PDF.js bibliography anchors to online works.
 */

import type {
  CitationEntry,
  CitationMatchMethod,
  CitationSortDirection,
  CitationSortKey,
  CitationWork,
  LocalBibliographyEntry
} from '../types/models';
import { DoiExtractor } from './doiExtractor';

export const MAX_ABSTRACT_TOKENS = 5000;
export const MAX_ABSTRACT_POSITIONS = 20000;
export const MAX_ABSTRACT_POSITION_INDEX = 100000;

/** Rebuild a plain-text abstract from OpenAlex `abstract_inverted_index` safely. */
export function rebuildAbstractFromInvertedIndex(index: unknown): string | undefined {
  if (!index || typeof index !== 'object' || Array.isArray(index)) return undefined;
  const record = index as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0 || keys.length > MAX_ABSTRACT_TOKENS) return undefined;

  const positioned = new Map<number, string>();
  let totalPositions = 0;
  let maxPosition = -1;

  for (const word of keys) {
    if (typeof word !== 'string') return undefined;
    const positions = record[word];
    if (!Array.isArray(positions)) return undefined;
    totalPositions += positions.length;
    if (totalPositions > MAX_ABSTRACT_POSITIONS) return undefined;

    for (const pos of positions) {
      if (typeof pos !== 'number' || !Number.isFinite(pos) || !Number.isInteger(pos) || pos < 0) {
        return undefined;
      }
      if (pos > MAX_ABSTRACT_POSITION_INDEX) return undefined;
      if (!positioned.has(pos)) positioned.set(pos, word);
      if (pos > maxPosition) maxPosition = pos;
    }
  }

  if (totalPositions === 0 || maxPosition < 0) return undefined;
  const words = new Array<string>(maxPosition + 1);
  for (const [pos, word] of positioned) words[pos] = word;
  const text = words.filter((word) => typeof word === 'string' && word.length > 0).join(' ').trim();
  return text || undefined;
}

/** Escape special characters for BibTeX field values. */
export function escapeBibTeX(value: string): string {
  if (!value) return '';
  let out = '';
  for (const ch of String(value).replace(/[\r\n\t]+/g, ' ')) {
    switch (ch) {
      case '\\': out += '\\textbackslash{}'; break;
      case '{': out += '\\{'; break;
      case '}': out += '\\}'; break;
      case '&': out += '\\&'; break;
      case '%': out += '\\%'; break;
      case '$': out += '\\$'; break;
      case '#': out += '\\#'; break;
      case '_': out += '\\_'; break;
      case '~': out += '\\textasciitilde{}'; break;
      case '^': out += '\\textasciicircum{}'; break;
      default: out += ch;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function bibtexAuthorName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  if (trimmed.includes(',')) return trimmed;
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return parts[0];
  const family = parts[parts.length - 1];
  const given = parts.slice(0, -1).join(' ');
  return `${family}, ${given}`;
}

function bibtexKeyFor(work: CitationWork): string {
  const firstAuthor = work.authors?.[0] || '';
  const family = bibtexAuthorName(firstAuthor).split(',')[0] || '';
  const year = work.year ? String(work.year) : '';
  const titleWord = (work.title || '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .split(/\s+/)
    .find((w) => w.length > 2) || '';
  const raw = `${family}${year}${titleWord}`.replace(/[^A-Za-z0-9]/g, '');
  if (raw) return raw.toLowerCase();
  const fallback = String(work.id || 'work').replace(/[^A-Za-z0-9]/g, '');
  return `ref${fallback || 'unknown'}`;
}

/** Generate a BibTeX entry from a citation work. */
export function generateBibTeX(workOrEntry: CitationWork | CitationEntry): string {
  const work: CitationWork | undefined =
    'work' in workOrEntry && workOrEntry.work ? workOrEntry.work : (workOrEntry as CitationWork);
  if (!work) return '';
  const fields: Array<[string, string]> = [];
  if (work.authors?.length) {
    const authors = work.authors
      .map((name) => escapeBibTeX(bibtexAuthorName(name)))
      .filter(Boolean)
      .join(' and ');
    if (authors) fields.push(['author', authors]);
  }
  if (work.title) fields.push(['title', escapeBibTeX(work.title)]);
  let isConference = false;
  if (work.venue) {
    isConference = work.venue.toLowerCase().includes('conference') || work.venue.toLowerCase().includes('proceedings');
    const venueKey = isConference ? 'booktitle' : 'journal';
    fields.push([venueKey, escapeBibTeX(work.venue)]);
  }
  if (work.year !== undefined && Number.isFinite(work.year)) fields.push(['year', String(work.year)]);
  if (work.volume) fields.push(['volume', escapeBibTeX(work.volume)]);
  if (work.issue) fields.push(['number', escapeBibTeX(work.issue)]);
  if (work.pages) fields.push(['pages', escapeBibTeX(work.pages)]);
  if (work.publisher) fields.push(['publisher', escapeBibTeX(work.publisher)]);
  if (work.doi) fields.push(['doi', work.doi.replace(/[\r\n]+/g, ' ').trim()]);
  if (work.arxivId) fields.push(['eprint', escapeBibTeX(work.arxivId)]);
  const url = work.pdfUrl || work.landingUrl;
  if (url) fields.push(['url', url.replace(/[\r\n]+/g, '').trim()]);

  const type = work.venue ? (isConference ? 'inproceedings' : 'article') : 'misc';
  const key = bibtexKeyFor(work);
  const body = fields.map(([name, value]) => `  ${name} = {${value}}`).join(',\n');
  return body ? `@${type}{${key},\n${body}\n}` : `@${type}{${key}\n}`;
}

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '0.0.0.0' || host === '::1' || host === '::' || host === '0:0:0:0:0:0:0:1') return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
  }
  if (host.includes(':')) {
    // IPv6 literal: reject loopback, link-local (fe80::), unique-local (fc/fd), IPv4-mapped (::ffff:)
    if (/^(fe80|fc|fd)/i.test(host) || /^::ffff:/i.test(host)) return true;
  }
  if (!host.includes('.') && !host.includes(':')) return true;
  return false;
}

/**
 * Validate an external open-access PDF URL.
 * Only clean https URLs on public hosts without credentials are accepted.
 */
export function sanitizeHttpsPdfUrl(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const raw = input.trim();
  if (!raw || raw.length > 2048) return undefined;
  if (/\s/.test(raw)) return undefined;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:') return undefined;
  if (parsed.username || parsed.password) return undefined;
  if (!parsed.hostname || isPrivateHostname(parsed.hostname)) return undefined;
  return parsed.toString();
}

export function isSafeHttpsPdfUrl(input: unknown): boolean {
  return sanitizeHttpsPdfUrl(input) !== undefined;
}

/** Build a validated https://doi.org/<doi> fallback link from a normalized DOI. */
export function safeDoiUrl(doi: unknown): string | undefined {
  if (typeof doi !== 'string') return undefined;
  const normalized = DoiExtractor.normalizeDoi(doi);
  if (!normalized) return undefined;
  return sanitizeHttpsPdfUrl(`https://doi.org/${normalized}`);
}

function compareNumberValues(a: number | undefined, b: number | undefined, direction: CitationSortDirection): number {
  const hasA = typeof a === 'number' && Number.isFinite(a);
  const hasB = typeof b === 'number' && Number.isFinite(b);
  if (!hasA && !hasB) return 0;
  if (!hasA) return 1;
  if (!hasB) return -1;
  return direction === 'asc' ? a - b : b - a;
}

export function sortCitationWorks(
  works: CitationWork[],
  sortBy: CitationSortKey,
  direction: CitationSortDirection = 'desc'
): CitationWork[] {
  return works
    .map((work, index) => ({ work, index }))
    .sort((a, b) => {
      const av = sortBy === 'year' ? a.work.year : a.work.citedByCount;
      const bv = sortBy === 'year' ? b.work.year : b.work.citedByCount;
      const cmp = compareNumberValues(av, bv, direction);
      return cmp !== 0 ? cmp : a.index - b.index;
    })
    .map(({ work }) => work);
}

function yearFromLocalText(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const match = text.match(/\b(18\d{2}|19\d{2}|20\d{2})\b/);
  return match ? Number(match[1]) : undefined;
}

export function sortCitationEntries(
  entries: CitationEntry[],
  sortBy: CitationSortKey,
  direction: CitationSortDirection = 'desc'
): CitationEntry[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const av = sortBy === 'year'
        ? (a.entry.work?.year ?? yearFromLocalText(a.entry.local?.text))
        : a.entry.work?.citedByCount;
      const bv = sortBy === 'year'
        ? (b.entry.work?.year ?? yearFromLocalText(b.entry.local?.text))
        : b.entry.work?.citedByCount;
      const cmp = compareNumberValues(av, bv, direction);
      return cmp !== 0 ? cmp : a.index - b.index;
    })
    .map(({ entry }) => entry);
}

export function normalizeTitle(title: string): string {
  return String(title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Deduplicate online works by id / DOI / normalized title+year, preserving first occurrence. */
export function dedupeCitationWorks(works: CitationWork[]): CitationWork[] {
  const seen = new Set<string>();
  const result: CitationWork[] = [];
  for (const work of works) {
    if (!work) continue;
    const keys: string[] = [];
    if (work.id) keys.push(`id:${work.id.toLowerCase()}`);
    if (work.doi) keys.push(`doi:${work.doi.toLowerCase()}`);
    const title = normalizeTitle(work.title || '');
    if (title) keys.push(`title:${title}:${work.year ?? ''}`);
    if (keys.some((k) => seen.has(k))) continue;
    for (const key of keys) seen.add(key);
    result.push(work);
  }
  return result;
}

/** Detect duplicate citation keys in the original PDF.js bibliography array (do not silently overwrite). */
export function findDuplicateLocalKeys(entries: ReadonlyArray<{ key: string }>): string[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = String(entry.key);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].filter(([, count]) => count > 1).map(([key]) => key);
}

export function indexLocalBibliography(
  entries: ReadonlyArray<{ key: string; text: string; pageNumber: number }>
): LocalBibliographyEntry[] {
  return entries.map((entry, index) => ({
    key: String(entry.key),
    text: String(entry.text || ''),
    pageNumber: Number(entry.pageNumber) || 1,
    index
  }));
}

export interface LocalWorkMatch {
  index: number;
  key: string;
  work: CitationWork;
  method: CitationMatchMethod;
}

function tokenSet(text: string): Set<string> {
  return new Set(normalizeTitle(text).split(' ').filter((token) => token.length > 1));
}

function diceCoefficient(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const token of a) if (b.has(token)) overlap += 1;
  return (2 * overlap) / (a.size + b.size);
}

function workYearString(work: CitationWork): string {
  return work.year !== undefined && Number.isFinite(work.year) ? String(work.year) : '';
}

function authorFamilyName(author: string): string {
  const trimmed = String(author || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes(',')) return normalizeTitle(trimmed.split(',')[0]).replace(/\s+/g, '');
  const parts = trimmed.split(/\s+/);
  return normalizeTitle(parts[parts.length - 1]).replace(/\s+/g, '');
}

function workMatchesAuthorYear(work: CitationWork, key: string): boolean {
  const match = key.match(/^([a-z][a-z'-]+)-(\d{4})([a-z]?)$/i);
  if (!match) return false;
  const localAuthor = normalizeTitle(match[1]).replace(/\s+/g, '');
  const localYear = match[2];
  const workYear = workYearString(work);
  if (!workYear || workYear !== localYear) return false;
  const authors = work.authors || [];
  if (authors.length === 0) return false;
  const first = authorFamilyName(authors[0]);
  if (!first) return false;
  return first === localAuthor || first.includes(localAuthor) || localAuthor.includes(first);
}

/**
 * Match local PDF.js bibliography anchors to online works.
 * Never maps by array order: only exact DOI/arXiv matches or unique high-confidence title / author-year matches.
 */
export function matchLocalEntriesToWorks(
  localEntries: ReadonlyArray<LocalBibliographyEntry>,
  works: ReadonlyArray<CitationWork>
): LocalWorkMatch[] {
  const matches: LocalWorkMatch[] = [];
  const usedLocal = new Set<number>();
  const usedWork = new Set<number>();

  const getIndex = (entry: LocalBibliographyEntry, fallback: number) =>
    typeof entry.index === 'number' ? entry.index : fallback;

  // Pass 1: exact DOI match
  for (let i = 0; i < localEntries.length; i++) {
    const local = localEntries[i];
    const localIndex = getIndex(local, i);
    const localDoi = DoiExtractor.extractDoi(local.text)?.toLowerCase();
    if (!localDoi) continue;
    const candidates: number[] = [];
    for (let j = 0; j < works.length; j++) {
      const workDoi = DoiExtractor.normalizeDoi(works[j].doi)?.toLowerCase();
      if (workDoi && workDoi === localDoi) candidates.push(j);
    }
    if (candidates.length >= 1) {
      const j = candidates[0];
      if (usedWork.has(j)) continue;
      usedLocal.add(i);
      usedWork.add(j);
      matches.push({ index: localIndex, key: local.key, work: works[j], method: 'doi' });
    }
  }

  // Pass 2: exact arXiv ID match
  for (let i = 0; i < localEntries.length; i++) {
    if (usedLocal.has(i)) continue;
    const local = localEntries[i];
    const localIndex = getIndex(local, i);
    const localArxiv = DoiExtractor.extractArxivId(local.text)?.toLowerCase();
    if (!localArxiv) continue;
    const candidates: number[] = [];
    for (let j = 0; j < works.length; j++) {
      if (usedWork.has(j)) continue;
      const workArxiv = DoiExtractor.extractArxivId(works[j].arxivId || '')?.toLowerCase();
      if (workArxiv && workArxiv === localArxiv) candidates.push(j);
    }
    if (candidates.length === 1) {
      const j = candidates[0];
      usedLocal.add(i);
      usedWork.add(j);
      matches.push({ index: localIndex, key: local.key, work: works[j], method: 'arxiv' });
    }
  }

  // Pass 3: unique high-confidence title match
  for (let i = 0; i < localEntries.length; i++) {
    if (usedLocal.has(i)) continue;
    const local = localEntries[i];
    const localIndex = getIndex(local, i);
    const localNorm = normalizeTitle(local.text);
    if (localNorm.length < 20) continue;
    const localTokens = tokenSet(local.text);
    const candidates: number[] = [];
    for (let j = 0; j < works.length; j++) {
      if (usedWork.has(j)) continue;
      const workTitle = normalizeTitle(works[j].title || '');
      if (workTitle.length < 12) continue;
      const containsTitle = localNorm.includes(workTitle);
      const workTokens = tokenSet(workTitle);
      const similar = workTokens.size >= 4 && diceCoefficient(localTokens, workTokens) >= 0.82;
      if (containsTitle || similar) candidates.push(j);
    }
    if (candidates.length === 1) {
      const j = candidates[0];
      usedLocal.add(i);
      usedWork.add(j);
      matches.push({ index: localIndex, key: local.key, work: works[j], method: 'title' });
    }
  }

  // Pass 4: unique author-year match (only when exactly one online work matches)
  for (let i = 0; i < localEntries.length; i++) {
    if (usedLocal.has(i)) continue;
    const local = localEntries[i];
    const localIndex = getIndex(local, i);
    const candidates: number[] = [];
    for (let j = 0; j < works.length; j++) {
      if (usedWork.has(j)) continue;
      if (workMatchesAuthorYear(works[j], local.key)) candidates.push(j);
    }
    if (candidates.length === 1) {
      const j = candidates[0];
      usedLocal.add(i);
      usedWork.add(j);
      matches.push({ index: localIndex, key: local.key, work: works[j], method: 'author-year' });
    }
  }

  return matches.sort((a, b) => a.index - b.index);
}

export function workKey(work: CitationWork): string {
  if (work.doi) return work.doi;
  if (work.id) {
    const short = work.id.split('/').pop();
    return short || work.id;
  }
  return work.title || 'unknown';
}

function mergeLocalBibliographyWithMatches(
  localEntries: ReadonlyArray<LocalBibliographyEntry>,
  works: ReadonlyArray<CitationWork>,
  llmWorks?: Record<string, CitationWork>
): { entries: CitationEntry[]; matches: LocalWorkMatch[] } {
  const matches = matchLocalEntriesToWorks(localEntries, works);
  const byIndex = new Map<number, LocalWorkMatch>();
  for (const match of matches) byIndex.set(match.index, match);

  const entries = localEntries.map((entry, fallbackIndex) => {
    const localIndex = typeof entry.index === 'number' ? entry.index : fallbackIndex;
    const match = byIndex.get(localIndex);
    const llmWork = llmWorks?.[String(localIndex)];
    const work = match?.work ?? llmWork;
    return {
      key: entry.key,
      local: { ...entry, index: localIndex },
      ...(work ? { work } : {}),
      ...(match ? { matchMethod: match.method } : llmWork ? { matchMethod: 'llm' as const } : {}),
      ...(llmWork && !match ? { llmParsed: true } : {})
    };
  });
  return { entries, matches };
}

/** Build citation entries from local anchors + matched online metadata (local array order is authoritative). */
export function mergeLocalBibliographyWithWorks(
  localEntries: ReadonlyArray<LocalBibliographyEntry>,
  works: ReadonlyArray<CitationWork>,
  llmWorks?: Record<string, CitationWork>
): CitationEntry[] {
  return mergeLocalBibliographyWithMatches(localEntries, works, llmWorks).entries;
}

/**
 * Full reference list builder:
 * - when local bibliography exists, local entries remain the authoritative anchors (duplicates preserved)
 * - unmatched online works are appended as online-only entries (never mapped onto local keys by order)
 * - when no local bibliography exists, online works are listed directly
 */
export function buildReferenceEntries(
  localEntries: ReadonlyArray<LocalBibliographyEntry>,
  works: ReadonlyArray<CitationWork>,
  llmWorks?: Record<string, CitationWork>
): CitationEntry[] {
  const dedupedWorks = dedupeCitationWorks([...works]);
  if (localEntries.length === 0) {
    return dedupedWorks.map((work) => ({
      key: workKey(work),
      work,
      matchMethod: undefined
    }));
  }
  const { entries: merged, matches } = mergeLocalBibliographyWithMatches(localEntries, dedupedWorks, llmWorks);
  const matchedIds = new Set(matches.map((m) => m.work.id));
  const matchedDois = new Set(matches.map((m) => m.work.doi?.toLowerCase()).filter(Boolean) as string[]);
  const unmatched = dedupedWorks.filter((work) => {
    if (matchedIds.has(work.id)) return false;
    if (work.doi && matchedDois.has(work.doi.toLowerCase())) return false;
    return true;
  });
  return [
    ...merged,
    ...unmatched.map((work) => ({
      key: workKey(work),
      work
    }))
  ];
}
