import { FunctionComponent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Image as ImageIcon,
  Languages,
  Layers,
  Loader2,
  RefreshCw,
  Table as TableIcon,
} from 'lucide-react';
import { useStore, type TriageNoticeCode } from '../store';
import { useI18n } from '../i18n';
import { postMessage } from '../vscode';
import type { TriageCaption, TriageDecision } from '../../../types/models';
import {
  normalizeTriageComment,
  resolvePaperQuality,
  TRIAGE_COMMENT_MAX_LENGTH,
} from '../../../services/paperTriageExtractor';

type CaptionFilter = 'all' | 'figure' | 'table';

// Monotonic across component mount/unmount so host-side field sequence checks
// never discard updates after a sub-view or tab switch remounts the panel.
let decisionSeq = 0;
let commentSeq = 0;

function noticeMessage(code: TriageNoticeCode, t: ReturnType<typeof useI18n>['t']): string {
  switch (code) {
    case 'no-llm':
      return t('triage.skim.noLlm');
    case 'llm-failed':
      return t('triage.skim.llmFailed');
    case 'parse-failed':
      return t('triage.skim.parseFailed');
    case 'insufficient-source':
      return t('triage.skim.insufficient');
    case 'save-failed':
      return t('triage.skim.saveFailed');
    case 'stale':
      return t('triage.skim.stale');
    case 'translate-failed':
      return t('triage.caption.translateFailed');
    case 'not-found':
      return t('triage.caption.jumpFailed');
    default:
      return t('triage.genericFailed');
  }
}

export const PaperTriagePanel: FunctionComponent = () => {
  const { t } = useI18n();
  const journalInfo = useStore((state) => state.journalInfo);
  const citationState = useStore((state) => state.citationState);
  const activePdfUri = useStore((state) => state.activePdfUri);
  const targetLanguage = useStore((state) => state.targetLanguage);
  const identityResolved = useStore((state) => state.triageIdentityResolved);
  const scan = useStore((state) => state.triageScan);
  const captions = useStore((state) => state.triageCaptions);
  const record = useStore((state) => state.triageRecord);
  const captionTranslations = useStore((state) => state.triageCaptionTranslations);
  const generating = useStore((state) => state.triageGenerating);
  const notice = useStore((state) => state.triageNotice);

  const [filter, setFilter] = useState<CaptionFilter>('all');
  const [commentDraft, setCommentDraft] = useState('');
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  const commentDraftRef = useRef('');
  const lastSentCommentRef = useRef('');
  const lastPdfUriRef = useRef<string | null>(null);
  const activePdfUriRef = useRef<string | null>(activePdfUri);
  activePdfUriRef.current = activePdfUri;

  const quality = useMemo(
    () => resolvePaperQuality(citationState?.paper, journalInfo),
    [citationState?.paper, journalInfo]
  );

  const decision = record?.decision ?? null;

  const sendUpdate = (
    patch: { decision?: TriageDecision | null; comment?: string },
    fieldSeq: { decision?: number; comment?: number }
  ) => {
    const pdfUri = activePdfUri;
    if (!pdfUri) return;
    postMessage({
      type: 'triage-update',
      pdfUri,
      requestId: `triage-update-${Date.now()}-${fieldSeq.decision ?? fieldSeq.comment ?? 0}`,
      patch,
      fieldSeq,
    });
  };

  const sendComment = (pdfUri: string | null, value: string) => {
    if (!pdfUri) return;
    const normalized = normalizeTriageComment(value);
    if (normalized === lastSentCommentRef.current) return;
    lastSentCommentRef.current = normalized;
    commentSeq += 1;
    postMessage({
      type: 'triage-update',
      pdfUri,
      requestId: `triage-update-${Date.now()}-${commentSeq}`,
      patch: { comment: normalized },
      fieldSeq: { comment: commentSeq },
    });
  };

  const sendCommentRef = useRef(sendComment);
  sendCommentRef.current = sendComment;

  useEffect(() => {
    if (lastPdfUriRef.current !== activePdfUri) {
      const prevUri = lastPdfUriRef.current;
      if (prevUri) {
        sendCommentRef.current(prevUri, commentDraftRef.current);
      }
      lastPdfUriRef.current = activePdfUri;
      const next = record?.comment ?? '';
      setCommentDraft(next);
      commentDraftRef.current = next;
      lastSentCommentRef.current = normalizeTriageComment(next);
      setFilter('all');
      return;
    }
    if (document.activeElement === commentInputRef.current) return;
    const next = record?.comment ?? '';
    setCommentDraft(next);
    commentDraftRef.current = next;
    lastSentCommentRef.current = normalizeTriageComment(next);
  }, [activePdfUri, record?.comment]);

  useEffect(() => {
    return () => {
      const uri = activePdfUriRef.current;
      if (uri) sendCommentRef.current(uri, commentDraftRef.current);
    };
  }, []);

  const handleDecision = (value: TriageDecision) => {
    if (!activePdfUri) return;
    const next = decision === value ? null : value;
    decisionSeq += 1;
    sendUpdate({ decision: next }, { decision: decisionSeq });
  };

  const handleCommentChange = (value: string) => {
    const limited = value.slice(0, TRIAGE_COMMENT_MAX_LENGTH);
    setCommentDraft(limited);
    commentDraftRef.current = limited;
    sendComment(activePdfUri, limited);
  };

  const handleCommentBlur = () => {
    sendComment(activePdfUri, commentDraftRef.current);
  };

  const filteredCaptions = useMemo(() => {
    if (filter === 'all') return captions;
    return captions.filter(c => c.kind === filter);
  }, [captions, filter]);

  const figureCount = useMemo(() => captions.filter(c => c.kind === 'figure').length, [captions]);
  const tableCount = useMemo(() => captions.filter(c => c.kind === 'table').length, [captions]);

  const currentSkim = record?.skims?.[targetLanguage];
  const scanStatus = scan?.status ?? 'idle';
  const canGenerate = Boolean(scan) && (scanStatus === 'complete' || scanStatus === 'partial') && !generating;

  const handleJump = (caption: TriageCaption) => {
    if (!activePdfUri || !scan) return;
    postMessage({
      type: 'triage-jump-caption',
      pdfUri: activePdfUri,
      scanId: scan.scanId,
      captionId: caption.id,
      requestId: `triage-jump-${Date.now()}`,
    });
  };

  const handleTranslateCaption = (caption: TriageCaption) => {
    if (!activePdfUri || !scan) return;
    postMessage({
      type: 'triage-translate-caption',
      pdfUri: activePdfUri,
      scanId: scan.scanId,
      captionId: caption.id,
      requestId: `triage-caption-${caption.id}-${Date.now()}`,
    });
  };

  const handleGenerate = () => {
    if (!activePdfUri) return;
    postMessage({
      type: 'triage-generate',
      pdfUri: activePdfUri,
      requestId: `triage-skim-${Date.now()}`,
      force: Boolean(currentSkim),
    });
  };

  const handleRescan = () => {
    if (!activePdfUri) return;
    postMessage({ type: 'triage-rescan', pdfUri: activePdfUri });
  };

  const unknown = t('triage.quality.unknown');
  const oaLabel = quality.isOpenAccess === true
    ? t('triage.quality.openAccess')
    : quality.isOpenAccess === false
      ? t('triage.quality.closed')
      : unknown;

  return (
    <div className="flex flex-col gap-3 animate-in fade-in duration-200">
      {/* Compact paper quality bar */}
      <section className="glass-panel rounded-lg border border-border bg-card/20 p-3">
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-border bg-secondary/40 text-foreground">
            {t('triage.quality.impactFactor')} {quality.impactFactor ?? unknown}
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-border bg-secondary/40 text-foreground">
            {t('triage.quality.ranking')} {quality.casRanking ?? quality.jcrRanking ?? unknown}
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-border bg-secondary/40 text-foreground">
            {t('triage.quality.year')} {quality.year ?? unknown}
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-border bg-secondary/40 text-foreground">
            {t('triage.quality.citedBy')} {quality.citedByCount !== undefined ? quality.citedByCount.toLocaleString() : unknown}
          </span>
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${
            quality.isOpenAccess === true
              ? 'border-success/30 bg-success/10 text-success'
              : 'border-border bg-secondary/40 text-secondary-foreground'
          }`}>
            {oaLabel}
          </span>
          {quality.isRetracted && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
              <AlertTriangle className="w-3 h-3" />
              {t('triage.quality.retracted')}
            </span>
          )}
        </div>
      </section>

      {/* Screening decision + one-line comment */}
      <section className="glass-panel rounded-lg border border-border bg-card/10 p-3 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold tracking-wider uppercase text-secondary-foreground">
            {t('triage.decision.title')}
          </span>
          {!identityResolved && (
            <span className="text-[10px] text-secondary-foreground/60">{t('triage.identity.pending')}</span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {([
            ['skip', 'triage.decision.skip'],
            ['skim', 'triage.decision.skim'],
            ['read-later', 'triage.decision.readLater'],
          ] as Array<[TriageDecision, Parameters<typeof t>[0]]>).map(([value, key]) => {
            const active = decision === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                onClick={() => handleDecision(value)}
                className={`inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-md border text-[11px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                  active
                    ? 'border-accent/60 bg-accent/15 text-accent'
                    : 'border-border bg-secondary/30 text-secondary-foreground hover:text-foreground hover:border-accent/30'
                }`}
              >
                {active && <CheckCircle2 className="w-3 h-3" />}
                {t(key)}
              </button>
            );
          })}
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-secondary-foreground/70">{t('triage.comment.label')}</span>
          <input
            ref={commentInputRef}
            type="text"
            value={commentDraft}
            maxLength={TRIAGE_COMMENT_MAX_LENGTH}
            onChange={(e) => handleCommentChange(e.target.value)}
            onBlur={handleCommentBlur}
            placeholder={t('triage.comment.placeholder')}
            className="w-full rounded-md border border-border bg-background/60 px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-accent/60"
          />
        </label>
        {notice?.scope === 'update' && (
          <p className="text-[10px] text-error">{noticeMessage(notice.code, t)}</p>
        )}
      </section>

      {/* On-demand skim overview */}
      <section className="glass-panel rounded-lg border border-border bg-card/10 overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-border bg-card">
          <div className="flex items-center gap-2">
            <Layers className="w-3.5 h-3.5 text-secondary-foreground" />
            <span className="text-[10px] font-semibold tracking-wider text-secondary-foreground uppercase">
              {t('triage.skim.title')}
            </span>
          </div>
          <button
            type="button"
            onClick={handleGenerate}
            disabled={!canGenerate}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-accent/40 bg-accent/10 text-[10px] font-semibold text-accent hover:bg-accent/20 disabled:opacity-40"
          >
            {generating && <Loader2 className="w-3 h-3 animate-spin" />}
            {generating
              ? t('triage.skim.generating')
              : currentSkim
                ? t('triage.skim.regenerate')
                : t('triage.skim.generate')}
          </button>
        </div>
        <div className="p-3.5 flex flex-col gap-2.5">
          {!currentSkim && !generating && (
            <p className="text-[11px] text-secondary-foreground/70 leading-relaxed">
              {t('triage.skim.empty')}
            </p>
          )}
          {currentSkim && (
            <div className="flex flex-col gap-2.5 text-[11px]">
              {([
                ['problem', 'triage.skim.problem'],
                ['method', 'triage.skim.method'],
                ['results', 'triage.skim.results'],
                ['limitations', 'triage.skim.limitations'],
              ] as Array<['problem' | 'method' | 'results' | 'limitations', Parameters<typeof t>[0]]>).map(([field, key]) => (
                <div key={field} className="flex flex-col gap-0.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-secondary-foreground/70">
                    {t(key)}
                  </span>
                  <p className="text-foreground leading-relaxed whitespace-pre-wrap break-words select-text">
                    {currentSkim[field]}
                  </p>
                </div>
              ))}
            </div>
          )}
          {notice?.scope === 'generate' && (
            <p className="text-[10px] text-error">{noticeMessage(notice.code, t)}</p>
          )}
        </div>
      </section>

      {/* Figures & tables gallery */}
      <section className="glass-panel rounded-lg border border-border bg-card/10 overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-border bg-card">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="w-3.5 h-3.5 text-secondary-foreground flex-shrink-0" />
            <span className="text-[10px] font-semibold tracking-wider text-secondary-foreground uppercase truncate">
              {t('triage.scan.title')}
            </span>
          </div>
          <button
            type="button"
            onClick={handleRescan}
            disabled={scanStatus === 'scanning'}
            title={t('triage.scan.retry')}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border bg-secondary/30 text-[10px] text-secondary-foreground hover:text-foreground disabled:opacity-40"
          >
            <RefreshCw className="w-3 h-3" />
            {t('triage.scan.retry')}
          </button>
        </div>
        {notice?.scope === 'jump' && (
          <div className="px-3.5 py-1.5 border-b border-border/40 bg-error/5">
            <p className="text-[10px] text-error">{noticeMessage(notice.code, t)}</p>
          </div>
        )}
        <div className="px-3.5 py-2 border-b border-border/40 text-[10px] text-secondary-foreground">
          {scanStatus === 'scanning' && (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="w-3 h-3 animate-spin" />
              {t('triage.scan.scanning', { scanned: scan?.scannedPages ?? 0, total: scan?.totalPages ?? 0 })}
            </span>
          )}
          {scanStatus === 'paused' && (
            <span>{t('triage.scan.paused', { scanned: scan?.scannedPages ?? 0, total: scan?.totalPages ?? 0 })}</span>
          )}
          {scanStatus === 'complete' && (
            <span>{t('triage.scan.complete', { total: scan?.totalPages ?? 0 })}</span>
          )}
          {scanStatus === 'partial' && (
            <span className="text-warning">
              {t('triage.scan.partial', { failed: scan?.failedPages.length ?? 0 })}
            </span>
          )}
          {scanStatus === 'failed' && <span className="text-error">{t('triage.scan.failed')}</span>}
          {scanStatus === 'idle' && <span>{t('triage.scan.idle')}</span>}
        </div>

        <div className="flex gap-1.5 px-3.5 py-2 border-b border-border/40">
          {([
            ['all', 'triage.filter.all', captions.length],
            ['figure', 'triage.filter.figure', figureCount],
            ['table', 'triage.filter.table', tableCount],
          ] as Array<[CaptionFilter, Parameters<typeof t>[0], number]>).map(([value, key, count]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold transition-colors ${
                filter === value
                  ? 'border-accent/50 bg-accent/15 text-accent'
                  : 'border-border bg-secondary/30 text-secondary-foreground hover:text-foreground'
              }`}
            >
              {t(key)}
              <span className="opacity-70">{count}</span>
            </button>
          ))}
        </div>

        <div className="subtle-scrollbar flex flex-col divide-y divide-border/30 max-h-[380px] overflow-y-auto">
          {filteredCaptions.length === 0 && (
            <p className="px-3.5 py-5 text-center text-[11px] text-secondary-foreground/60">
              {t('triage.scan.empty')}
            </p>
          )}
          {filteredCaptions.map((caption) => {
            const translation = captionTranslations[caption.id];
            return (
              <div
                key={caption.id}
                role="button"
                tabIndex={0}
                onClick={() => handleJump(caption)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleJump(caption);
                  }
                }}
                className="px-3.5 py-2.5 cursor-pointer hover:bg-secondary/20 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {caption.kind === 'figure'
                      ? <ImageIcon className="w-3 h-3 text-accent flex-shrink-0" />
                      : <TableIcon className="w-3 h-3 text-accent flex-shrink-0" />}
                    <span className="text-[11px] font-bold text-foreground truncate">{caption.label}</span>
                    <span className="text-[10px] text-secondary-foreground/60 flex-shrink-0">
                      {t('triage.caption.page', { page: caption.pageNumber })}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTranslateCaption(caption);
                    }}
                    disabled={translation?.status === 'loading'}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border bg-secondary/30 text-[10px] text-secondary-foreground hover:text-foreground disabled:opacity-50 flex-shrink-0"
                  >
                    {translation?.status === 'loading'
                      ? <Loader2 className="w-3 h-3 animate-spin" />
                      : <Languages className="w-3 h-3" />}
                    {translation?.status === 'loading'
                      ? t('triage.caption.translating')
                      : t('triage.caption.translate')}
                  </button>
                </div>
                <p className="mt-1 text-[11px] leading-snug text-secondary-foreground whitespace-pre-wrap break-words select-text max-h-24 overflow-hidden">
                  {caption.text}
                </p>
                {translation?.status === 'done' && translation.text && (
                  <p className="mt-1.5 pt-1.5 border-t border-border/30 text-[11px] leading-snug text-foreground whitespace-pre-wrap break-words select-text">
                    {translation.text}
                  </p>
                )}
                {translation?.status === 'error' && (
                  <p className="mt-1 text-[10px] text-error">{t('triage.caption.translateFailed')}</p>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
