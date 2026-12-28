import { Check, Plus, Search, X } from 'lucide-react';
import { clearSearch, patch, search, useHome } from '../store';
import { send } from '../vscode';

export function SearchHero() {
  const { t, input, config, sort, result, filters, activeWatchId } = useHome();
  const watches = config!.queries;
  const label = watches.find(w => w.id === activeWatchId)?.label;
  const query = input.trim();
  const tracked = watches.some((w) => w.query.toLowerCase() === query.toLowerCase());
  const baseline =
    result?.query === query &&
    result.sort === sort &&
    result.sources.some((s) => s.status === 'ok') &&
    !filters.sources &&
    !filters.hideRetracted &&
    !filters.onlyOaPdf &&
    (!filters.yearRange || filters.yearRange === 'all');
  return (
    <form
      className="topic-search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        search();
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
        className="track-topic"
        aria-label={t(tracked ? 'home.tracked' : 'home.track')}
        disabled={!query || tracked || watches.length >= 30}
        title={watches.length >= 30 && !tracked ? t('home.limit') : t(tracked ? 'home.tracked' : 'home.track')}
        onClick={() => {
          send({
            type: 'home-watch-add',
            addOnly: true,
            query,
            sort,
            autoCheck: config!.defaultCheckInterval,
            knownPaperIds: baseline ? result.papers.map((p) => p.id) : undefined,
          });
          if (!baseline) search(query, sort, {});
        }}
      >
        {tracked ? <Check /> : <Plus />}
        <span>{t(tracked ? 'home.tracked' : 'home.track')}</span>
      </button>
      <button className="primary" disabled={!query}>
        {t('home.search')}
      </button>
    </form>
  );
}
