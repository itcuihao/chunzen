import { BookOpen, Search, X } from 'lucide-react';
import { useHome, patch, search } from './store';
import { HomeTopBar } from './components/HomeTopBar';
import { SearchHero } from './components/SearchHero';
import { FilterBar } from './components/FilterBar';
import { TopicLibraryRail } from './components/TopicLibraryRail';
import { PaperResultCard } from './components/PaperResultCard';
import { LocalLibraryTab } from './components/LocalLibraryTab';
import { DownloadSettingsModal } from './components/DownloadSettingsModal';

function Results() {
  const { t, result, loading } = useHome();
  const failed = result && !result.sources.some((s) => s.status === 'ok');
  const partial = result?.sources.some((s) => s.status !== 'ok' && s.status !== 'skipped');
  return (
    <section aria-live="polite">
      {result && (
        <div className="row spread">
          <h2>
            {t('home.results')} · {result.papers.length}
          </h2>
          {partial && !failed && <small>{t('home.partial')}</small>}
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
          <div className="layout">
            <main>
              <SearchHero />
              <FilterBar />
              <Results />
            </main>
            <TopicLibraryRail />
          </div>
        ))}
      {config && modal && <DownloadSettingsModal />}
    </>
  );
}
