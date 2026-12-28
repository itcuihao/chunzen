import { CloudInsightsPanel } from './CloudInsightsPanel';
import { FunctionComponent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Images,
  Languages,
  Loader2,
  Pencil,
  RefreshCw,
  Table as TableIcon,
  Zap,
} from 'lucide-react';
import { useStore, type TriageNoticeCode } from '../store';
import { useI18n } from '../i18n';
import { postMessage } from '../vscode';
import { PagePreviewModal, usePagePreview } from './PagePreviewModal';
import { PaperKeywordsCard } from './PaperKeywordsCard';
import { PaperLinksBar } from './PaperLinksBar';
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
  const scan = useStore((state) => state.triageScan);
  const captions = useStore((state) => state.triageCaptions);
  const record = useStore((state) => state.triageRecord);
  const captionTranslations = useStore((state) => state.triageCaptionTranslations);
  const generating = useStore((state) => state.triageGenerating);
  const notice = useStore((state) => state.triageNotice);

  const [filter, setFilter] = useState<CaptionFilter>('all');
  const [commentDraft, setCommentDraft] = useState('');
  const [previewCaptionId, setPreviewCaptionId] = useState<string | null>(null);
  const { openPreview, preview } = usePagePreview();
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

  const handlePreviewCaption = (caption: TriageCaption) => {
    if (!activePdfUri) return;
    setPreviewCaptionId(caption.id);
    openPreview(
      {
        type: 'request-figure-preview',
        query: caption.label,
        pageNumber: caption.pageNumber,
        pdfUri: activePdfUri,
      },
      caption.text
    );
  };

  const previewCaption = captions.find(c => c.id === previewCaptionId);
  const previewTranslation =
    previewCaptionId && captionTranslations[previewCaptionId]?.status === 'done'
      ? captionTranslations[previewCaptionId]?.text
      : undefined;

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

  const statusButtons: Array<{
    value: TriageDecision;
    labelKey: Parameters<typeof t>[0];
    Icon: typeof EyeOff;
    activeClass: string;
    fillWhenActive?: boolean;
  }> = [
    {
      value: 'skip',
      labelKey: 'triage.decision.skip',
      Icon: EyeOff,
      activeClass: 'bg-secondary text-foreground border border-border',
    },
    {
      value: 'skim',
      labelKey: 'triage.decision.skim',
      Icon: Eye,
      activeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40',
    },
    {
      value: 'read-later',
      labelKey: 'triage.decision.readLater',
      Icon: Bookmark,
      activeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/45',
      fillWhenActive: true,
    },
  ];

  return (
    <div className="flex flex-col gap-2.5 animate-in fade-in duration-200">
      {/* 1) Compact quality bar pills (aligned with Stitch Paper Hub) */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {!quality.impactFactor && !quality.casRanking && !quality.jcrRanking && citationState?.paper?.arxivId ? (
          <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-border bg-secondary/45 font-medium text-accent">
            {t('triage.quality.arxivPreprint')}
          </span>
        ) : (
          <>
            <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-border bg-secondary/45 font-medium text-accent tabular-nums">
              {t('triage.quality.impactFactor')} {quality.impactFactor ?? unknown}
            </span>
            <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-border bg-secondary/45 font-medium text-foreground">
              {quality.casRanking ?? quality.jcrRanking ?? unknown}
            </span>
          </>
        )}
        <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-border bg-secondary/45 text-secondary-foreground tabular-nums">
          {quality.year ?? unknown}
        </span>
        <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-border bg-secondary/45 text-secondary-foreground tabular-nums">
          {t('triage.quality.citedBy')} {quality.citedByCount !== undefined ? quality.citedByCount.toLocaleString() : unknown}
        </span>
        <span className={`inline-flex items-center px-2 py-0.5 rounded-md border font-medium ${
          quality.isOpenAccess === true
            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : 'border-border bg-secondary/45 text-secondary-foreground'
        }`}>
          {oaLabel}
        </span>
        {quality.isRetracted && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 font-medium">
            <AlertTriangle className="w-3 h-3" />
            {t('triage.quality.retracted')}
          </span>
        )}
        <PaperLinksBar
          key={activePdfUri}
          compact
          doi={journalInfo?.doi || citationState?.paper?.doi}
          pmid={journalInfo?.pmid || citationState?.paper?.pmid}
          pmcId={journalInfo?.pmcId || citationState?.paper?.pmcId}
          arxivId={journalInfo?.arxivId || citationState?.paper?.arxivId}
          openAlexId={journalInfo?.openAlexId || citationState?.paper?.openAlexId}
          title={citationState?.paper?.title}
        />
      </div>

      {/* 2) Single-row reading status bar: one-line note + 3-icon segmented pill */}
      <section className="flex flex-col gap-1" aria-label={t('triage.decision.title')}>
        <div className="flex items-center gap-2 bg-card border border-border rounded-lg px-2.5 py-1 shadow-sm">
          <div className="flex-1 flex items-center gap-2 min-w-0">
            <Pencil className="w-3.5 h-3.5 text-secondary-foreground/70 shrink-0" />
            <input
              ref={commentInputRef}
              type="text"
              value={commentDraft}
              maxLength={TRIAGE_COMMENT_MAX_LENGTH}
              onChange={(e) => handleCommentChange(e.target.value)}
              onBlur={handleCommentBlur}
              placeholder={t('triage.comment.placeholder')}
              aria-label={t('triage.comment.label')}
              className="w-full min-w-0 bg-card border-0 p-0 text-xs text-foreground placeholder:text-secondary-foreground/55 outline-none focus:ring-0"
            />
          </div>

          <div
            className="inline-flex items-center bg-secondary/50 p-0.5 rounded-md border border-border gap-0.5 shrink-0"
            role="group"
            aria-label={t('triage.decision.title')}
          >
            {statusButtons.map(({ value, labelKey, Icon, activeClass, fillWhenActive }) => {
              const active = decision === value;
              const label = t(labelKey);
              return (
                <div key={value} className="relative group/tip">
                  <button
                    type="button"
                    aria-label={label}
                    aria-pressed={active}
                    title={label}
                    onClick={() => handleDecision(value)}
                    className={`w-7 h-7 rounded-sm flex items-center justify-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                      active
                        ? activeClass
                        : 'border border-transparent text-secondary-foreground hover:text-foreground hover:bg-background/60'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${active && fillWhenActive ? 'fill-current' : ''}`} />
                  </button>
                  <span
                    role="tooltip"
                    className="pointer-events-none opacity-0 group-hover/tip:opacity-100 group-focus-within/tip:opacity-100 transition-opacity duration-150 absolute bottom-full mb-1.5 right-0 bg-card border border-border text-foreground text-[11px] font-medium px-2 py-0.5 rounded-md shadow-md whitespace-nowrap z-20"
                  >
                    {label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        {notice?.scope === 'update' && (
          <p className="text-[11px] text-error px-1">{noticeMessage(notice.code, t)}</p>
        )}
      </section>

      {/* 3) Paper overview card (2x2 structured grid) */}
      <section className="glass-panel rounded-lg border border-border bg-card overflow-hidden shadow-sm">
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border/70">
          <div className="flex items-center gap-2 min-w-0">
            <Zap className="w-4 h-4 text-accent shrink-0" />
            <h2 className="text-xs font-semibold text-foreground truncate">
              {t('triage.skim.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleGenerate}
            disabled={!canGenerate}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-accent/40 bg-accent/10 text-[11px] font-semibold text-accent hover:bg-accent/20 disabled:opacity-40 transition-colors shrink-0"
          >
            {generating && <Loader2 className="w-3 h-3 animate-spin" />}
            {generating
              ? t('triage.skim.generating')
              : currentSkim
                ? t('triage.skim.regenerate')
                : t('triage.skim.generate')}
          </button>
        </div>
        <div className="p-2.5 flex flex-col gap-2">
          {!currentSkim && !generating && (
            <p className="text-[11px] text-secondary-foreground/75 leading-relaxed">
              {t('triage.skim.empty')}
            </p>
          )}
          {currentSkim && (
            <div className="grid grid-cols-2 gap-2">
              {([
                ['problem', 'triage.skim.problem', 'text-accent'],
                ['method', 'triage.skim.method', 'text-accent'],
                ['results', 'triage.skim.results', 'text-emerald-700 dark:text-emerald-300'],
                ['limitations', 'triage.skim.limitations', 'text-amber-700 dark:text-amber-300'],
              ] as Array<['problem' | 'method' | 'results' | 'limitations', Parameters<typeof t>[0], string]>).map(([field, key, titleClass]) => (
                <div
                  key={field}
                  className="min-w-0 bg-secondary/35 border border-border/70 rounded-md p-2 flex flex-col gap-1"
                >
                  <span className={`text-[11px] font-semibold ${titleClass}`}>
                    {t(key)}
                  </span>
                  <p className="text-[12px] text-foreground leading-relaxed whitespace-pre-wrap break-words select-text">
                    {currentSkim[field]}
                  </p>
                </div>
              ))}
            </div>
          )}
          {notice?.scope === 'generate' && (
            <div className="flex flex-col items-start gap-1.5">
              <p className="text-[11px] text-error">{noticeMessage(notice.code, t)}</p>
              {notice.code === 'no-llm' && (
                <button
                  type="button"
                  className="px-2 py-0.5 rounded-md border border-border bg-secondary/40 text-[11px] text-secondary-foreground hover:text-foreground hover:border-accent/40 transition-colors"
                  onClick={(event) => {
                    event.currentTarget.closest('.tab-content')?.scrollTo(0, 0);
                    useStore.getState().setActiveTab('settings');
                  }}
                >
                  {t('cloud.settings')}
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      <CloudInsightsPanel key={activePdfUri + targetLanguage} />
      <PaperKeywordsCard defaultExpanded={false} />

      {/* 5) Full-text figures & tables gallery */}
      <section className="glass-panel rounded-lg border border-border bg-card overflow-hidden shadow-sm">
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border/70">
          <div className="flex items-center gap-2 min-w-0">
            <Images className="w-4 h-4 text-accent shrink-0" />
            <h2 className="text-xs font-semibold text-foreground truncate">
              {t('triage.scan.title')}
            </h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleRescan}
              disabled={scanStatus === 'scanning'}
              title={t('triage.scan.retry')}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-border bg-secondary/40 text-[11px] text-secondary-foreground hover:text-foreground disabled:opacity-40 transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              {t('triage.scan.retry')}
            </button>
          </div>
        </div>
        {notice?.scope === 'jump' && (
          <div className="px-3.5 py-1.5 border-b border-border/40 bg-error/5">
            <p className="text-[11px] text-error">{noticeMessage(notice.code, t)}</p>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-border/50">
          <div className="flex gap-1.5">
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
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold transition-colors tabular-nums ${
                  filter === value
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-secondary/40 text-secondary-foreground hover:text-foreground hover:border-accent/40'
                }`}
              >
                {t(key)}
                <span className="opacity-80">{count}</span>
              </button>
            ))}
          </div>
          <div className="text-[11px] text-secondary-foreground/75">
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
              <span className="text-amber-700 dark:text-amber-300">
                {t('triage.scan.partial', { failed: scan?.failedPages.length ?? 0 })}
              </span>
            )}
            {scanStatus === 'failed' && <span className="text-error">{t('triage.scan.failed')}</span>}
            {scanStatus === 'idle' && <span>{t('triage.scan.idle')}</span>}
          </div>
        </div>

        <div className="subtle-scrollbar flex flex-col divide-y divide-border/40 max-h-[420px] overflow-y-auto">
          {filteredCaptions.length === 0 && (
            <p className="px-3.5 py-6 text-center text-[12px] text-secondary-foreground/65">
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
                onClick={() => handlePreviewCaption(caption)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handlePreviewCaption(caption);
                  }
                }}
                className="px-3.5 py-3 cursor-pointer hover:bg-secondary/25 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {caption.kind === 'figure'
                      ? <ImageIcon className="w-3.5 h-3.5 text-accent shrink-0" />
                      : <TableIcon className="w-3.5 h-3.5 text-accent shrink-0" />}
                    <span className="text-xs font-semibold text-foreground truncate">{caption.label}</span>
                    <span className="text-[11px] text-secondary-foreground/70 shrink-0 tabular-nums">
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
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-border bg-secondary/40 text-[11px] text-secondary-foreground hover:text-foreground hover:border-accent/40 disabled:opacity-50 shrink-0 transition-colors"
                  >
                    {translation?.status === 'loading'
                      ? <Loader2 className="w-3 h-3 animate-spin" />
                      : <Languages className="w-3 h-3" />}
                    {translation?.status === 'loading'
                      ? t('triage.caption.translating')
                      : t('triage.caption.translate')}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-secondary-foreground whitespace-pre-wrap break-words select-text">
                  {caption.text}
                </p>
                {translation?.status === 'done' && translation.text && (
                  <p className="mt-2 pt-2 border-t border-border/40 text-[12px] leading-relaxed text-foreground whitespace-pre-wrap break-words select-text">
                    {translation.text}
                  </p>
                )}
                {translation?.status === 'error' && (
                  <p className="mt-1 text-[11px] text-error">{t('triage.caption.translateFailed')}</p>
                )}
              </div>
            );
          })}
        </div>
      </section>
      {preview && <PagePreviewModal {...preview} translation={previewTranslation}
        figureContext={previewCaption && {
          caption: previewCaption.text, label: previewCaption.label, pageNumber: previewCaption.pageNumber
        }} />}
    </div>
  );
};
