import { FunctionComponent, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, Compass, Plus, Tag, X } from 'lucide-react';
import { useStore } from '../store';
import { useI18n } from '../i18n';
import { postMessage } from '../vscode';
import { mergePaperKeywords } from '../../../services/keywordExtractor';

const MAX_WATCH_TOPICS = 30;

export const PaperKeywordsCard: FunctionComponent<{ defaultExpanded?: boolean }> = ({
  defaultExpanded = true,
}) => {
  const { t } = useI18n();
  const activePdfUri = useStore((s) => s.activePdfUri);
  const paperKeywords = useStore((s) => s.paperKeywords);
  const journalKeywords = useStore((s) => s.journalInfo?.keywords);
  const citationKeywords = useStore((s) => s.citationState?.paper?.keywords);
  const topicWatchQueries = useStore((s) => s.topicWatchQueries);

  const keywords = useMemo(
    () => mergePaperKeywords(paperKeywords, journalKeywords, citationKeywords),
    [paperKeywords, journalKeywords, citationKeywords]
  );

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [selected, setSelected] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [labelDraft, setLabelDraft] = useState('');
  const [draftEdited, setDraftEdited] = useState(false);
  const [lastAddedQuery, setLastAddedQuery] = useState<string | null>(null);

  // Reset selection when switching active PDF
  useEffect(() => {
    setExpanded(defaultExpanded);
    setSelected([]);
    setDraft('');
    setLabelDraft('');
    setDraftEdited(false);
    setLastAddedQuery(null);
  }, [activePdfUri, defaultExpanded]);

  const trackedSet = useMemo(
    () => new Set(topicWatchQueries.map((w) => w.query.trim().toLowerCase())),
    [topicWatchQueries]
  );

  const atLimit = topicWatchQueries.length >= MAX_WATCH_TOPICS;

  const selectedSet = new Set(selected.map(kw => kw.toLowerCase()));
  const isSelected = (kw: string) => selectedSet.has(kw.toLowerCase());

  const updateSelection = (next: string[]) => {
    setLastAddedQuery(null);
    setSelected(next);
    if (!draftEdited || next.length === 0) setDraft(next.join(' '));
    if (!next.length) {
      setDraftEdited(false);
      setLabelDraft('');
    }
  };

  const toggleKeyword = (kw: string) => {
    updateSelection(isSelected(kw)
      ? selected.filter(item => item.toLowerCase() !== kw.toLowerCase())
      : [...selected, kw]);
  };

  const handleClear = () => {
    setSelected([]);
    setDraft('');
    setLabelDraft('');
    setDraftEdited(false);
  };

  const normalizedDraft = draft.trim();
  const draftAlreadyTracked = normalizedDraft ? trackedSet.has(normalizedDraft.toLowerCase()) : false;

  const handleAddCombined = () => {
    if (!normalizedDraft || draftAlreadyTracked || atLimit) return;
    postMessage({
      type: 'topic-watch-add',
      addOnly: true,
      query: normalizedDraft,
      label: labelDraft.trim() || undefined,
      keywords: draftEdited ? undefined : selected,
      sort: 'relevance',
    });
    setLastAddedQuery(normalizedDraft);
    handleClear();
  };

  const toAdd = selected
    .filter(kw => !trackedSet.has(kw.toLowerCase()))
    .slice(0, Math.max(0, MAX_WATCH_TOPICS - topicWatchQueries.length));

  const handleAddEach = () => {
    if (!toAdd.length) return;
    for (const query of toAdd) {
      postMessage({ type: 'topic-watch-add', addOnly: true, query, sort: 'relevance' });
    }
    setLastAddedQuery(toAdd[0]);
    handleClear();
  };

  const handleOpenTracker = (query?: string) => {
    postMessage({ type: 'open-home', ...(query ? { query } : {}) });
    postMessage({ type: 'telemetry', event: 'feature_use', props: { feature: 'topic_tracker' } });
  };

  if (keywords.length === 0) return null;

  const preview = keywords.slice(0, 3);
  const remaining = keywords.length - preview.length;
  const toggleLabel = expanded ? t('keywords.collapse') : t('keywords.expand');

  return (
    <section className="glass-panel rounded-lg border border-border bg-card overflow-hidden shadow-sm">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <h2 className="flex-1 min-w-0">
          <button
            type="button"
            aria-expanded={expanded}
            title={toggleLabel}
            onClick={() => setExpanded(!expanded)}
            className="flex items-center gap-1.5 max-w-full text-xs font-semibold text-foreground hover:text-accent"
          >
            <Tag className="w-3.5 h-3.5 text-accent shrink-0" />
            <span className="truncate">{t('keywords.title')}</span>
            <span className="text-[10px] text-secondary-foreground/70 tabular-nums">({keywords.length})</span>
            <ChevronDown className={expanded ? 'w-3.5 h-3.5 rotate-180' : 'w-3.5 h-3.5'} />
          </button>
        </h2>
        <button
          type="button"
          onClick={() => handleOpenTracker(lastAddedQuery ?? undefined)}
          className="inline-flex items-center gap-1 text-[10px] font-medium text-secondary-foreground hover:text-accent transition-colors shrink-0"
        >
          <Compass className="w-3 h-3" />
          {t('keywords.openTracker')}
        </button>
      </div>

      {!expanded ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="flex w-full items-center gap-2 px-3 pb-2 text-[11px] text-left text-secondary-foreground"
        >
          <span className="flex-1 truncate">{preview.join(' · ')}</span>
          <span className="shrink-0 text-accent">
            {remaining ? t('keywords.moreCount', { n: remaining }) : t('keywords.expand')}
          </span>
        </button>
      ) : (
        <div className="px-3 pb-3 flex flex-col gap-2">
          <div className="flex gap-1.5 text-[11px] text-accent">
            <button
              type="button"
              className="px-2 py-0.5 rounded border border-border hover:bg-accent/10"
              onClick={() => updateSelection(keywords)}
            >
              {t('keywords.selectAll')}
            </button>
            <button
              type="button"
              className="px-2 py-0.5 rounded border border-border hover:bg-accent/10"
              onClick={() => updateSelection(keywords.filter(kw => !isSelected(kw)))}
            >
              {t('keywords.invertSelection')}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {keywords.map((kw) => {
              const checked = isSelected(kw);
              const isTracked = trackedSet.has(kw.toLowerCase());
              return (
                <button
                  key={kw}
                  type="button"
                  aria-pressed={checked}
                  title={isTracked ? t('keywords.alreadyTracked') : kw}
                  onClick={() => toggleKeyword(kw)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border transition-colors text-left max-w-full ${
                    checked
                      ? 'bg-accent/15 border-accent/55 text-accent font-medium'
                      : isTracked
                        ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-700 dark:text-emerald-300 hover:border-accent/45'
                        : 'bg-secondary/45 border-border text-foreground hover:border-accent/45 hover:bg-secondary/70'
                  }`}
                >
                  {checked ? (
                    <Check className="w-3 h-3 shrink-0" />
                  ) : isTracked ? (
                    <Check className="w-2.5 h-2.5 shrink-0 opacity-80" />
                  ) : (
                    <Plus className="w-2.5 h-2.5 shrink-0 opacity-60" />
                  )}
                  <span className="truncate">{kw}</span>
                </button>
              );
            })}
          </div>

          {selected.length > 0 ? (
            <div className="flex flex-col gap-2 pt-2 border-t border-border/50">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setDraftEdited(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleAddCombined();
                  }}
                  placeholder={t('keywords.corpusPlaceholder')}
                  className="flex-1 min-w-0 px-2.5 py-1 rounded-md border border-border bg-background text-foreground text-xs placeholder:text-secondary-foreground/55 outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={handleClear}
                  title={t('keywords.clearSelection')}
                  aria-label={t('keywords.clearSelection')}
                  className="p-1 rounded-md border border-border bg-secondary/40 text-secondary-foreground hover:text-foreground shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <input
                type="text"
                value={labelDraft}
                onChange={e => setLabelDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleAddCombined();
                }}
                aria-label={t('keywords.labelPlaceholder')}
                placeholder={t('keywords.labelPlaceholder')}
                className="min-w-0 px-2.5 py-1 rounded-md border border-border bg-background text-foreground text-xs placeholder:text-secondary-foreground/55 outline-none focus:border-accent"
              />

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={!normalizedDraft || draftAlreadyTracked || atLimit}
                  onClick={handleAddCombined}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-accent/50 bg-accent/15 text-[11px] font-semibold text-accent hover:bg-accent/25 disabled:opacity-45 transition-colors"
                >
                  {draftAlreadyTracked ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                  {draftAlreadyTracked ? t('keywords.alreadyTracked') : t('keywords.addCombined')}
                </button>

                {selected.length > 1 && toAdd.length > 0 && !atLimit && (
                  <button
                    type="button"
                    onClick={handleAddEach}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border bg-secondary/45 text-[11px] font-medium text-foreground hover:border-accent/45 transition-colors"
                  >
                    <Plus className="w-3 h-3" />
                    {t('keywords.addEach', { n: toAdd.length })}
                  </button>
                )}

                {atLimit && !draftAlreadyTracked && (
                  <span className="text-[10px] text-amber-700 dark:text-amber-300">
                    {t('keywords.limitReached')}
                  </span>
                )}
              </div>
            </div>
          ) : lastAddedQuery ? (
            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-border/40 text-[11px]">
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 truncate">
                <Check className="w-3 h-3 shrink-0" />
                {t('keywords.addedNotice')}: {lastAddedQuery}
              </span>
              <button
                type="button"
                onClick={() => handleOpenTracker(lastAddedQuery)}
                className="inline-flex items-center gap-0.5 text-accent hover:underline font-medium shrink-0"
              >
                {t('keywords.viewInTracker')}
                <ArrowUpRight className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <p className="text-[10px] text-secondary-foreground/65 leading-snug">
              {t('keywords.hint')}
            </p>
          )}
        </div>
      )}
    </section>
  );
};
