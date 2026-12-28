import { useState } from 'react';
import { Check, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { getTopicRuleKey, parseNegativeShorthand } from '../../../services/topicWatchRules';
import { clearSearch, patch, search, useHome } from '../store';
import { send } from '../vscode';
import { buildDraftFromWatch, TopicWatchEditor } from './TopicWatchEditor';

export function SearchHero() {
  const { t, input, config, sort, result, filters, activeWatchId } = useHome();
  const [rulesOpen, setRulesOpen] = useState(false);
  const watches = config!.queries;
  const activeWatch = watches.find(w => w.id === activeWatchId);
  const label = activeWatch?.label;
  const parsed = parseNegativeShorthand(input);
  const query = parsed.positiveQuery;
  const tracked = query
    ? watches.some((w) => getTopicRuleKey(w) === getTopicRuleKey({ query, excludeTerms: parsed.excludeTerms }))
    : false;
  const baseline =
    result?.query === query &&
    result.sort === sort &&
    result.sources.some((s) => s.status === 'ok') &&
    !filters.sources &&
    !filters.hideRetracted &&
    !filters.onlyOaPdf &&
    (!filters.yearRange || filters.yearRange === 'all') &&
    parsed.excludeTerms.length === 0;
  return (
    <div className="search-area">
      <form
        className="topic-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed.excludeTerms.length > 0 && !parsed.error) {
            search({ query: parsed.positiveQuery, excludeTerms: parsed.excludeTerms });
          } else {
            search();
          }
        }}
      >
        <Search />
        {label && <span className="watch-label" title={label}>{label}</span>}
        <input
          type="text"
          id="query"
          aria-label={t('home.search')}
          placeholder={t('home.placeholder')}
          value={input}
          onChange={(e) => patch({ input: e.target.value })}
        />
        {(input || result) && (
          <button
            type="button"
            aria-label={t('home.clear')}
            title={t('home.clear')}
            onClick={() => {
              clearSearch();
              document.getElementById('query')?.focus();
            }}
          >
            <X />
          </button>
        )}
        <button
          type="button"
          className="rules-toggle"
          aria-expanded={rulesOpen}
          title={t('home.rules')}
          onClick={() => setRulesOpen((open) => !open)}
        >
          <SlidersHorizontal />
          <span>{t('home.rules')}</span>
        </button>
        <button
          type="button"
          className="track-topic"
          aria-label={t(tracked ? 'home.tracked' : 'home.track')}
          disabled={!query || tracked || watches.length >= 30 || Boolean(parsed.error)}
          title={watches.length >= 30 && !tracked ? t('home.limit') : t(tracked ? 'home.tracked' : 'home.track')}
          onClick={() => {
            send({
              type: 'home-watch-add',
              addOnly: true,
              query,
              sort,
              autoCheck: config!.defaultCheckInterval,
              ...(parsed.excludeTerms.length > 0 ? { excludeTerms: parsed.excludeTerms } : {}),
              knownPaperIds: baseline ? result.papers.map((p) => p.id) : undefined,
            });
            if (!baseline) {
              search(
                parsed.excludeTerms.length > 0 ? { query, excludeTerms: parsed.excludeTerms } : query,
                sort,
                {}
              );
            }
          }}
        >
          {tracked ? <Check /> : <Plus />}
          <span>{t(tracked ? 'home.tracked' : 'home.track')}</span>
        </button>
        <button className="primary" disabled={!query || Boolean(parsed.error)}>
          {t('home.search')}
        </button>
      </form>
      {rulesOpen && (
        <TopicWatchEditor
          key={activeWatch?.id ?? `new-${query}`}
          initial={buildDraftFromWatch(
            activeWatch ?? {
              query,
              excludeTerms: parsed.excludeTerms,
              autoCheck: config!.defaultCheckInterval,
            }
          )}
          submitLabel={activeWatch ? t('home.save') : t('home.track')}
          onCancel={() => setRulesOpen(false)}
          onSave={(draft) => {
            if (activeWatch) {
              send({
                type: 'home-watch-update',
                id: activeWatch.id,
                patch: {
                  query: draft.query,
                  label: draft.label,
                  kind: draft.kind,
                  keywords: draft.keywords.length ? draft.keywords : undefined,
                  excludeTerms: draft.excludeTerms.length ? draft.excludeTerms : undefined,
                  issns: draft.issns.length ? draft.issns : undefined,
                  authors: draft.authors.length ? draft.authors : undefined,
                  autoCheck: draft.autoCheck,
                },
              });
            } else {
              send({
                type: 'home-watch-add',
                addOnly: true,
                query: draft.query,
                sort,
                label: draft.label || undefined,
                kind: draft.kind,
                keywords: draft.keywords.length ? draft.keywords : undefined,
                excludeTerms: draft.excludeTerms.length ? draft.excludeTerms : undefined,
                issns: draft.issns.length ? draft.issns : undefined,
                authors: draft.authors.length ? draft.authors : undefined,
                autoCheck: draft.autoCheck,
              });
            }
            setRulesOpen(false);
          }}
        />
      )}
    </div>
  );
}
