import { BookOpen, Inbox, LayoutGrid, RefreshCw, Search, X } from 'lucide-react';
import { clearSearch, useHome, patch, search } from './store';
import { HomeTopBar } from './components/HomeTopBar';
import { SearchHero } from './components/SearchHero';
import { FilterBar } from './components/FilterBar';
import { TopicLibraryRail, TopicOverview } from './components/TopicLibraryRail';
import { TopicFeed } from './components/TopicFeed';
import { PaperResultCard } from './components/PaperResultCard';
import { LocalLibraryTab } from './components/LocalLibraryTab';
import { DownloadSettingsModal } from './components/DownloadSettingsModal';

function Results() {
  const { t, result, loading, config, feedView, todayCount, totalUnreadCount } = useHome();
  if (!result && !loading && config?.queries.length) {
    return (
      <section className="discover-hub">
        <nav className="feed-tabs" aria-label={t('home.allUpdates')}>
          <button
            type="button"
            aria-pressed={feedView === 'today'}
            onClick={() => patch({ feedView: 'today' })}
          >
            <Inbox />
            {t('home.feedToday')}
            {todayCount > 0 && <span className="tab-count">{todayCount}</span>}
          </button>
          <button
            type="button"
            aria-pressed={feedView === 'unread'}
            onClick={() => patch({ feedView: 'unread' })}
          >
            {t('home.feedUnread')}
            {totalUnreadCount > 0 && <span className="tab-count unread">{totalUnreadCount}</span>}
          </button>
          <button
            type="button"
            aria-pressed={feedView === 'overview'}
            onClick={() => patch({ feedView: 'overview' })}
          >
            <LayoutGrid />
            {t('home.overviewTitle')}
          </button>
        </nav>
        {feedView === 'overview' ? <TopicOverview /> : <TopicFeed />}
      </section>
    );
  }
  const failed = result && !result.sources.some((s) => s.status === 'ok');
  const partial = result?.sources.some((s) => s.status !== 'ok' && s.status !== 'skipped');
  return (
    <section aria-live="polite">
      {(result || loading) && (
        <div className="row spread wrap">
          <h2>
            {t('home.results')}{result && ' · ' + result.papers.length}
          </h2>
          <div className="row wrap">
            {partial && !failed && <small>{t('home.partial')}</small>}
            <button
              type="button"
              disabled={loading}
              title={t('home.refreshResults')}
              onClick={() => result && search(result.query)}
            >
              <RefreshCw />
              {t('home.refreshResults')}
            </button>
            <button type="button" title={t('home.clear')} onClick={clearSearch}>
              <X />
              {t('home.clear')}
            </button>
          </div>
        </div>
      )}
      {result?.papers.length ? (
        result.papers.map((p) => <PaperResultCard key={p.id} paper={p} />)
      ) : (
        <div className="empty">
          {loading ? <Search /> : <BookOpen />}
          <p>
            {loading
              ? t('home.loading')
              : !result
                ? t('home.start')
                : failed
                  ? result.sources.length === 1 && result.sources[0].status === 'skipped'
                    ? t('home.skip')
                    : t('home.failed')
                  : t('home.empty')}
          </p>
          {failed && <button onClick={() => search(result.query)}>{t('home.retry')}</button>}
        </div>
      )}
    </section>
  );
}

export function HomeApp() {
  const { config, tab, modal, error, t, result, loading } = useHome();
  return (
    <>
      <HomeTopBar />
      {error && (
        <div className="notice row spread" role="alert">
          {t('home.error')}
          <button title={t('common.close')} onClick={() => patch({ error: false })}>
            <X />
          </button>
        </div>
      )}
      {config &&
        (tab === 'library' ? (
          <LocalLibraryTab />
        ) : (
          <div className="layout discover">
            <TopicLibraryRail />
            <main>
              <SearchHero />
              {(result || loading) && <FilterBar />}
              <Results />
            </main>
          </div>
        ))}
      {config && modal && <DownloadSettingsModal />}
    </>
  );
}
