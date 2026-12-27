import { FunctionComponent, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Database,
  ExternalLink,
  FileText,
  Loader2,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
  X
} from 'lucide-react';
import { postMessage } from '../vscode';
import { useStore } from '../store';
import { useI18n } from '../i18n';
import type { RetractionStatus, TopicPaper, TopicSearchSort } from '../../../types/models';

let topicReqSeq = 0;

function formatAuthors(authors: string[]): string {
  if (authors.length === 0) return '';
  if (authors.length <= 3) return authors.join(', ');
  return `${authors.slice(0, 3).join(', ')} et al.`;
}

function sourceLabel(source: 'openalex' | 'arxiv' | 'pubmed' | 'semantic-scholar'): string {
  if (source === 'openalex') return 'OpenAlex';
  if (source === 'pubmed') return 'PubMed';
  if (source === 'arxiv') return 'arXiv';
  return 'S2';
}

export const TopicTrackerPanel: FunctionComponent<{ onOpenHome?: (query: string) => void }> = ({ onOpenHome }) => {
  const { t } = useI18n();
  const watchQueries = useStore((s) => s.topicWatchQueries);
  const lastResultQuery = useStore((s) => s.topicSearchQuery);
  const sort = useStore((s) => s.topicSearchSort);
  const loading = useStore((s) => s.topicSearchLoading);
  const papers = useStore((s) => s.topicSearchPapers);
  const sources = useStore((s) => s.topicSearchSources);
  const rwMeta = useStore((s) => s.retractionIndexMeta);
  const rwError = useStore((s) => s.retractionIndexError);
  const setSort = useStore((s) => s.setTopicSearchSort);
  const startSearch = useStore((s) => s.startTopicSearch);

  const [inputValue, setInputValue] = useState(lastResultQuery);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const hasSearched = sources.length > 0;

  const activeSources = sources.filter((s) => s.status !== 'skipped');
  const allSourcesFailed = !loading && activeSources.length > 0 && activeSources.every((s) => s.status !== 'ok');

  const runSearch = (nextQuery: string, nextSort: TopicSearchSort = sort) => {
    const trimmed = nextQuery.trim();
    if (!trimmed) return;
    const requestId = ++topicReqSeq;
    setInputValue(trimmed);
    setExpandedIds(new Set());
    startSearch(requestId, trimmed, nextSort);
    postMessage({ type: 'topic-search', requestId, query: trimmed, sort: nextSort });
  };

  const handleSaveWatch = () => {
    const trimmed = inputValue.trim();
    if (!trimmed) return;
    const matchesCurrentResult =
      !loading && activeSources.some(source => source.status === 'ok') && trimmed === lastResultQuery;
    postMessage({
      type: 'topic-watch-add',
      query: trimmed,
      sort,
      resultCount: matchesCurrentResult ? papers.length : undefined
    });
  };

  const toggleAbstract = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openExternal = (url: string | undefined) => {
    if (!url) return;
    postMessage({ type: 'open-external-url', url });
  };

  const renderRetractionBadge = (status: RetractionStatus, reason?: string) => {
    if (status === 'unknown') return null;
    if (status === 'retracted') {
      return (
        <span
          title={reason || t('topic.rw.retracted')}
          className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 text-[10px] font-medium text-red-600"
        >
          <ShieldAlert className="h-3 w-3 shrink-0" />
          {t('topic.rw.retracted')}
        </span>
      );
    }
    if (status === 'expression-of-concern') {
      return (
        <span
          title={reason || t('topic.rw.concern')}
          className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700"
        >
          <AlertTriangle className="h-3 w-3 shrink-0" />
          {t('topic.rw.concern')}
        </span>
      );
    }
    if (status === 'corrected') {
      return (
        <span
          title={reason || t('topic.rw.corrected')}
          className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent"
        >
          <FileText className="h-3 w-3 shrink-0" />
          {t('topic.rw.corrected')}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-600/10 px-1.5 py-0.5 text-[10px] text-emerald-700">
        <ShieldCheck className="h-3 w-3 shrink-0" />
        {t('topic.rw.clear')}
      </span>
    );
  };

  const renderPaperCard = (paper: TopicPaper) => {
    const expanded = expandedIds.has(paper.id);
    const authorsLine = formatAuthors(paper.authors);
    return (
      <article
        key={paper.id}
        className="rounded-lg border border-border bg-secondary/20 p-2.5 text-left transition-colors hover:border-accent/40"
      >
        <div className="flex items-start justify-between gap-2">
          <h4 className="text-[12px] font-semibold leading-snug text-editor-fg break-words">
            {paper.title}
          </h4>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-secondary-foreground/75">
          {authorsLine && <span className="truncate max-w-full">{authorsLine}</span>}
          {paper.venue && <span className="italic">{paper.venue}</span>}
          {(paper.publishedDate || paper.year) && (
            <span>{paper.publishedDate || paper.year}</span>
          )}
          {paper.citedByCount !== undefined && (
            <span>{t('topic.citedCount', { count: paper.citedByCount })}</span>
          )}
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {paper.sources.map((src) => (
            <span
              key={src}
              className="rounded border border-border bg-secondary/40 px-1.5 py-0.5 text-[9px] text-secondary-foreground/80"
            >
              {sourceLabel(src)}
            </span>
          ))}
          {renderRetractionBadge(paper.retractionStatus, paper.retractionEntry?.reason)}
        </div>

        {paper.abstract && (
          <div className="mt-2">
            <p className={`text-[11px] leading-relaxed text-editor-fg/85 break-words ${expanded ? '' : 'line-clamp-3'}`}>
              {paper.abstract}
            </p>
            {paper.abstract.length > 180 && (
              <button
                type="button"
                onClick={() => toggleAbstract(paper.id)}
                className="mt-1 inline-flex items-center gap-0.5 text-[10px] text-accent hover:underline"
              >
                {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                {expanded ? t('topic.abstract.collapse') : t('topic.abstract.expand')}
              </button>
            )}
          </div>
        )}

        <div className="mt-2 pt-1.5 border-t border-border/50 flex flex-wrap items-center gap-1.5">
          {paper.openAccessPdfUrl && (
            <button
              type="button"
              onClick={() => openExternal(paper.openAccessPdfUrl)}
              className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/20 transition-colors"
            >
              <FileText className="h-3 w-3" />
              OA PDF
            </button>
          )}
          {paper.doi && (
            <button
              type="button"
              onClick={() => openExternal(`https://doi.org/${paper.doi}`)}
              className="inline-flex items-center gap-1 rounded border border-border bg-secondary/30 px-2 py-0.5 text-[10px] text-editor-fg/85 hover:bg-secondary/60 transition-colors"
            >
              <ExternalLink className="h-3 w-3" />
              DOI
            </button>
          )}
          {!paper.doi && paper.url && (
            <button
              type="button"
              onClick={() => openExternal(paper.url)}
              className="inline-flex items-center gap-1 rounded border border-border bg-secondary/30 px-2 py-0.5 text-[10px] text-editor-fg/85 hover:bg-secondary/60 transition-colors"
            >
              <ExternalLink className="h-3 w-3" />
              {t('topic.openLink')}
            </button>
          )}
          {paper.pubPeerUrl && (
            <button
              type="button"
              onClick={() => openExternal(paper.pubPeerUrl)}
              className="inline-flex items-center gap-1 rounded border border-border bg-secondary/30 px-2 py-0.5 text-[10px] text-secondary-foreground/80 hover:text-editor-fg hover:bg-secondary/60 transition-colors"
            >
              <ExternalLink className="h-3 w-3" />
              PubPeer
            </button>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="flex flex-col gap-2.5 animate-in fade-in duration-150">
      {onOpenHome && (
        <button className="self-start text-xs hover:underline" onClick={() => onOpenHome(inputValue.trim())}>
          {t('home.openTopics')}
        </button>
      )}
      {/* Search form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(inputValue, sort);
        }}
        className="flex flex-col gap-2 rounded-lg border border-border bg-secondary/20 p-2.5"
      >
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary-foreground/60" />
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={t('topic.searchPlaceholder')}
              className="w-full rounded-md border border-border bg-editor-bg py-1.5 pl-7 pr-2 text-[11px] text-editor-fg placeholder:text-secondary-foreground/50 focus:border-accent focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !inputValue.trim()}
            className="shrink-0 inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            {t('topic.searchBtn')}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-md border border-border bg-secondary/40 p-0.5 text-[10px]">
            {(['newest', 'cited'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  if (inputValue.trim()) runSearch(inputValue, mode);
                  else setSort(mode);
                }}
                className={`rounded px-2 py-0.5 transition-colors ${
                  sort === mode
                    ? 'bg-editor-bg font-medium text-editor-fg shadow-sm'
                    : 'text-secondary-foreground/75 hover:text-editor-fg'
                }`}
              >
                {mode === 'newest' ? t('topic.sort.newest') : t('topic.sort.cited')}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={!inputValue.trim()}
            onClick={handleSaveWatch}
            className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-[10px] text-secondary-foreground/80 hover:border-accent/40 hover:text-editor-fg disabled:opacity-40 transition-colors"
          >
            <Bookmark className="h-3 w-3" />
            {t('topic.watch.save')}
          </button>
        </div>
      </form>

      {/* Saved watch topics */}
      {watchQueries.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {watchQueries.map((item) => (
            <span
              key={item.id}
              className="inline-flex items-center gap-1 rounded-full border border-accent/35 bg-accent/10 pl-2 pr-1 py-0.5 text-[10px] text-editor-fg"
            >
              <button
                type="button"
                onClick={() => runSearch(item.query, item.sort)}
                className="hover:text-accent transition-colors"
              >
                {item.query}
              </button>
              {item.resultCount !== undefined && (
                <span className="text-[9px] text-secondary-foreground/70">{item.resultCount}</span>
              )}
              <button
                type="button"
                aria-label={t('topic.watch.remove')}
                onClick={() => postMessage({ type: 'topic-watch-remove', id: item.id })}
                className="rounded-full p-0.5 text-secondary-foreground/70 hover:bg-accent/20 hover:text-editor-fg"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Retraction Watch offline index status */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary/20 px-2.5 py-1.5 text-[10px]">
        <div className="flex items-center gap-1.5 text-secondary-foreground/80 min-w-0">
          <Database className="h-3 w-3 shrink-0 text-accent" />
          <span className="truncate">
            {rwMeta.loaded
              ? t('topic.rw.loaded', { count: rwMeta.entryCount })
              : t('topic.rw.unloaded')}
          </span>
        </div>
        <button
          type="button"
          onClick={() => postMessage({ type: 'retraction-index-import' })}
          className="shrink-0 inline-flex items-center gap-1 rounded border border-border bg-editor-bg px-2 py-0.5 text-[10px] text-editor-fg hover:border-accent/40 transition-colors"
        >
          <Upload className="h-3 w-3" />
          {t('topic.rw.import')}
        </button>
      </div>
      {rwError && (
        <p className="text-[10px] text-red-600 px-1">
          {rwError === 'empty-csv'
            ? t('topic.rw.emptyCsv')
            : rwError === 'csv-too-large'
              ? t('topic.rw.tooLarge')
              : rwError}
        </p>
      )}

      {/* Source status chips */}
      {sources.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-0.5 text-[10px] text-secondary-foreground/75">
          {sources.map((src) => (
            <span
              key={src.source}
              className="inline-flex items-center gap-1 rounded border border-border bg-secondary/20 px-1.5 py-0.5"
            >
              <span className="font-medium text-editor-fg">{sourceLabel(src.source)}</span>
              <span>
                {src.status === 'ok'
                  ? src.count
                  : src.status === 'skipped'
                    ? t('topic.source.byok')
                    : src.status === 'rate-limited'
                      ? '429'
                      : t('topic.source.failed')}
              </span>
            </span>
          ))}
        </div>
      )}

      {/* Results */}
      {loading && papers.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-secondary-foreground/75">
          <Loader2 className="h-4 w-4 animate-spin text-accent" />
          {t('topic.loading')}
        </div>
      ) : papers.length > 0 ? (
        <div className="flex flex-col gap-2">
          {papers.map(renderPaperCard)}
        </div>
      ) : allSourcesFailed ? (
        <p role="alert" className="py-8 text-center text-xs text-amber-700 px-4">
          {t('topic.allFailed')}
        </p>
      ) : hasSearched && !loading ? (
        <p className="py-8 text-center text-xs text-secondary-foreground/75">
          {t('topic.empty')}
        </p>
      ) : (
        <p className="py-8 text-center text-[11px] leading-relaxed text-secondary-foreground/75 px-4">
          {t('topic.hint')}
        </p>
      )}
    </div>
  );
};
