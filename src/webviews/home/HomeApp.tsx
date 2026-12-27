import { BookOpen, RefreshCw, Search, X } from 'lucide-react';
import { clearSearch, useHome, patch, search } from './store';
import { HomeTopBar } from './components/HomeTopBar';
import { SearchHero } from './components/SearchHero';
import { FilterBar } from './components/FilterBar';
import { TopicLibraryRail, TopicOverview } from './components/TopicLibraryRail';
import { PaperResultCard } from './components/PaperResultCard';
import { LocalLibraryTab } from './components/LocalLibraryTab';
import { DownloadSettingsModal } from './components/DownloadSettingsModal';

function Results() {
  const { t, result, loading, config } = useHome();
  if (!result && !loading && config?.queries.length) return <TopicOverview />;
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
  const { config, tab, modal, error, t } = useHome();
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
              <FilterBar />
              <Results />
            </main>
          </div>
        ))}
      {config && modal && <DownloadSettingsModal />}
    </>
  );
}
