import type { TopicPaperSource, TopicSearchFilters, TopicSearchSort } from '../../../types/models';
import { patch, search, sources, useHome } from '../store';

export function FilterBar() {
  const { filters, sort, t, result, loading, input } = useHome();
  function change(next: TopicSearchFilters, order = sort) {
    patch({ filters: next, sort: order });
    if (result || loading) search(input, order, next);
  }
  return (
    <div className="filters row wrap">
      <select
        aria-label={t('home.year')}
        value={filters.yearRange ?? 'all'}
        onChange={(e) => change({ ...filters, yearRange: e.target.value as TopicSearchFilters['yearRange'] })}
      >
        <option value="all">{t('home.year')}</option>
        <option value="1y">{t('home.1y')}</option>
        <option value="3y">{t('home.3y')}</option>
      </select>
      <select
        aria-label={t('home.sources')}
        value={filters.sources?.[0] ?? ''}
        onChange={(e) =>
          change({ ...filters, sources: e.target.value ? [e.target.value as TopicPaperSource] : undefined })
        }
      >
        <option value="">{t('home.sources')}</option>
        {Object.entries(sources).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <label>
        <input
          type="checkbox"
          checked={!!filters.onlyOaPdf}
          onChange={(e) => change({ ...filters, onlyOaPdf: e.target.checked })}
        />
        {t('home.pdf')}
      </label>
      <label>
        <input
          type="checkbox"
          checked={!!filters.hideRetracted}
          onChange={(e) => change({ ...filters, hideRetracted: e.target.checked })}
        />
        {t('home.hide')}
      </label>
      <select
        className="end"
        aria-label={t('home.sort')}
        value={sort}
        onChange={(e) => change(filters, e.target.value as TopicSearchSort)}
      >
        {(['newest', 'cited', 'relevance'] as const).map((k) => (
          <option key={k} value={k}>
            {t(`home.${k}`)}
          </option>
        ))}
      </select>
    </div>
  );
}
