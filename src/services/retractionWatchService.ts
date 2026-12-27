/**
 * Retraction Watch offline 4-state index service (no vscode dependency).
 *
 * Parses Retraction Watch GitLab CSV files locally into a compact DOI map
 * and produces neutral, factual status metadata plus a neutral PubPeer lookup URL.
 */

import type {
  RetractionIndexMeta,
  RetractionStatus,
  RetractionWatchEntry
} from '../types/models';

export const MAX_RETRACTION_CSV_BYTES = 50 * 1024 * 1024; // 50 MiB cap

export interface RetractionIndexSnapshot {
  version: 1;
  updatedAt: number;
  sourceName?: string;
  entries: Record<string, RetractionWatchEntry>;
}

const STRICT_DOI_RE = /^10\.\d{4,9}\/\S+$/i;

/** Normalize and strictly validate a DOI for exact offline lookup. */
export function normalizeRetractionDoi(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let value = raw.trim().toLowerCase();
  if (!value) return undefined;
  value = value
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  if (!value || value === 'unavailable' || value === 'n/a') return undefined;
  if (!STRICT_DOI_RE.test(value)) return undefined;
  return value;
}

/** Build a neutral PubPeer search link (never asserts misconduct). */
export function buildNeutralPubPeerUrl(input: { doi?: string; title?: string }): string | undefined {
  const doi = normalizeRetractionDoi(input.doi);
  if (doi) {
    return `https://pubpeer.com/search?q=${encodeURIComponent(doi)}`;
  }
  const title = input.title?.trim();
  if (title && title.length >= 8) {
    return `https://pubpeer.com/search?q=${encodeURIComponent(Array.from(title).slice(0, 140).join(''))}`;
  }
  return undefined;
}

/**
 * Strictly classify Retraction Watch `RetractionNature` using an allowlist.
 * Returns `null` for blank or unrecognized values (never defaults to `'retracted'`).
 */
export function classifyRetractionNature(
  nature: string | undefined
): Exclude<RetractionStatus, 'clear' | 'unknown'> | null {
  const lower = (nature || '').trim().toLowerCase();
  if (!lower) return null;
  if (/\b(?:correction|erratum|corrigendum|reinstatement)\b/i.test(lower)) {
    return 'corrected';
  }
  if (/\bconcern\b/i.test(lower)) {
    return 'expression-of-concern';
  }
  if (/\bretraction\b/i.test(lower)) {
    return 'retracted';
  }
  return null;
}

const STATUS_SEVERITY: Record<Exclude<RetractionStatus, 'clear' | 'unknown'>, number> = {
  retracted: 3,
  'expression-of-concern': 2,
  corrected: 1
};

/** Stream rows, recovering at the next line if a quoted record is malformed. */
export function forEachCsvRow(csvText: string, onRow: (row: string[]) => void): { malformedTrailingQuote: boolean } {
  let malformedTrailingQuote = false;
  if (Buffer.byteLength(csvText, 'utf8') > MAX_RETRACTION_CSV_BYTES) {
    throw new RangeError('csv-too-large');
  }
  let start = csvText.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (start < csvText.length) {
    const row: string[] = [];
    let field = start;
    let quoted = csvText[field] === '"';
    let inQuotes = quoted;
    let nextLine = -1;
    // Bound malformed records while allowing ordinary multiline fields.
    for (let i = start + Number(quoted); i <= csvText.length && i - start <= 1024 * 1024 && row.length < 1024; i++) {
      const ch = csvText[i];
      const end = ch === '\r' || ch === '\n' || ch === undefined;
      if (end && nextLine < 0) nextLine = i + 1;
      if (inQuotes) {
        if (ch === undefined) malformedTrailingQuote = true;
        if (ch !== '"') continue;
        if (csvText[i + 1] === '"') i++;
        else inQuotes = false;
        continue;
      }
      if (!end && ch !== ',') {
        if (quoted || ch === '"') break;
        continue;
      }
      row.push(quoted ? csvText.slice(field + 1, i - 1).replace(/""/g, '"') : csvText.slice(field, i));
      if (end) {
        if (row.some(cell => cell.length)) onRow(row);
        nextLine = i + 1;
        break;
      }
      field = i + 1;
      quoted = csvText[field] === '"';
      inQuotes = quoted;
      if (quoted) i++;
    }
    if (nextLine < 0) {
      while (start < csvText.length && csvText[start] !== '\n' && csvText[start] !== '\r') start++;
      nextLine = start + 1;
    }
    start = nextLine;
  }
  return { malformedTrailingQuote };
}

/** Convenience wrapper returning parsed CSV rows (primarily for unit tests). */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  forEachCsvRow(csvText, (row) => rows.push(row));
  return rows;
}

function findColumnIndex(headers: string[], candidates: string[]): number {
  const normalized = headers.map((h) => h.trim().toLowerCase());
  for (const name of candidates) {
    const idx = normalized.indexOf(name.toLowerCase());
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * Build a deduplicated offline index from Retraction Watch GitLab CSV text.
 * Strictly requires `OriginalPaperDOI` and `RetractionNature` columns so arbitrary
 * CSV files can never mislabel normal papers as retracted.
 */
export function buildRetractionWatchIndexFromCsv(
  csvText: string,
  sourceName?: string,
  now = Date.now()
): RetractionIndexSnapshot {
  const entries: Record<string, RetractionWatchEntry> = {};
  let columnCount = 0;
  let doiIdx = -1;
  let natureIdx = -1;
  let titleIdx = -1;
  let journalIdx = -1;
  let reasonIdx = -1;
  let retractionDateIdx = -1;
  let originalDateIdx = -1;
  let recordIdIdx = -1;

  forEachCsvRow(csvText, (cols) => {
    if (!columnCount) {
      columnCount = cols.length;
      doiIdx = findColumnIndex(cols, ['OriginalPaperDOI']);
      natureIdx = findColumnIndex(cols, ['RetractionNature']);
      titleIdx = findColumnIndex(cols, ['Title']);
      journalIdx = findColumnIndex(cols, ['Journal']);
      reasonIdx = findColumnIndex(cols, ['Reason']);
      retractionDateIdx = findColumnIndex(cols, ['RetractionDate']);
      originalDateIdx = findColumnIndex(cols, ['OriginalPaperDate']);
      recordIdIdx = findColumnIndex(cols, ['Record ID', 'record_id']);
      return;
    }

    if (doiIdx < 0 || natureIdx < 0 || cols.length !== columnCount) return;

    const doi = normalizeRetractionDoi(cols[doiIdx]);
    if (!doi) return;

    const nature = (cols[natureIdx] || '').trim();
    const status = classifyRetractionNature(nature);
    if (!status) return;

    const next: RetractionWatchEntry = {
      doi,
      status,
      nature,
      title: (titleIdx >= 0 ? cols[titleIdx] : undefined)?.trim() || undefined,
      journal: (journalIdx >= 0 ? cols[journalIdx] : undefined)?.trim() || undefined,
      reason: (reasonIdx >= 0 ? cols[reasonIdx] : undefined)?.trim() || undefined,
      retractionDate: (retractionDateIdx >= 0 ? cols[retractionDateIdx] : undefined)?.trim() || undefined,
      originalPaperDate: (originalDateIdx >= 0 ? cols[originalDateIdx] : undefined)?.trim() || undefined,
      recordId: (recordIdIdx >= 0 ? cols[recordIdIdx] : undefined)?.trim() || undefined
    };

    const existing = entries[doi];
    if (!existing || STATUS_SEVERITY[next.status] >= STATUS_SEVERITY[existing.status]) {
      entries[doi] = next;
    }
  });

  return {
    version: 1,
    updatedAt: now,
    sourceName,
    entries
  };
}

export class RetractionWatchService {
  private entries = new Map<string, RetractionWatchEntry>();
  private updatedAt?: number;
  private sourceName?: string;

  public loadSnapshot(snapshot: RetractionIndexSnapshot | null | undefined): void {
    this.entries.clear();
    if (!snapshot || !snapshot.entries || typeof snapshot.entries !== 'object') {
      this.updatedAt = undefined;
      this.sourceName = undefined;
      return;
    }
    for (const [key, value] of Object.entries(snapshot.entries)) {
      const doi = normalizeRetractionDoi(key || value?.doi);
      if (!doi || !value) continue;
      this.entries.set(doi, { ...value, doi });
    }
    this.updatedAt = snapshot.updatedAt;
    this.sourceName = snapshot.sourceName;
  }

  public getMeta(): RetractionIndexMeta {
    let retractedCount = 0;
    let concernCount = 0;
    let correctedCount = 0;
    for (const entry of this.entries.values()) {
      if (entry.status === 'retracted') retractedCount++;
      else if (entry.status === 'expression-of-concern') concernCount++;
      else if (entry.status === 'corrected') correctedCount++;
    }
    return {
      loaded: this.entries.size > 0,
      entryCount: this.entries.size,
      retractedCount,
      concernCount,
      correctedCount,
      updatedAt: this.updatedAt,
      sourceName: this.sourceName
    };
  }

  public lookup(doi: string | undefined): { status: RetractionStatus; entry?: RetractionWatchEntry } {
    if (this.entries.size === 0) return { status: 'unknown' };
    const normalized = normalizeRetractionDoi(doi);
    if (!normalized) return { status: 'unknown' };
    const entry = this.entries.get(normalized);
    if (!entry) return { status: 'clear' };
    return { status: entry.status, entry };
  }
}
