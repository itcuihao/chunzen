/**
 * Best-effort journal cover URL resolver (pure, non-blocking).
 * Returns validated HTTPS cover image URLs for publishers with stable cover CDNs.
 * UI consumers should always attach an `onError` fallback to hide unavailable covers gracefully.
 */

export interface JournalCoverInput {
  issn?: string;
  eissn?: string;
  doi?: string;
  publisher?: string;
}

function normalizeIssnCompact(issn: string | undefined): string | undefined {
  if (!issn || typeof issn !== 'string') return undefined;
  const cleaned = issn.trim().toUpperCase().replace(/[^0-9X]/g, '');
  if (!/^\d{7}[\dX]$/.test(cleaned)) return undefined;
  return cleaned;
}

function isElsevierFamily(input: JournalCoverInput): boolean {
  const doi = (input.doi || '').trim().toLowerCase();
  if (doi.startsWith('10.1016/')) return true;
  const publisher = (input.publisher || '').toLowerCase();
  return /\b(?:elsevier|cell\s+press|lancet|academic\s+press|north-holland|pergamon)\b/i.test(publisher);
}

function extractSpringerNatureJournalId(doi: string | undefined): string | undefined {
  if (!doi || typeof doi !== 'string') return undefined;
  const trimmed = doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
  // Matches Nature / Springer / BMC numeric journal IDs such as:
  // 10.1038/s41586-021-03819-2 -> 41586
  // 10.1007/s11104-022-05432-1 -> 11104
  // 10.1186/s13059-023-02912-x -> 13059
  const match = trimmed.match(/^10\.(?:1038|1007|1186)\/s(\d{4,5})-/i);
  return match?.[1];
}

/**
 * Resolve a best-effort HTTPS journal cover image URL from journal/paper metadata.
 */
export function resolveJournalCoverUrl(input: JournalCoverInput): string | undefined {
  // 1. Elsevier / ScienceDirect / Cell Press / Lancet public cover CDN (verified HTTP 200 by ISSN)
  if (isElsevierFamily(input)) {
    const compactIssn = normalizeIssnCompact(input.issn) || normalizeIssnCompact(input.eissn);
    if (compactIssn) {
      return `https://ars.els-cdn.com/content/image/X${compactIssn}.jpg`;
    }
  }

  // 2. Springer Nature / Nature / BMC journal cover CDN by journal ID extracted from DOI
  const snJournalId = extractSpringerNatureJournalId(input.doi);
  if (snJournalId) {
    return `https://media.springernature.com/w158/springer-static/cover-hires/journal/${snJournalId}`;
  }

  return undefined;
}
