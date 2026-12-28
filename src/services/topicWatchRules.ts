/**
 * Pure normalization, shorthand parsing, rule-key generation, and matching helpers
 * for structured topic tracking rules (no vscode dependency).
 */

import type {
  TopicPaper,
  TopicSearchSpec,
  TopicWatchAuthor,
  TopicWatchKind,
  TopicWatchRules
} from '../types/models';

export const MAX_EXCLUDE_TERMS = 20;
export const MAX_WATCH_ISSNS = 10;
export const MAX_WATCH_AUTHORS = 10;
export const MAX_WATCH_KEYWORDS = 12;

const ISSN_COMPACT_RE = /^(\d{4})-?(\d{3})([\dX])$/i;
const DOI_TOKEN_RE = /^10\.\d{4,9}\/\S+$/i;
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Normalize and validate an ISSN using the standard mod-11 check digit.
 * Accepts `0009-8981`, `00098981`, or lowercase `x`. Returns `XXXX-XXXX` or `undefined`.
 */
export function normalizeIssn(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/^issn\s*:\s*/i, '');
  const m = ISSN_COMPACT_RE.exec(trimmed);
  if (!m) return undefined;
  const digits = `${m[1]}${m[2]}${m[3].toUpperCase()}`;
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum += Number(digits[i]) * (8 - i);
  }
  const rem = sum % 11;
  const expected = rem === 0 ? '0' : rem === 1 ? 'X' : String(11 - rem);
  if (digits[7] !== expected) return undefined;
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

/** Normalize a list of ISSNs: validate check digits, dedupe, and cap. */
export function normalizeIssns(raw?: ReadonlyArray<string>): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const issn = normalizeIssn(item);
    if (!issn || seen.has(issn)) continue;
    seen.add(issn);
    out.push(issn);
    if (out.length >= MAX_WATCH_ISSNS) break;
  }
  return out.length ? out : undefined;
}

/** Normalize exclude terms: trim, collapse spaces, case-insensitive dedupe, cap. */
export function normalizeExcludeTerms(raw?: ReadonlyArray<string>): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().replace(/\s+/g, ' ');
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_EXCLUDE_TERMS) break;
  }
  return out.length ? out : undefined;
}

/** Normalize structured author entries: trim name, dedupe by identity/name, cap. */
export function normalizeAuthors(raw?: ReadonlyArray<TopicWatchAuthor | string>): TopicWatchAuthor[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: TopicWatchAuthor[] = [];
  for (const item of raw) {
    const entry: TopicWatchAuthor = typeof item === 'string' ? { name: item } : item;
    if (!entry || typeof entry.name !== 'string') continue;
    const name = entry.name.trim().replace(/\s+/g, ' ');
    if (!name) continue;
    const orcid = typeof entry.orcid === 'string' && entry.orcid.trim() ? entry.orcid.trim() : undefined;
    const openAlexId = typeof entry.openAlexId === 'string' && entry.openAlexId.trim() ? entry.openAlexId.trim() : undefined;
    const semanticScholarId = typeof entry.semanticScholarId === 'string' && entry.semanticScholarId.trim()
      ? entry.semanticScholarId.trim()
      : undefined;
    const key = orcid
      ? `orcid:${orcid.toLowerCase()}`
      : openAlexId
        ? `oa:${openAlexId.toUpperCase()}`
        : semanticScholarId
          ? `s2:${semanticScholarId}`
          : `name:${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      ...(openAlexId ? { openAlexId } : {}),
      ...(semanticScholarId ? { semanticScholarId } : {}),
      ...(orcid ? { orcid } : {})
    });
    if (out.length >= MAX_WATCH_AUTHORS) break;
  }
  return out.length ? out : undefined;
}

/** Normalize keyword chips: trim, collapse spaces, case-insensitive dedupe, cap. */
export function normalizeWatchKeywords(raw?: ReadonlyArray<string>): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const word = item.trim().replace(/\s+/g, ' ');
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(word);
    if (out.length >= MAX_WATCH_KEYWORDS) break;
  }
  return out.length ? out : undefined;
}

/**
 * Parse `-term` and `-"multi word phrase"` exclusion shorthand from NEW user input.
 * Preserves hyphenated words (`Boron-deficiency`, `COVID-19`), DOIs, and ISSNs.
 */
export function parseNegativeShorthand(input: string): {
  positiveQuery: string;
  excludeTerms: string[];
  error?: string;
} {
  const source = String(input ?? '').trim();
  if (!source) return { positiveQuery: '', excludeTerms: [] };

  const positiveTokens: string[] = [];
  const rawExcludes: string[] = [];
  let i = 0;

  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) i++;
    if (i >= source.length) break;

    if (source[i] === '-' && i + 1 < source.length) {
      const next = source[i + 1];
      if (next === '"') {
        const end = source.indexOf('"', i + 2);
        if (end < 0) {
          return {
            positiveQuery: source,
            excludeTerms: normalizeExcludeTerms(rawExcludes) ?? [],
            error: 'unclosed-quote'
          };
        }
        const phrase = source.slice(i + 2, end).trim();
        if (phrase) rawExcludes.push(phrase);
        i = end + 1;
        continue;
      }
      if (!/\s/.test(next)) {
        let j = i + 1;
        while (j < source.length && !/\s/.test(source[j])) j++;
        const token = source.slice(i + 1, j).replace(/^"+|"+$/g, '').trim();
        if (token) rawExcludes.push(token);
        i = j;
        continue;
      }
    }

    if (source[i] === '"') {
      const end = source.indexOf('"', i + 1);
      if (end >= 0) {
        positiveTokens.push(source.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }

    let j = i;
    while (j < source.length && !/\s/.test(source[j])) j++;
    const token = source.slice(i, j);
    if (token && !DOI_TOKEN_RE.test(token)) {
      positiveTokens.push(token);
    } else if (token) {
      positiveTokens.push(token);
    }
    i = j;
  }

  return {
    positiveQuery: positiveTokens.join(' ').trim(),
    excludeTerms: normalizeExcludeTerms(rawExcludes) ?? []
  };
}

export function normalizeWatchKind(kind: unknown): TopicWatchKind | undefined {
  return kind === 'topic' || kind === 'journal' || kind === 'author' ? kind : undefined;
}

export function normalizeTopicRules(rule: TopicWatchRules & { query?: string }): TopicSearchSpec {
  const query = typeof rule.query === 'string' ? rule.query.trim().replace(/\s+/g, ' ') : '';
  const keywords = normalizeWatchKeywords(rule.keywords);
  const excludeTerms = normalizeExcludeTerms(rule.excludeTerms);
  const issns = normalizeIssns(rule.issns);
  const authors = normalizeAuthors(rule.authors);
  const kind = normalizeWatchKind(rule.kind);
  return {
    query,
    ...(kind ? { kind } : {}),
    ...(keywords ? { keywords } : {}),
    ...(excludeTerms ? { excludeTerms } : {}),
    ...(issns ? { issns } : {}),
    ...(authors ? { authors } : {})
  };
}

export function hasPositiveCondition(rule: TopicWatchRules & { query?: string }): boolean {
  const norm = normalizeTopicRules(rule);
  return Boolean(norm.query || norm.issns?.length || norm.authors?.length);
}

/**
 * Deterministic semantic rule key used for deduplication and baseline reset detection.
 * Excludes display/scheduling metadata (`label`, `pinned`, `autoCheck`, `sort`, timestamps).
 */
export function getTopicRuleKey(rule: TopicWatchRules & { query?: string }): string {
  const norm = normalizeTopicRules(rule);
  const exclude = (norm.excludeTerms ?? []).map((t) => t.toLowerCase()).sort();
  const issns = (norm.issns ?? []).slice().sort();
  const authors = (norm.authors ?? [])
    .map((a) =>
      a.orcid
        ? `orcid:${a.orcid.toLowerCase()}`
        : a.openAlexId
          ? `oa:${a.openAlexId.toUpperCase()}`
          : a.semanticScholarId
            ? `s2:${a.semanticScholarId}`
            : `name:${a.name.toLowerCase()}`
    )
    .sort();
  return JSON.stringify([norm.query.toLowerCase(), exclude, issns, authors]);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesSingleTerm(haystack: string, rawTerm: string): boolean {
  const term = rawTerm.trim().replace(/\s+/g, ' ');
  if (!term) return false;
  if (CJK_RE.test(term)) {
    return haystack.toLowerCase().includes(term.toLowerCase());
  }
  const pattern = escapeRegExp(term).replace(/\s+/g, '\\s+');
  const re = new RegExp(`(?<![a-z0-9])${pattern}(?![a-z0-9])`, 'i');
  return re.test(haystack);
}

/**
 * Return true if the paper's title or abstract hits any exclude term.
 * Never checks author names or venue so legitimate authors/journals aren't dropped.
 */
export function matchesExcludeTerms(
  paper: Pick<TopicPaper, 'title' | 'abstract'>,
  excludeTerms?: ReadonlyArray<string>
): boolean {
  if (!excludeTerms?.length) return false;
  const text = [paper.title || '', paper.abstract || ''].join('\n').normalize('NFKC');
  return excludeTerms.some((term) => matchesSingleTerm(text, term.normalize('NFKC')));
}

function normalizeAuthorCompareName(name: string): string {
  return name.trim().toLowerCase().replace(/[.,]+/g, ' ').replace(/\s+/g, ' ');
}

/**
 * Match target authors against the FULL author name list (call before truncating display authors).
 */
export function matchesAuthorList(
  fullAuthors: ReadonlyArray<string>,
  targetAuthors?: ReadonlyArray<TopicWatchAuthor>
): boolean {
  if (!targetAuthors?.length) return true;
  if (!fullAuthors.length) return false;
  const normalizedFull = fullAuthors.map(normalizeAuthorCompareName);
  return targetAuthors.some((target) => {
    const tName = normalizeAuthorCompareName(target.name);
    if (!tName) return false;
    return normalizedFull.some((candidate) => candidate === tName);
  });
}

/**
 * Match exact normalized ISSNs when metadata is present.
 * Preserves records already verified by a server-side ISSN filter when response omitted ISSN.
 */
export function matchesIssnList(
  paperIssns: ReadonlyArray<string> | undefined,
  targetIssns: ReadonlyArray<string> | undefined,
  verifiedByServer = false
): boolean {
  if (!targetIssns?.length) return true;
  const normalizedPaper = normalizeIssns(paperIssns);
  if (!normalizedPaper?.length) return verifiedByServer;
  const set = new Set(normalizedPaper);
  return targetIssns.some((issn) => {
    const norm = normalizeIssn(issn);
    return norm ? set.has(norm) : false;
  });
}
