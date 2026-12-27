// Paper triage persistence service. Uses an injectable minimal storage adapter
// (production: vscode.ExtensionContext.globalState) so it stays testable without vscode.

import type {
  PaperSkim,
  PaperTriageRecord,
  TriageDecision,
} from '../types/models';
import type { TargetLanguage } from './engines/targetLanguages';
import { normalizeTriageComment } from './paperTriageExtractor';

export const PAPER_TRIAGE_STORAGE_KEY = 'chunzen.paperTriage.records';
export const MAX_TRIAGE_RECORDS = 200;

export interface TriageStorage {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void> | Promise<void> | void;
}

export interface TriageIdentity {
  pdfUri: string;
  fingerprint?: string;
}

export interface TriagePatch {
  decision?: TriageDecision | null;
  comment?: string;
}

export interface TriageSaveResult {
  ok: boolean;
  record?: PaperTriageRecord;
  errorCode?: 'save-failed';
}

function isDecision(value: unknown): value is TriageDecision {
  return value === 'skip' || value === 'skim' || value === 'read-later';
}

function cloneSkim(skim: PaperSkim): PaperSkim {
  return {
    problem: skim.problem,
    method: skim.method,
    results: skim.results,
    limitations: skim.limitations,
  };
}

function cloneRecord(record: PaperTriageRecord): PaperTriageRecord {
  const skims: Partial<Record<TargetLanguage, PaperSkim>> = {};
  if (record.skims && typeof record.skims === 'object') {
    for (const [lang, skim] of Object.entries(record.skims)) {
      if (skim && typeof skim === 'object') {
        skims[lang as TargetLanguage] = cloneSkim(skim as PaperSkim);
      }
    }
  }
  return {
    pdfUri: record.pdfUri,
    ...(record.pdfFingerprint ? { pdfFingerprint: record.pdfFingerprint } : {}),
    decision: record.decision ?? null,
    ...(record.decisionExplicit !== undefined ? { decisionExplicit: record.decisionExplicit } : {}),
    comment: typeof record.comment === 'string' ? record.comment : '',
    ...(record.commentExplicit !== undefined ? { commentExplicit: record.commentExplicit } : {}),
    skims,
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0,
  };
}

function normalizeStoredRecords(raw: unknown): PaperTriageRecord[] {
  if (!Array.isArray(raw)) return [];
  const result: PaperTriageRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Partial<PaperTriageRecord>;
    if (typeof record.pdfUri !== 'string' || !record.pdfUri) continue;
    result.push(cloneRecord({
      pdfUri: record.pdfUri,
      pdfFingerprint: typeof record.pdfFingerprint === 'string' && record.pdfFingerprint.trim()
        ? record.pdfFingerprint.trim()
        : undefined,
      decision: isDecision(record.decision) ? record.decision : null,
      decisionExplicit: record.decisionExplicit === true ? true : undefined,
      comment: normalizeTriageComment(record.comment || ''),
      commentExplicit: record.commentExplicit === true ? true : undefined,
      skims: (record.skims && typeof record.skims === 'object' ? record.skims : {}) as Partial<Record<TargetLanguage, PaperSkim>>,
      updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0,
    }));
  }
  return result;
}

export class PaperTriageService {
  private cache: PaperTriageRecord[] | null = null;
  private saveQueue: Promise<void> = Promise.resolve();
  private readonly storage: TriageStorage;

  constructor(storage: TriageStorage) {
    this.storage = storage;
  }

  private ensureLoaded(): PaperTriageRecord[] {
    if (this.cache === null) {
      const stored = this.storage.get<unknown>(PAPER_TRIAGE_STORAGE_KEY, []);
      this.cache = normalizeStoredRecords(stored);
    }
    return this.cache;
  }

  private findRecordIndex(records: PaperTriageRecord[], identity: TriageIdentity): number {
    const fp = identity.fingerprint?.trim();
    if (fp) {
      const byFingerprint = records.findIndex(r => r.pdfFingerprint === fp);
      if (byFingerprint !== -1) return byFingerprint;
      return records.findIndex(r => r.pdfUri === identity.pdfUri && !r.pdfFingerprint);
    }
    return records.findIndex(r => r.pdfUri === identity.pdfUri && !r.pdfFingerprint);
  }

  list(): PaperTriageRecord[] {
    return this.ensureLoaded().map(cloneRecord);
  }

  get(pdfUri: string, fingerprint?: string): PaperTriageRecord | undefined {
    const records = this.ensureLoaded();
    const index = this.findRecordIndex(records, { pdfUri, fingerprint });
    return index === -1 ? undefined : cloneRecord(records[index]);
  }

  private ensureRecord(records: PaperTriageRecord[], identity: TriageIdentity): { record: PaperTriageRecord; created: boolean } {
    const fp = identity.fingerprint?.trim();
    const index = this.findRecordIndex(records, identity);
    if (index !== -1) {
      const record = records[index];
      // Migrate a URI-only fallback record to the known fingerprint.
      if (fp && !record.pdfFingerprint) {
        record.pdfFingerprint = fp;
        record.pdfUri = identity.pdfUri;
      }
      return { record, created: false };
    }
    const record: PaperTriageRecord = {
      pdfUri: identity.pdfUri,
      ...(fp ? { pdfFingerprint: fp } : {}),
      decision: null,
      comment: '',
      skims: {},
      updatedAt: Date.now(),
    };
    records.push(record);
    this.enforceRecordLimit(records, record);
    return { record, created: true };
  }

  private enforceRecordLimit(records: PaperTriageRecord[], protectedRecord: PaperTriageRecord): void {
    if (records.length <= MAX_TRIAGE_RECORDS) return;
    // Prefer evicting untouched records (no user triage decision/comment).
    for (let i = 0; i < records.length && records.length > MAX_TRIAGE_RECORDS; i++) {
      const candidate = records[i];
      if (candidate === protectedRecord) continue;
      if (!candidate.decisionExplicit && !candidate.commentExplicit && !candidate.decision && !candidate.comment) {
        records.splice(i, 1);
        i -= 1;
      }
    }
    // Still over limit: drop cached skims from the oldest records, never user triage decisions.
    for (let i = 0; i < records.length && records.length > MAX_TRIAGE_RECORDS; i++) {
      const candidate = records[i];
      if (candidate === protectedRecord) continue;
      if (candidate.skims && Object.keys(candidate.skims).length > 0) {
        candidate.skims = {};
      }
    }
  }

  private persist(snapshot: PaperTriageRecord[]): Promise<{ ok: boolean; errorCode?: 'save-failed' }> {
    const toPersist = snapshot.map(cloneRecord);
    let settle!: (value: { ok: boolean; errorCode?: 'save-failed' }) => void;
    const result = new Promise<{ ok: boolean; errorCode?: 'save-failed' }>(resolve => {
      settle = resolve;
    });
    const run = async () => {
      try {
        await this.storage.update(PAPER_TRIAGE_STORAGE_KEY, toPersist);
        settle({ ok: true });
      } catch {
        // Never log persisted content or raw error payloads.
        settle({ ok: false, errorCode: 'save-failed' });
      }
    };
    this.saveQueue = this.saveQueue.then(run, run);
    return result;
  }

  async updateTriage(identity: TriageIdentity, patch: TriagePatch): Promise<TriageSaveResult> {
    const records = this.ensureLoaded();
    const { record } = this.ensureRecord(records, identity);
    if ('decision' in patch) {
      const nextDecision = patch.decision === null ? null : isDecision(patch.decision) ? patch.decision : undefined;
      if (nextDecision !== undefined) {
        record.decision = nextDecision;
        record.decisionExplicit = true;
      }
    }
    if ('comment' in patch && typeof patch.comment === 'string') {
      record.comment = normalizeTriageComment(patch.comment);
      record.commentExplicit = true;
    }
    record.updatedAt = Date.now();
    const snapshot = records.map(cloneRecord);
    const saved = await this.persist(snapshot);
    return saved.ok
      ? { ok: true, record: cloneRecord(record) }
      : { ok: false, record: cloneRecord(record), errorCode: 'save-failed' };
  }

  async putSkim(identity: TriageIdentity, language: TargetLanguage, skim: PaperSkim): Promise<TriageSaveResult> {
    const records = this.ensureLoaded();
    const { record } = this.ensureRecord(records, identity);
    const skims = record.skims || {};
    skims[language] = cloneSkim(skim);
    record.skims = skims;
    record.updatedAt = Date.now();
    const snapshot = records.map(cloneRecord);
    const saved = await this.persist(snapshot);
    return saved.ok
      ? { ok: true, record: cloneRecord(record) }
      : { ok: false, record: cloneRecord(record), errorCode: 'save-failed' };
  }

  async resolveFingerprint(pdfUri: string, fingerprint: string): Promise<TriageSaveResult> {
    const fp = fingerprint.trim();
    if (!fp) return { ok: true };
    const records = this.ensureLoaded();
    const fpIndex = records.findIndex(r => r.pdfFingerprint === fp);
    const fallbackIndex = records.findIndex(r => r.pdfUri === pdfUri && !r.pdfFingerprint);
    if (fallbackIndex === -1) {
      return fpIndex === -1 ? { ok: true } : { ok: true, record: cloneRecord(records[fpIndex]) };
    }

    if (fpIndex === -1) {
      const record = records[fallbackIndex];
      record.pdfFingerprint = fp;
      record.pdfUri = pdfUri;
      record.updatedAt = Date.now();
      const saved = await this.persist(records.map(cloneRecord));
      return saved.ok
        ? { ok: true, record: cloneRecord(record) }
        : { ok: false, record: cloneRecord(record), errorCode: 'save-failed' };
    }

    const target = records[fpIndex];
    const fallback = records[fallbackIndex];
    if (!target.decisionExplicit && fallback.decisionExplicit) {
      target.decision = fallback.decision;
      target.decisionExplicit = true;
    }
    if (!target.commentExplicit && fallback.commentExplicit) {
      target.comment = fallback.comment;
      target.commentExplicit = true;
    }
    const targetSkims = target.skims || {};
    for (const [lang, skim] of Object.entries(fallback.skims || {})) {
      if (skim && !(lang in targetSkims)) {
        targetSkims[lang as TargetLanguage] = cloneSkim(skim as PaperSkim);
      }
    }
    target.skims = targetSkims;
    target.updatedAt = Date.now();
    records.splice(fallbackIndex, 1);

    const saved = await this.persist(records.map(cloneRecord));
    return saved.ok
      ? { ok: true, record: cloneRecord(target) }
      : { ok: false, record: cloneRecord(target), errorCode: 'save-failed' };
  }

  async flush(): Promise<void> {
    await this.saveQueue;
  }
}
