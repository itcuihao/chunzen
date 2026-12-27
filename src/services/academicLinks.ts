/**
 * Builds canonical primary DOI link and secondary third-party academic lookup links.
 * Policy:
 * - DOI (`https://doi.org/<doi>`) is ALWAYS the primary authoritative link to the publisher's Version of Record.
 * - Third-party platforms (PubMed, PubPeer, Google Scholar, Semantic Scholar, OpenAlex, Europe PMC, arXiv)
 *   are secondary reference / discussion links and never replace DOI as the official source.
 */

import { DoiExtractor } from './doiExtractor';
import { buildNeutralPubPeerUrl } from './retractionWatchService';

export type AcademicLinkKind =
  | 'doi'
  | 'pubmed'
  | 'europepmc'
  | 'pubpeer'
  | 'scholar'
  | 'semantic-scholar'
  | 'openalex'
  | 'arxiv';

export interface AcademicLink {
  kind: AcademicLinkKind;
  label: string;
  url: string;
  primary: boolean;
  /** Optional hint key for i18n tooltip (e.g. neutral disclaimer for PubPeer) */
  hintKind?: 'official-doi' | 'third-party' | 'pubpeer-discussion';
}

export interface AcademicLinksInput {
  doi?: string;
  pmid?: string;
  pmcId?: string;
  arxivId?: string;
  openAlexId?: string;
  title?: string;
  pubPeerUrl?: string;
}

function identifierPath(raw: string, hosts: string[]): string | undefined {
  if (!/^https?:\/\//i.test(raw)) return raw;
  try {
    const url = new URL(raw);
    if (!hosts.includes(url.hostname) || url.username || url.password || url.port) return undefined;
    return url.pathname.slice(1).replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

export function normalizePmid(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const id = identifierPath(raw.trim().replace(/^pmid\s*:\s*/i, ''), ['pubmed.ncbi.nlm.nih.gov']);
  return id?.match(/^\d{1,10}$/)?.[0];
}

export function normalizePmcId(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const id = identifierPath(raw.trim(), ['www.ncbi.nlm.nih.gov', 'pmc.ncbi.nlm.nih.gov']);
  return id?.match(/^(?:(?:pmc\/)?articles\/)?(PMC\d+)$/i)?.[1].toUpperCase();
}

export function normalizeOpenAlexId(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const id = identifierPath(raw.trim(), ['openalex.org']);
  return id?.match(/^W\d{4,15}$/i)?.[0].toUpperCase();
}

function validatedPubPeerUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && ['pubpeer.com', 'www.pubpeer.com'].includes(url.hostname)
        && !url.username && !url.password && !url.port) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

export function buildCanonicalDoiUrl(doi: string | undefined | null): string | undefined {
  const normalized = DoiExtractor.normalizeDoi(doi);
  if (!normalized) return undefined;
  return `https://doi.org/${normalized.split('/').map(encodeURIComponent).join('/')}`;
}

export function buildAcademicLinks(input: AcademicLinksInput): {
  primary?: AcademicLink;
  secondary: AcademicLink[];
} {
  const doi = DoiExtractor.normalizeDoi(input.doi);
  const pmid = normalizePmid(input.pmid);
  const pmcId = normalizePmcId(input.pmcId);
  const arxivId = input.arxivId?.trim() || undefined;
  const openAlexId = normalizeOpenAlexId(input.openAlexId);
  const title = input.title?.trim() || undefined;
  const searchQuery = doi || (title ? Array.from(title).slice(0, 140).join('') : undefined);

  const primary: AcademicLink | undefined = doi
    ? {
        kind: 'doi',
        label: 'DOI',
        url: buildCanonicalDoiUrl(doi)!,
        primary: true,
        hintKind: 'official-doi',
      }
    : undefined;

  const secondary: AcademicLink[] = [];

  // 1. PubMed (direct record if PMID is known; otherwise DOI/title search)
  if (pmid) {
    secondary.push({
      kind: 'pubmed',
      label: 'PubMed',
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      primary: false,
      hintKind: 'third-party',
    });
  } else if (doi) {
    secondary.push({
      kind: 'pubmed',
      label: 'PubMed',
      url: `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(doi)}`,
      primary: false,
      hintKind: 'third-party',
    });
  }

  // 2. Europe PMC (when biomedical ID is present)
  if (pmcId) {
    secondary.push({
      kind: 'europepmc',
      label: 'Europe PMC',
      url: `https://europepmc.org/article/PMC/${pmcId}`,
      primary: false,
      hintKind: 'third-party',
    });
  } else if (pmid) {
    secondary.push({
      kind: 'europepmc',
      label: 'Europe PMC',
      url: `https://europepmc.org/article/MED/${pmid}`,
      primary: false,
      hintKind: 'third-party',
    });
  }

  // 3. arXiv (when preprint ID exists)
  if (arxivId) {
    secondary.push({
      kind: 'arxiv',
      label: 'arXiv',
      url: `https://arxiv.org/abs/${encodeURIComponent(arxivId)}`,
      primary: false,
      hintKind: 'third-party',
    });
  }

  // 4. Google Scholar
  if (searchQuery) {
    secondary.push({
      kind: 'scholar',
      label: 'Google Scholar',
      url: `https://scholar.google.com/scholar?q=${encodeURIComponent(searchQuery)}`,
      primary: false,
      hintKind: 'third-party',
    });
  }

  // 5. Semantic Scholar
  if (searchQuery) {
    secondary.push({
      kind: 'semantic-scholar',
      label: 'Semantic Scholar',
      url: `https://www.semanticscholar.org/search?q=${encodeURIComponent(searchQuery)}`,
      primary: false,
      hintKind: 'third-party',
    });
  }

  // 6. OpenAlex
  if (openAlexId) {
    secondary.push({
      kind: 'openalex',
      label: 'OpenAlex',
      url: `https://openalex.org/${openAlexId}`,
      primary: false,
      hintKind: 'third-party',
    });
  } else if (doi) {
    secondary.push({
      kind: 'openalex',
      label: 'OpenAlex',
      url: `https://openalex.org/works?search=${encodeURIComponent(doi)}`,
      primary: false,
      hintKind: 'third-party',
    });
  }

  // 7. PubPeer (neutral post-publication peer review discussion lookup, never an official verdict)
  const pubPeerUrl = validatedPubPeerUrl(input.pubPeerUrl) || buildNeutralPubPeerUrl({ doi, title });
  if (pubPeerUrl) {
    secondary.push({
      kind: 'pubpeer',
      label: 'PubPeer',
      url: pubPeerUrl,
      primary: false,
      hintKind: 'pubpeer-discussion',
    });
  }

  return { primary, secondary };
}
