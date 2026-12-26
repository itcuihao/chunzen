import { PagePreviewModal, usePagePreview } from './PagePreviewModal';
import { TopicTrackerPanel } from './TopicTrackerPanel';
import { positionCitationPopover, watchCitationPopover } from '../../citationPopover';
import { FunctionComponent, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileText,
  Quote,
  RefreshCw,
  Search,
  Sparkles
} from 'lucide-react';
import { postMessage } from '../vscode';
import { useStore } from '../store';
import { useI18n } from '../i18n';
import type {
  CitationDocumentState,
  CitationEntry,
  CitationSortDirection,
  CitationSortKey,
  CitationWork,
  LocalBibliographyEntry
} from '../../../types/models';
import {
  buildReferenceEntries,
  findDuplicateLocalKeys,
  generateBibTeX,
  indexLocalBibliography,
  sanitizeHttpsPdfUrl,
  safeDoiUrl,
  sortCitationEntries,
  sortCitationWorks,
  workKey
} from '../../../services/citationHelpers';

// ── Inline citation popover event bus (TextRenderers / TranslationTab -> CitationPopover) ──

export const CITATION_POPOVER_OPEN_EVENT = 'chunzen-citation-popover-open';
export const CITATION_POPOVER_LEAVE_EVENT = 'chunzen-citation-popover-leave';
export const CITATION_POPOVER_CLOSE_EVENT = 'chunzen-citation-popover-close';

export interface CitationPopoverRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface CitationPopoverOpenDetail {
  key: string;
  rect?: CitationPopoverRect;
  pinned?: boolean;
}

export function dispatchCitationPopoverOpen(detail: CitationPopoverOpenDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<CitationPopoverOpenDetail>(CITATION_POPOVER_OPEN_EVENT, { detail }));
}

export function dispatchCitationPopoverLeave(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CITATION_POPOVER_LEAVE_EVENT));
}

export function dispatchCitationPopoverClose(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CITATION_POPOVER_CLOSE_EVENT));
}

export interface ResolvedCitationEntry {
  tier: 1 | 2 | 3;
  key: string;
  local?: LocalBibliographyEntry;
  work?: CitationWork;
  entry?: CitationEntry;
}

export function resolveCitationEntry(
  state: CitationDocumentState | null,
  bibliographyEntries: LocalBibliographyEntry[],
  key: string
): ResolvedCitationEntry {
  const references = state?.references ?? [];
  const matchedEntry = references.find((entry) => entry.local?.key === key);
  if (matchedEntry?.local) {
    if (matchedEntry.work) {
      return { tier: 1, key, local: matchedEntry.local, work: matchedEntry.work, entry: matchedEntry };
    }
    return { tier: 2, key, local: matchedEntry.local, entry: matchedEntry };
  }
  const localEntries = state?.localBibliography?.length
    ? state.localBibliography
    : bibliographyEntries;
  const local = localEntries.find((entry) => entry.key === key);
  if (local) {
    // A work may still be attached via a duplicate-key entry in references
    const work = references.find((entry) => entry.local?.key === key && entry.work)?.work;
    if (work) return { tier: 1, key, local, work };
    return { tier: 2, key, local };
  }
  return { tier: 3, key };
}

function formatAuthors(authors: string[] | undefined, etAl: string): string {
  if (!authors || authors.length === 0) return '';
  const first = authors.slice(0, 3).join(', ');
  return authors.length > 3 ? `${first}, ${etAl}` : first;
}

function AbstractSection({
  abstract,
  showLabel,
  hideLabel
}: {
  abstract: string;
  showLabel: string;
  hideLabel: string;
}) {
  const [open, setOpen] = useState(false);
  if (!abstract) return null;
  return (
    <div className="mt-1.5">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className="inline-flex items-center gap-1 text-[10px] font-semibold text-accent hover:underline"
      >
        {open ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        {open ? hideLabel : showLabel}
      </button>
      {open && (
        <p className="cz-thin-scroll max-h-[160px] overflow-y-auto mt-1.5 text-[10.5px] leading-relaxed text-secondary-foreground/85 whitespace-pre-wrap select-text">
          {abstract}
        </p>
      )}
    </div>
  );
}

function RetractedBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-red-500/15 border border-red-500/40 text-red-600 dark:text-red-400">
      <AlertTriangle className="w-2.5 h-2.5" />
      {label}
    </span>
  );
}

function useCopyFeedback() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);
  const copyBibTeX = (id: string, work: CitationWork) => {
    const bibtex = generateBibTeX(work);
    if (!bibtex) return;
    postMessage({ type: 'copy-text', text: bibtex });
    setCopiedKey(id);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopiedKey(null), 1600);
  };
  return { copiedKey, copyBibTeX };
}

function WorkActions({
  work,
  id,
  t,
  copiedKey,
  onCopy
}: {
  work: CitationWork;
  id: string;
  t: (key: any, params?: Record<string, string | number>) => string;
  copiedKey: string | null;
  onCopy: (id: string, work: CitationWork) => void;
}) {
  const safePdf = sanitizeHttpsPdfUrl(work.pdfUrl);
  const doiUrl = safeDoiUrl(work.doi);
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onCopy(id, work);
        }}
        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-secondary/40 hover:bg-secondary text-[10px] font-semibold text-foreground transition-colors"
      >
        {copiedKey === id ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}
        {copiedKey === id ? t('citation.copied') : t('citation.copyBibtex')}
      </button>
      {safePdf && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            postMessage({ type: 'open-external-url', url: safePdf });
          }}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-secondary/40 hover:bg-secondary text-[10px] font-semibold text-foreground transition-colors"
        >
          <ExternalLink className="w-3 h-3" />
          {t('citation.openPdf')}
        </button>
      )}
      {doiUrl && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            postMessage({ type: 'open-external-url', url: doiUrl });
          }}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-secondary/40 hover:bg-secondary text-[10px] font-semibold text-foreground transition-colors"
        >
          <ExternalLink className="w-3 h-3" />
          {t('citation.openDoi')}
        </button>
      )}
    </>
  );
}

function WorkMeta({ work, t }: { work: CitationWork; t: (key: any, params?: Record<string, string | number>) => string }) {
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <div className="flex flex-wrap items-center gap-1.5">
        {work.year !== undefined && (
          <span className="inline-flex items-center gap-0.5 text-[10px] text-secondary-foreground/75">
            <Calendar className="w-2.5 h-2.5" />
            {work.year}
          </span>
        )}
        {work.citedByCount !== undefined && (
          <span className="inline-flex items-center gap-0.5 text-[10px] text-secondary-foreground/75">
            <Quote className="w-2.5 h-2.5" />
            {t('citation.paper.citedBy', { count: work.citedByCount })}
          </span>
        )}
        {work.isRetracted === true && <RetractedBadge label={t('journal.retractedBadge')} />}
      </div>
      {work.title && (
        <div className="text-xs font-bold leading-snug text-foreground select-text break-words">
          {work.title}
        </div>
      )}
      {work.authors && work.authors.length > 0 && (
        <div className="text-[10px] text-secondary-foreground/80 leading-relaxed select-text">
          {formatAuthors(work.authors, t('popover.authorsMore'))}
        </div>
      )}
      {work.venue && (
        <div className="text-[10px] text-secondary-foreground/65 italic truncate select-text">{work.venue}</div>
      )}
    </div>
  );
}

// ── Inline citation popover (3 tiers) ──

function useCitationPreview() {
  const { openPreview, preview } = usePagePreview();
  const previewCitation = (query: string, local: LocalBibliographyEntry) => {
    openPreview({
      type: 'request-figure-preview', query, pageNumber: local.pageNumber,
      pdfUri: useStore.getState().activePdfUri ?? undefined
    }, local.text);
  };
  return { previewCitation, modal: preview && <PagePreviewModal {...preview} /> };
}

export const CitationPopover: FunctionComponent = () => {
  const { t } = useI18n();
  const { previewCitation, modal } = useCitationPreview();
  const activePdfUri = useStore((state) => state.activePdfUri);
  const citationState = useStore((state) => state.citationState);
  const bibliographyEntries = useStore((state) => state.bibliographyEntries);
  const citationLlmNotice = useStore((state) => state.citationLlmNotice);
  const setCitationLlmNotice = useStore((state) => state.setCitationLlmNotice);

  const [open, setOpen] = useState<{ key: string; rect?: CitationPopoverRect; pinned: boolean } | null>(null);
  const [expandedText, setExpandedText] = useState(false);
  const [llmPending, setLlmPending] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const { copiedKey, copyBibTeX } = useCopyFeedback();

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = (delay = 150) => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen((prev) => (prev && !prev.pinned ? null : prev));
    }, delay);
  };

  const closeNow = () => {
    clearCloseTimer();
    setOpen(null);
  };

  useEffect(() => {
    clearCloseTimer();
    setOpen(null);
    setExpandedText(false);
    setLlmPending(false);
  }, [activePdfUri]);

  useEffect(() => {
    setExpandedText(false);
    setLlmPending(false);
  }, [open?.key]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<CitationPopoverOpenDetail>).detail;
      if (!detail?.key) return;
      clearCloseTimer();
      setOpen((prev) => {
        // 已固定时，悬停不抢焦点；再次点击其他引用则切换固定目标
        if (prev?.pinned && !detail.pinned) return prev;
        return { key: detail.key, rect: detail.rect, pinned: !!detail.pinned };
      });
    };
    const onLeave = () => scheduleClose(150);
    const onClose = () => closeNow();
    window.addEventListener(CITATION_POPOVER_OPEN_EVENT, onOpen);
    window.addEventListener(CITATION_POPOVER_LEAVE_EVENT, onLeave);
    window.addEventListener(CITATION_POPOVER_CLOSE_EVENT, onClose);
    return () => {
      window.removeEventListener(CITATION_POPOVER_OPEN_EVENT, onOpen);
      window.removeEventListener(CITATION_POPOVER_LEAVE_EVENT, onLeave);
      window.removeEventListener(CITATION_POPOVER_CLOSE_EVENT, onClose);
      clearCloseTimer();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeNow();
    };
    const onDocumentClick = (e: MouseEvent) => {
      if (!openRef.current?.pinned) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (cardRef.current && cardRef.current.contains(target)) return;
      if (target.closest('[data-citation-key], [data-jump-citation]')) return;
      closeNow();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onDocumentClick);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onDocumentClick);
    };
  }, [!!open]);

  useEffect(() => {
    if (!open || !citationLlmNotice) return;
    if (citationLlmNotice.key !== open.key) return;
    setLlmPending(false);
  }, [citationLlmNotice, open?.key]);

  const resolved = useMemo(
    () => (open ? resolveCitationEntry(citationState, bibliographyEntries, open.key) : null),
    [open, citationState, bibliographyEntries]
  );

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!open || !card) return;
    const position = () => positionCitationPopover(card, open.rect);
    position();
    return watchCitationPopover(card, position);
  }, [open]);

  if (modal) return modal;
  if (!open || !resolved) return null;

  const local = resolved.local;
  const work = resolved.work;
  const tier = resolved.tier;
  const llmErrorForThis = citationLlmNotice && !citationLlmNotice.ok && citationLlmNotice.key === open.key
    ? citationLlmNotice
    : null;

  return (
    <div
      ref={cardRef}
      data-citation-popover="true"
      style={{ position: 'fixed', width: 340, maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100vh - 68px)', zIndex: 120 }}
      className={`flex flex-col overflow-hidden rounded-lg border shadow-2xl bg-background/98 backdrop-blur-md p-3 text-foreground select-text ${
        open.pinned ? 'border-accent/60 ring-1 ring-accent/20' : 'border-border'
      }`}
      onMouseEnter={() => clearCloseTimer()}
      onMouseLeave={() => scheduleClose(150)}
      onClick={(e) => e.stopPropagation()}
    >
      {tier === 1 && work && (
        <>
          <div className="min-h-0 overflow-y-auto break-words">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono font-bold text-[11px] text-accent">[{open.key}]</span>
                {work.year !== undefined && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-secondary-foreground/75">
                    <Calendar className="w-2.5 h-2.5" />
                    {work.year}
                  </span>
                )}
                {work.citedByCount !== undefined && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-secondary-foreground/75">
                    <Quote className="w-2.5 h-2.5" />
                    {t('popover.citedBy', { count: work.citedByCount })}
                  </span>
                )}
                {work.isRetracted === true && <RetractedBadge label={t('popover.retracted')} />}
              </div>
            </div>
            {work.title && (
              <div className="mt-2 text-xs font-bold leading-snug text-foreground line-clamp-3 break-words">
                {work.title}
              </div>
            )}
            {work.authors && work.authors.length > 0 && (
              <div className="mt-1 text-[10px] text-secondary-foreground/80 leading-relaxed">
                {formatAuthors(work.authors, t('popover.authorsMore'))}
              </div>
            )}
            {work.venue && (
              <div className="mt-0.5 text-[10px] text-secondary-foreground/65 italic">{work.venue}</div>
            )}
            {work.abstract && (
              <AbstractSection
                key={open.key}
                abstract={work.abstract}
                showLabel={t('popover.abstractShow')}
                hideLabel={t('popover.abstractHide')}
              />
            )}
          </div>
          <div className="shrink-0 mt-2.5 pt-2 border-t border-border/40 flex flex-wrap items-center gap-1.5">
            {local && (
              <button
                type="button"
                onClick={() => {
                  previewCitation(open.key, local);
                  closeNow();
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-accent/40 bg-accent/10 hover:bg-accent/20 text-[10px] font-semibold text-accent transition-colors"
              >
                <BookOpen className="w-3 h-3" />
                {t('citation.previewPage', { page: local.pageNumber })}
              </button>
            )}
            <WorkActions work={work} id={open.key} t={t} copiedKey={copiedKey} onCopy={copyBibTeX} />
          </div>
        </>
      )}

      {tier === 2 && local && (
        <>
          <div className="min-h-0 overflow-y-auto break-words">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono font-bold text-[11px] text-accent">[{open.key}]</span>
              <span className="text-[10px] text-secondary-foreground/70">
                {t('popover.localRef', { page: local.pageNumber })}
              </span>
            </div>
            <p
              className={`mt-2 text-[10.5px] leading-relaxed text-secondary-foreground/90 whitespace-pre-wrap ${
                expandedText ? '' : 'line-clamp-5'
              }`}
            >
              {local.text}
            </p>
            {local.text.length > 220 && (
              <button
                type="button"
                onClick={() => setExpandedText((v) => !v)}
                className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-accent hover:underline"
              >
                {expandedText ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                {expandedText ? t('popover.collapseText') : t('popover.expandText')}
              </button>
            )}
            {llmErrorForThis && (
              <div className="mt-1.5 text-[10px] text-error">
                {llmErrorForThis.errorCode === 'no-llm'
                  ? t('citation.llmNoLlm')
                  : t('citation.llmFailed', { detail: llmErrorForThis.error || '' })}
              </div>
            )}
          </div>
          <div className="shrink-0 mt-2.5 pt-2 border-t border-border/40 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                previewCitation(open.key, local);
                closeNow();
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-accent/40 bg-accent/10 hover:bg-accent/20 text-[10px] font-semibold text-accent transition-colors"
            >
              <BookOpen className="w-3 h-3" />
              {t('citation.previewPage', { page: local.pageNumber })}
            </button>
            <button
              type="button"
              disabled={llmPending}
              onClick={() => {
                setLlmPending(true);
                setCitationLlmNotice(null);
                postMessage({
                  type: 'resolve-local-citation',
                  key: open.key,
                  index: local.index
                });
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-secondary/40 hover:bg-secondary text-[10px] font-semibold text-foreground transition-colors disabled:opacity-60"
            >
              <Sparkles className={`w-3 h-3 text-accent ${llmPending ? 'animate-pulse' : ''}`} />
              {llmPending ? t('popover.llmParsing') : t('popover.llmParse')}
            </button>
          </div>
        </>
      )}

      {tier === 3 && (
        <>
          <div className="min-h-0 overflow-y-auto break-words">
            <div className="flex items-center gap-2 text-xs text-secondary-foreground">
              <Search className="w-3.5 h-3.5 text-accent/70" />
              <span>{t('popover.unknown', { key: open.key })}</span>
            </div>
          </div>
          <div className="shrink-0 mt-2.5 pt-2 border-t border-border/40 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                postMessage({ type: 'extend-bibliography-scan' });
                closeNow();
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-secondary/40 hover:bg-secondary text-[10px] font-semibold text-foreground transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              {t('popover.extendScan')}
            </button>
          </div>
        </>
      )}
    </div>
  );
};

// ── Citation panel (JournalTab 子视图) ──

type CitationDirectionTab = 'references' | 'citedBy' | 'related';

function LocalTextBlock({
  text,
  showMore,
  showLess
}: {
  text: string;
  showMore: string;
  showLess: string;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="mt-1">
      <p className={`text-[10.5px] leading-relaxed text-secondary-foreground/90 whitespace-pre-wrap select-text ${expanded ? '' : 'line-clamp-5'}`}>
        {text}
      </p>
      {text.length > 220 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-accent hover:underline"
        >
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          {expanded ? showLess : showMore}
        </button>
      )}
    </div>
  );
}

export const CitationPanel: FunctionComponent = () => {
  const { t } = useI18n();
  const [subView, setSubView] = useState<'citations' | 'topics'>('citations');
  const { previewCitation, modal } = useCitationPreview();
  const activePdfUri = useStore((state) => state.activePdfUri);
  const citationState = useStore((state) => state.citationState);
  const bibliographyEntries = useStore((state) => state.bibliographyEntries);
  const citationLlmNotice = useStore((state) => state.citationLlmNotice);
  const setCitationLlmNotice = useStore((state) => state.setCitationLlmNotice);

  const [direction, setDirection] = useState<CitationDirectionTab>('references');
  const [sortBy, setSortBy] = useState<CitationSortKey>('year');
  const [sortDir, setSortDir] = useState<CitationSortDirection>('desc');
  const [llmPendingIndex, setLlmPendingIndex] = useState<number | null>(null);
  const { copiedKey, copyBibTeX } = useCopyFeedback();

  useEffect(() => {
    setLlmPendingIndex(null);
  }, [activePdfUri]);

  useEffect(() => {
    if (citationLlmNotice) setLlmPendingIndex(null);
  }, [citationLlmNotice]);

  const localEntries = useMemo<LocalBibliographyEntry[]>(() => {
    if (citationState?.localBibliography?.length) return citationState.localBibliography;
    return bibliographyEntries.length ? bibliographyEntries : indexLocalBibliography([]);
  }, [citationState, bibliographyEntries]);

  const references = useMemo<CitationEntry[]>(() => {
    if (citationState?.references?.length) return citationState.references;
    if (localEntries.length > 0) return buildReferenceEntries(localEntries, []);
    return [];
  }, [citationState, localEntries]);

  const citedBy = citationState?.citedBy ?? [];
  const related = citationState?.related ?? [];
  const status = citationState?.status ?? 'idle';
  const duplicateKeys = useMemo(() => findDuplicateLocalKeys(localEntries), [localEntries]);

  const sortedReferences = useMemo(
    () => sortCitationEntries(references, sortBy, sortDir),
    [references, sortBy, sortDir]
  );
  const sortedCitedBy = useMemo(
    () => sortCitationWorks(citedBy, sortBy, sortDir),
    [citedBy, sortBy, sortDir]
  );
  const sortedRelated = useMemo(
    () => sortCitationWorks(related, sortBy, sortDir),
    [related, sortBy, sortDir]
  );

  const statusBanner = (() => {
    if (status === 'loading') {
      return (
        <div className="flex items-center gap-2 px-3 py-2 rounded border border-border bg-secondary/30 text-xs text-secondary-foreground">
          <RefreshCw className="w-3.5 h-3.5 text-accent animate-spin" />
          {t('citation.status.loading')}
        </div>
      );
    }
    if (status === 'not-found') {
      return (
        <div className="flex flex-col gap-1 px-3 py-2 rounded border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-400">
          <div className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5" />
            <span>{t('citation.status.notFound')}</span>
          </div>
          {localEntries.length > 0 && (
            <span className="text-[10px] opacity-85">{t('citation.fallback.hint')}</span>
          )}
        </div>
      );
    }
    if (status === 'rate-limited' || status === 'network' || status === 'timeout') {
      const messageKey =
        status === 'rate-limited'
          ? 'citation.status.rateLimited'
          : status === 'timeout'
            ? 'citation.status.timeout'
            : 'citation.status.network';
      return (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded border border-error/30 bg-error/10 text-[11px] text-error">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
            <span>{t(messageKey as any)}</span>
          </div>
          <button
            type="button"
            onClick={() => postMessage({ type: 'request-citations' })}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-error/30 hover:bg-error/10 text-[10px] font-semibold"
          >
            <RefreshCw className="w-3 h-3" />
            {t('citation.retry')}
          </button>
        </div>
      );
    }
    if (status === 'idle' && localEntries.length > 0) {
      return (
        <div className="px-3 py-1.5 rounded border border-border bg-secondary/20 text-[10px] text-secondary-foreground/75">
          {t('citation.status.localFallback')}
        </div>
      );
    }
    return null;
  })();

  const handleToggleSort = (key: CitationSortKey) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(key);
      setSortDir('desc');
    }
  };

  const renderEntryActions = (entry: CitationEntry, idx: number) => {
    const local = entry.local;
    const work = entry.work;
    const id = `${entry.key}-${local?.index ?? idx}`;
    return (
      <div className="mt-2 pt-2 border-t border-border/30 flex flex-wrap items-center gap-1.5">
        {local && (
          <button
            type="button"
            onClick={() => previewCitation(entry.key, local)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-accent/40 bg-accent/10 hover:bg-accent/20 text-[10px] font-semibold text-accent transition-colors"
          >
            <BookOpen className="w-3 h-3" />
            {t('citation.previewPage', { page: local.pageNumber })}
          </button>
        )}
        {work ? (
          <WorkActions work={work} id={id} t={t} copiedKey={copiedKey} onCopy={copyBibTeX} />
        ) : local ? (
          <button
            type="button"
            disabled={llmPendingIndex === local.index}
            onClick={() => {
              setLlmPendingIndex(local.index ?? null);
              setCitationLlmNotice(null);
              postMessage({
                type: 'resolve-local-citation',
                key: entry.key,
                index: local.index
              });
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-secondary/40 hover:bg-secondary text-[10px] font-semibold text-foreground transition-colors disabled:opacity-60"
          >
            <Sparkles className={`w-3 h-3 text-accent ${llmPendingIndex === local.index ? 'animate-pulse' : ''}`} />
            {llmPendingIndex === local.index ? t('citation.llmParsing') : t('citation.llmParse')}
          </button>
        ) : null}
      </div>
    );
  };

  const renderReferenceCard = (entry: CitationEntry, idx: number) => {
    const local = entry.local;
    const work = entry.work;
    const id = `${entry.key}-${local?.index ?? idx}`;
    return (
      <article key={id} className="rounded-lg border border-border bg-card/20 p-3 flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono font-bold text-[11px] text-accent">
            [{entry.key}]
          </span>
          {local && (
            <span className="text-[10px] text-secondary-foreground/65">
              {t('citation.localReference')} · P.{local.pageNumber}
            </span>
          )}
          {work?.year !== undefined && (
            <span className="inline-flex items-center gap-0.5 text-[10px] text-secondary-foreground/70">
              <Calendar className="w-2.5 h-2.5" />
              {work.year}
            </span>
          )}
          {work?.citedByCount !== undefined && (
            <span className="inline-flex items-center gap-0.5 text-[10px] text-secondary-foreground/70">
              <Quote className="w-2.5 h-2.5" />
              {t('citation.paper.citedBy', { count: work.citedByCount })}
            </span>
          )}
          {work?.isRetracted === true && <RetractedBadge label={t('journal.retractedBadge')} />}
        </div>

        {work ? (
          <>
            {work.title && (
              <div className="text-xs font-bold leading-snug text-foreground select-text break-words">
                {work.title}
              </div>
            )}
            {work.authors && work.authors.length > 0 && (
              <div className="text-[10px] text-secondary-foreground/80 leading-relaxed select-text">
                {formatAuthors(work.authors, t('popover.authorsMore'))}
              </div>
            )}
            {work.venue && (
              <div className="text-[10px] text-secondary-foreground/65 italic select-text">{work.venue}</div>
            )}
            {work.abstract && (
              <AbstractSection
                abstract={work.abstract}
                showLabel={t('citation.showAbstract')}
                hideLabel={t('citation.hideAbstract')}
              />
            )}
            {entry.llmParsed && (
              <div className="text-[9.5px] text-accent/80">{t('citation.llmSuccess')}</div>
            )}
          </>
        ) : local ? (
          <LocalTextBlock
            text={local.text}
            showMore={t('citation.showMore')}
            showLess={t('citation.showLess')}
          />
        ) : null}

        {renderEntryActions(entry, idx)}
      </article>
    );
  };

  const renderWorkCard = (work: CitationWork) => {
    const id = work.id;
    return (
      <article key={id} className="rounded-lg border border-border bg-card/20 p-3 flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[10px] text-secondary-foreground/60">
            {workKey(work)}
          </span>
          {work.isRetracted === true && <RetractedBadge label={t('journal.retractedBadge')} />}
        </div>
        <WorkMeta work={work} t={t} />
        {work.abstract && (
          <AbstractSection
            abstract={work.abstract}
            showLabel={t('citation.showAbstract')}
            hideLabel={t('citation.hideAbstract')}
          />
        )}
        <div className="mt-2 pt-2 border-t border-border/30 flex flex-wrap items-center gap-1.5">
          <WorkActions work={work} id={id} t={t} copiedKey={copiedKey} onCopy={copyBibTeX} />
        </div>
      </article>
    );
  };

  const activeList = (() => {
    if (direction === 'references') {
      if (sortedReferences.length === 0) {
        return <div className="text-xs text-secondary-foreground/60 py-6 text-center">{t('citation.noReferences')}</div>;
      }
      return <div className="flex flex-col gap-2.5">{sortedReferences.map(renderReferenceCard)}</div>;
    }
    const works = direction === 'citedBy' ? sortedCitedBy : sortedRelated;
    if (works.length === 0) {
      return (
        <div className="text-xs text-secondary-foreground/60 py-6 text-center">
          {direction === 'citedBy' ? t('citation.noCitedBy') : t('citation.noRelated')}
        </div>
      );
    }
    return <div className="flex flex-col gap-2.5">{works.map(renderWorkCard)}</div>;
  })();

  const subViewBar = (
    <div className="inline-flex self-start rounded-md border border-border bg-secondary/40 p-0.5 text-[11px]">
      <button
        type="button"
        onClick={() => setSubView('citations')}
        className={`rounded px-2.5 py-0.5 transition-colors ${
          subView === 'citations'
            ? 'bg-editor-bg font-semibold text-editor-fg shadow-sm'
            : 'text-secondary-foreground/75 hover:text-editor-fg'
        }`}
      >
        {t('topic.subtab.citations')}
      </button>
      <button
        type="button"
        onClick={() => setSubView('topics')}
        className={`rounded px-2.5 py-0.5 transition-colors ${
          subView === 'topics'
            ? 'bg-editor-bg font-semibold text-editor-fg shadow-sm'
            : 'text-secondary-foreground/75 hover:text-editor-fg'
        }`}
      >
        {t('topic.subtab.tracker')}
      </button>
    </div>
  );

  if (subView === 'topics') {
    return (
      <div className="flex flex-col gap-3">
        {subViewBar}
        <TopicTrackerPanel />
      </div>
    );
  }

  if (!citationState && bibliographyEntries.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        {subViewBar}
        <div className="flex flex-col items-center justify-center py-10 text-center text-secondary-foreground/60">
          <FileText className="w-9 h-9 mb-3 opacity-40 text-accent/60" />
          <p className="text-xs italic">{t('citation.empty')}</p>
        </div>
      </div>
    );
  }

  const directionTabs: Array<{ id: CitationDirectionTab; label: string; count: number }> = [
    { id: 'references', label: t('citation.tab.references'), count: references.length },
    { id: 'citedBy', label: t('citation.tab.citedBy'), count: citedBy.length },
    { id: 'related', label: t('citation.tab.related'), count: related.length }
  ];

  return (
    <div className="flex flex-col gap-3">
      {subViewBar}
      {modal}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {directionTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setDirection(tab.id)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                direction === tab.id
                  ? 'bg-accent/15 border-accent/50 text-accent'
                  : 'bg-secondary/30 border-border text-secondary-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
              <span className="text-[9px] opacity-70">{tab.count}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleToggleSort('year')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[10px] font-semibold transition-colors ${
              sortBy === 'year' ? 'border-accent/50 bg-accent/10 text-accent' : 'border-border bg-secondary/30 text-secondary-foreground'
            }`}
          >
            <Calendar className="w-3 h-3" />
            {t('citation.sort.year')}
            <ArrowUpDown className="w-2.5 h-2.5 opacity-70" />
          </button>
          <button
            type="button"
            onClick={() => handleToggleSort('citedBy')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[10px] font-semibold transition-colors ${
              sortBy === 'citedBy' ? 'border-accent/50 bg-accent/10 text-accent' : 'border-border bg-secondary/30 text-secondary-foreground'
            }`}
          >
            <Quote className="w-3 h-3" />
            {t('citation.sort.citedBy')}
            <ArrowUpDown className="w-2.5 h-2.5 opacity-70" />
          </button>
          <span className="text-[9px] text-secondary-foreground/55">
            {sortDir === 'asc' ? t('citation.sort.asc') : t('citation.sort.desc')}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => postMessage({ type: 'request-citations' })}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-secondary/30 hover:bg-secondary text-[10px] font-semibold text-secondary-foreground transition-colors"
        >
          <RefreshCw className="w-3 h-3" />
          {t('citation.refresh')}
        </button>
        <button
          type="button"
          onClick={() => postMessage({ type: 'extend-bibliography-scan' })}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-secondary/30 hover:bg-secondary text-[10px] font-semibold text-secondary-foreground transition-colors"
        >
          <Search className="w-3 h-3" />
          {t('citation.extendScan')}
        </button>
        {citationState?.paper?.source && (
          <span className="ml-auto text-[9px] text-secondary-foreground/50 uppercase">
            {citationState.paper.source === 'openalex'
              ? t('citation.source.openalex')
              : citationState.paper.source === 'semantic-scholar'
                ? t('citation.source.semanticScholar')
                : citationState.paper.source}
          </span>
        )}
      </div>

      {statusBanner}

      {duplicateKeys.length > 0 && (
        <div className="px-3 py-1.5 rounded border border-amber-500/30 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-400">
          {t('citation.duplicateKey', { key: duplicateKeys.join(', ') })}
        </div>
      )}

      {citationLlmNotice && (
        <div
          className={`px-3 py-1.5 rounded border text-[10px] ${
            citationLlmNotice.ok
              ? 'border-success/30 bg-success/10 text-success'
              : 'border-error/30 bg-error/10 text-error'
          }`}
        >
          {citationLlmNotice.ok
            ? t('citation.llmSuccess')
            : citationLlmNotice.errorCode === 'no-llm'
              ? t('citation.llmNoLlm')
              : t('citation.llmFailed', { detail: citationLlmNotice.error || '' })}
        </div>
      )}

      {activeList}
    </div>
  );
};
