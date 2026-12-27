import { Plus, Search, Star } from 'lucide-react';
import { patch, search, selectTopic, useHome } from '../store';
import { send } from '../vscode';

export function SearchHero() {
  const { t, input, config, sort, result, filters } = useHome();
  const watches = config!.queries;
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
    <section className="hero">
      <h1>{t('home.hero')}</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <Search />
        <input
          type="search"
          id="query"
          aria-label={t('home.search')}
          placeholder={t('home.placeholder')}
          value={input}
          onChange={(e) => patch({ input: e.target.value })}
        />
        <button
          type="button"
          disabled={!query || tracked || watches.length >= 30}
          title={watches.length >= 30 ? t('home.limit') : undefined}
          onClick={() => {
            send({
              type: 'home-watch-add',
              query,
              sort,
              autoCheck: config!.defaultCheckInterval,
              knownPaperIds: baseline ? result.papers.map((p) => p.id) : undefined,
            });
            if (!baseline) search(query, sort, {});
          }}
        >
          <Plus />
          {tracked ? t('home.tracked') : t('home.track')}
        </button>
        <button className="primary" disabled={!query}>
          {t('home.search')}
        </button>
      </form>
      <div className="row wrap pins">
        {watches
          .filter((w) => w.pinned)
          .slice(0, 5)
          .map((w) => (
            <button key={w.id} onClick={() => selectTopic(w.query)}>
              <Star />
              {w.query}
            </button>
          ))}
        <button
          onClick={() => {
            patch({ rail: 'topics' });
            requestAnimationFrame(() => document.getElementById('topics')?.focus());
          }}
        >
          {t('home.allTopics', { n: watches.length })}
        </button>
      </div>
    </section>
  );
}
