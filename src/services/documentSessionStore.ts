// Pure module: per-document session state isolation (no vscode dependency)

import type {
  CitationDocumentState,
  CitationWork,
  JournalInfo,
  PaperSkimSource,
  PaperTriageRecord,
  TriageCaption,
  TriageDecision,
  TriageScanState,
} from '../types/models';
import type { TargetLanguage } from '../types/config';
import type { LayoutProfileId, ResolvedLayoutProfileId } from '../webviews/pdfViewer/layoutProfiles';
import type {
  ExportDocMessage,
  SyncBibliographyMessage,
  SyncPageTextMessage,
  TriageCaptionTranslationState,
} from '../types/messages';
import {
  protectMathAndCitations,
  restoreMathAndCitations,
  protectTextWithPlaceholders,
} from '../webviews/sidePanel/textProcessing';

export type SessionPageText = Omit<SyncPageTextMessage, 'type'>;
export type SessionBibliography = SyncBibliographyMessage['bibliography'];
export type SessionExportConfig = Omit<ExportDocMessage, 'type'> & {
  targetLanguage: TargetLanguage;
  languageEpoch: number;
};

export interface PendingExportResult {
  requestId: number;
  content: string;
  fileName: string;
}

export interface TriagePendingPatch {
  decision?: TriageDecision | null;
  comment?: string;
  decisionSeq?: number;
  commentSeq?: number;
}

export interface DocumentSession {
  lastPageText: SessionPageText | null;
  lastJournalInfo: JournalInfo | null;
  lastPaperKeywords: string[];
  lastBibliography: SessionBibliography;
  exportConfig: SessionExportConfig | null;
  exportRequestId: number | null;
  lastExportRequestId: number | null;
  pendingExport: PendingExportResult | null;
  fingerprint?: string;
  pageTranslateRunId: number;
  lastCitationState: CitationDocumentState | null;
  citationRunId: number;
  citationQuery?: { doi?: string; arxivId?: string; title?: string };
  citationOnlineReferences?: CitationWork[];
  citationLocalLlm?: Record<string, CitationWork>;
  layoutProfileState?: {
    selection: LayoutProfileId;
    resolved: ResolvedLayoutProfileId;
    reason?: 'doi' | 'journal' | 'cjk' | 'geometry' | 'default' | 'manual';
  };
  // ── Paper triage / skim ──
  triageIdentityResolved: boolean;
  triageScan: TriageScanState | null;
  triageCaptions: TriageCaption[];
  triageSkimSource: PaperSkimSource | null;
  triageRecord: PaperTriageRecord | null;
  triageGenerating: boolean;
  triageSkimRunId: number;
  triageCaptionRunId: number;
  triageCaptionRuns: Record<string, number>;
  triageCaptionTranslations: Record<string, TriageCaptionTranslationState>;
  triageFieldSeq: { decision: number; comment: number };
  triagePendingPatch: TriagePendingPatch | null;
}

function isSameLanguageContext(
  prev: SessionPageText,
  next: SessionPageText
): boolean {
  const prevLang = prev.targetLanguage ?? 'zh-CN';
  const nextLang = next.targetLanguage ?? 'zh-CN';
  const prevEpoch = prev.languageEpoch ?? 0;
  const nextEpoch = next.languageEpoch ?? 0;
  return prevLang === nextLang && prevEpoch === nextEpoch;
}

export function mergePageTextWithPreservedTranslations(
  prev: SessionPageText | null,
  next: SessionPageText
): SessionPageText {
  const merged = new Map<string, NonNullable<SessionPageText['translations']>[number]>();
  if (
    prev?.pageNumber === next.pageNumber &&
    prev.translations?.length &&
    isSameLanguageContext(prev, next)
  ) {
    const oldText = new Map(prev.paragraphs.map(p => [p.id, p.text]));
    const unchanged = new Set(
      next.paragraphs.filter(p => oldText.get(p.id) === p.text).map(p => p.id)
    );
    for (const translation of prev.translations) {
      if (unchanged.has(translation.id)) merged.set(translation.id, translation);
    }
  }
  for (const translation of next.translations ?? []) {
    merged.set(translation.id, translation);
  }
  return merged.size ? { ...next, translations: [...merged.values()] } : next;
}

export function isExportRequestValid(
  session: DocumentSession | undefined,
  requestId: number | undefined
): session is DocumentSession & { exportConfig: SessionExportConfig } {
  return !!session?.exportConfig &&
    session.exportRequestId !== null &&
    session.exportRequestId === requestId;
}

export function matchesSessionPageParagraphs(
  lastPageText: SessionPageText | null,
  pageNumber: number,
  paragraphs: ReadonlyArray<{ id: string; text: string }>
): boolean {
  if (!lastPageText || lastPageText.pageNumber !== pageNumber || paragraphs.length === 0) {
    return false;
  }
  const pageText = new Map(lastPageText.paragraphs.map(p => [p.id, p.text]));
  return paragraphs.every(({ id, text }) => {
    const orig = pageText.get(id);
    if (orig === undefined) return false;
    return (
      text === orig ||
      text === protectTextWithPlaceholders(orig) ||
      text === protectMathAndCitations(orig).protectedText
    );
  });
}

export function matchesSessionPageRequest(
  activePdfUri: string | undefined,
  requestPdfUri: string | undefined,
  lastPageText: SessionPageText | null,
  pageNumber: number,
  paragraphs: ReadonlyArray<{ id: string; text: string }>
): boolean {
  if (requestPdfUri && requestPdfUri !== activePdfUri) {
    return false;
  }
  return matchesSessionPageParagraphs(lastPageText, pageNumber, paragraphs);
}

export function hasPageParagraphsChanged(
  prev: Pick<SessionPageText, 'pageNumber' | 'paragraphs'>,
  next: Pick<SessionPageText, 'pageNumber' | 'paragraphs'>
): boolean {
  if (prev.pageNumber !== next.pageNumber) {
    return true;
  }
  if (prev.paragraphs.length !== next.paragraphs.length) {
    return true;
  }
  for (let i = 0; i < prev.paragraphs.length; i++) {
    const prevPara = prev.paragraphs[i];
    const nextPara = next.paragraphs[i];
    if (prevPara.id !== nextPara.id || prevPara.text !== nextPara.text) {
      return true;
    }
  }
  return false;
}

function createEmptySession(): DocumentSession {
  return {
    lastPageText: null,
    lastJournalInfo: null,
    lastPaperKeywords: [],
    lastBibliography: [],
    exportConfig: null,
    exportRequestId: null,
    lastExportRequestId: null,
    pendingExport: null,
    fingerprint: undefined,
    pageTranslateRunId: 0,
    lastCitationState: null,
    citationRunId: 0,
    citationQuery: undefined,
    citationOnlineReferences: undefined,
    citationLocalLlm: undefined,
    triageIdentityResolved: false,
    triageScan: null,
    triageCaptions: [],
    triageSkimSource: null,
    triageRecord: null,
    triageGenerating: false,
    triageSkimRunId: 0,
    triageCaptionRunId: 0,
    triageCaptionRuns: {},
    triageCaptionTranslations: {},
    triageFieldSeq: { decision: 0, comment: 0 },
    triagePendingPatch: null,
  };
}

export class DocumentSessionStore {
  private readonly sessions = new Map<string, DocumentSession>();
  private activePdfUri?: string;

  getOrCreate(uri: string): DocumentSession {
    let session = this.sessions.get(uri);
    if (!session) {
      session = createEmptySession();
      this.sessions.set(uri, session);
    }
    return session;
  }

  get(uri: string): DocumentSession | undefined {
    return this.sessions.get(uri);
  }

  setActivePdf(uri?: string): void {
    this.activePdfUri = uri || undefined;
  }

  getActivePdf(): string | undefined {
    return this.activePdfUri;
  }

  isActive(uri: string): boolean {
    return Boolean(uri) && this.activePdfUri === uri;
  }

  nextRunId(uri: string): number {
    const session = this.getOrCreate(uri);
    session.pageTranslateRunId += 1;
    return session.pageTranslateRunId;
  }

  isCurrentRun(uri: string, runId: number): boolean {
    const session = this.sessions.get(uri);
    return session !== undefined && session.pageTranslateRunId === runId;
  }

  /** Citation lookup run id per document (isolated from page translation run ids). */
  nextCitationRunId(uri: string): number {
    const session = this.getOrCreate(uri);
    session.citationRunId += 1;
    return session.citationRunId;
  }

  isCurrentCitationRun(uri: string, runId: number): boolean {
    const session = this.sessions.get(uri);
    return session !== undefined && session.citationRunId === runId;
  }

  /** Paper triage skim generation run id per document. */
  nextTriageSkimRunId(uri: string): number {
    const session = this.getOrCreate(uri);
    session.triageSkimRunId += 1;
    return session.triageSkimRunId;
  }

  isCurrentTriageSkimRun(uri: string, runId: number): boolean {
    const session = this.sessions.get(uri);
    return session !== undefined && session.triageSkimRunId === runId;
  }

  /** Per-caption translation run id (isolated per caption within a document session). */
  nextTriageCaptionRunId(uri: string, captionId: string): number {
    const session = this.getOrCreate(uri);
    session.triageCaptionRunId += 1;
    const runId = session.triageCaptionRunId;
    session.triageCaptionRuns[captionId] = runId;
    return runId;
  }

  isCurrentTriageCaptionRun(uri: string, captionId: string, runId: number): boolean {
    const session = this.sessions.get(uri);
    return session !== undefined && session.triageCaptionRuns[captionId] === runId;
  }

  /**
   * 目标语言切换：清空所有已打开文档会话的译文并推进 pageTranslateRunId，
   * 防止切回另一个已打开 PDF 时回放旧语言译文，或旧语言的流式回包写入新会话。
   */
  clearAllTranslationsForLanguageSwitch(
    targetLanguage: TargetLanguage,
    languageEpoch: number
  ): void {
    for (const session of this.sessions.values()) {
      session.pageTranslateRunId += 1;
      if (session.lastPageText) {
        session.lastPageText = {
          ...session.lastPageText,
          translations: undefined,
          targetLanguage,
          languageEpoch
        };
      }
      // Invalidate in-flight triage caption translations and skim generation.
      session.triageSkimRunId += 1;
      session.triageGenerating = false;
      session.triageCaptionRunId += 1;
      session.triageCaptionRuns = {};
      session.triageCaptionTranslations = {};
    }
  }

  /** Panel webview reconnected: reset per-session field sequence baselines. */
  resetTriageFieldSeqs(): void {
    for (const session of this.sessions.values()) {
      session.triageFieldSeq = { decision: 0, comment: 0 };
    }
  }

  remove(uri: string): void {
    this.sessions.delete(uri);
    if (this.activePdfUri === uri) {
      this.activePdfUri = undefined;
    }
  }
}

/** Read both translation pipelines' cache keys and restore tokens against this source. */
export function resolveExportTranslation(
  paragraph: { id: string; text: string; page: number },
  live: SessionPageText | null,
  config: Pick<SessionExportConfig, 'targetLanguage' | 'languageEpoch'>,
  lookup: (key: string) => string | undefined
): string {
  const originals = new Map<string, string>();
  const protectedText = protectTextWithPlaceholders(paragraph.text, originals);
  const math = protectMathAndCitations(paragraph.text);
  let translation: string | undefined;
  for (const key of new Set([protectedText, math.protectedText, paragraph.text])) {
    translation = lookup(key)?.trim();
    if (translation) break;
  }
  if (!translation && live?.pageNumber === paragraph.page &&
      live.targetLanguage === config.targetLanguage && live.languageEpoch === config.languageEpoch &&
      live.paragraphs.some(p => p.id === paragraph.id && p.text === paragraph.text)) {
    translation = live.translations?.find(t => t.id === paragraph.id)?.translatedText.trim();
  }
  return restoreMathAndCitations(translation ?? '', math.maths, math.citations)
    .replace(/\[\[CZ[A-Z]+_\d+\]\]/g, token => originals.get(token) ?? token);
}
