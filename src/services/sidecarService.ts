import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { PaperTriageRecord, SelectionHighlight } from '../types/models';
import { isTargetLanguage } from './engines/targetLanguages';

interface Sidecar {
  version: 1;
  pdfName: string;
  pdfFingerprint?: string;
  updatedAt: number;
  highlights: SelectionHighlight[];
  triage?: PaperTriageRecord;
}

function validName(name: unknown): name is string {
  return typeof name === 'string' && /^[^/\\\p{Cc}]+\.pdf$/iu.test(name);
}

function validFingerprint(fp: unknown) {
  return fp === undefined || (typeof fp === 'string' && /^[\w-]{1,128}$/.test(fp));
}

export function buildSidecarPath(pdfFsPath: string, fingerprint?: string) {
  const paths = /^[a-z]:[\\/]/i.test(pdfFsPath) ? path.win32 : path;
  const name = paths.basename(pdfFsPath);
  if (!paths.isAbsolute(pdfFsPath) || /(?:^|[\\/])\.\.?(?:[\\/]|$)|\p{Cc}/u.test(pdfFsPath)
    || !validName(name) || !validFingerprint(fingerprint)) throw new Error('Invalid PDF identity');
  const key = fingerprint ?? createHash('sha256').update(name).digest('hex');
  return paths.join(paths.dirname(pdfFsPath), '.chunzen', key + '.json');
}

function record(x: unknown, keys?: string): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x)
    && (!keys || Object.keys(x).every(k => keys.split(' ').includes(k)));
}

function timestamp(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function validHighlight(h: unknown): h is SelectionHighlight {
  return record(h, 'id pdfUri pdfFingerprint pageNumber paragraphId text color note noteUpdatedAt colorUpdatedAt createdAt')
    && typeof h.id === 'string' && !!h.id.trim() && typeof h.pdfUri === 'string' && !!h.pdfUri
    && validFingerprint(h.pdfFingerprint) && typeof h.pageNumber === 'number' && Number.isSafeInteger(h.pageNumber)
    && h.pageNumber >= 1 && typeof h.paragraphId === 'string' && typeof h.text === 'string'
    && typeof h.color === 'string' && ['yellow', 'green', 'blue', 'purple', 'none'].includes(h.color)
    && (h.noteUpdatedAt === undefined || timestamp(h.noteUpdatedAt))
    && (h.colorUpdatedAt === undefined || timestamp(h.colorUpdatedAt))
    && (h.note === undefined || typeof h.note === 'string') && timestamp(h.createdAt);
}

function validTriage(t: unknown): t is PaperTriageRecord {
  const fields = 'problem method results limitations';
  return record(t, 'pdfUri pdfFingerprint decision decisionExplicit comment commentExplicit skims updatedAt')
    && typeof t.pdfUri === 'string' && validFingerprint(t.pdfFingerprint)
    && (t.decision === null || t.decision === 'skip' || t.decision === 'skim' || t.decision === 'read-later')
    && typeof t.comment === 'string' && timestamp(t.updatedAt)
    && [t.commentExplicit, t.decisionExplicit].every(v => v === undefined || typeof v === 'boolean')
    && record(t.skims) && Object.entries(t.skims).every(([lang, skim]) => isTargetLanguage(lang)
      && record(skim, fields) && fields.split(' ').every(k => typeof skim[k] === 'string'));
}

export function parseSidecar(raw: string): Sidecar {
  const data: unknown = JSON.parse(raw);
  if (!record(data, 'version pdfName pdfFingerprint updatedAt highlights triage') || data.version !== 1
    || !validName(data.pdfName) || !validFingerprint(data.pdfFingerprint) || !timestamp(data.updatedAt)
    || !Array.isArray(data.highlights) || !data.highlights.every(validHighlight)
    || (data.triage !== undefined && !validTriage(data.triage))) throw new Error('Invalid sidecar');
  if (data.highlights.some(h => h.pdfFingerprint && h.pdfFingerprint !== data.pdfFingerprint)
    || (data.triage?.pdfFingerprint && data.triage.pdfFingerprint !== data.pdfFingerprint)) {
    throw new Error('Conflicting PDF fingerprint');
  }
  return data as unknown as Sidecar;
}

export function serializeSidecar(data: Sidecar) {
  const raw = JSON.stringify(data, null, 2);
  parseSidecar(raw);
  return raw;
}

export function mergeHighlights(existing: readonly SelectionHighlight[], incoming: readonly SelectionHighlight[]) {
  const byId = new Map<string, SelectionHighlight>();
  for (const item of [...existing, ...incoming]) {
    const old = byId.get(item.id);
    if (!old) {
      byId.set(item.id, item);
      continue;
    }
    const [preferred, other] = item.createdAt > old.createdAt ? [item, old] : [old, item];
    const merged = { ...preferred };
    if ((other.colorUpdatedAt ?? other.createdAt) > (preferred.colorUpdatedAt ?? preferred.createdAt)) {
      merged.color = other.color;
      merged.colorUpdatedAt = other.colorUpdatedAt;
    }
    // Legacy blank notes did not distinguish missing text from an intentional clear.
    if ((other.noteUpdatedAt ?? other.createdAt) > (preferred.noteUpdatedAt ?? preferred.createdAt)) {
      merged.note = other.note;
      merged.noteUpdatedAt = other.noteUpdatedAt;
    } else if (preferred.noteUpdatedAt === undefined && !preferred.note?.trim() && other.note?.trim()) {
      merged.note = other.note;
    }
    byId.set(item.id, merged);
  }
  return [...byId.values()];
}
