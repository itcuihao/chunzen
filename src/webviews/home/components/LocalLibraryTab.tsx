import { useState } from 'react';
import { BookOpen, FolderOpen, RefreshCw } from 'lucide-react';
import type { LocalPaperEntry } from '../../../types/models';
import { patch, useHome } from '../store';
import { openPdf, send } from '../vscode';
import { Directory } from './TopicLibraryRail';

const decisions = ['read-later', 'skim', 'skip', 'unmarked'] as const;
function ShelfCard({ entry: e }: { entry: LocalPaperEntry }) {
  const t = useHome((s) => s.t);
  const [note, setNote] = useState(e.comment);
  const save = (decision: LocalPaperEntry['decision']) =>
    send({ type: 'home-set-triage-decision', filePath: e.filePath, decision, comment: note });
  return (
    <article>
      <h3>{e.title}</h3>
      <p>{[e.authors?.join(', '), e.venue, e.year].filter(Boolean).join(' · ')}</p>
      <div className="meta row wrap">
        {e.folderTag && <small>{e.folderTag}</small>}
        {e.fileName}
      </div>
      <textarea
        aria-label={t('library.note')}
        rows={2}
        placeholder={t('library.note')}
        value={note}
        onChange={(ev) => setNote(ev.target.value)}
      />
      <footer className="row wrap">
        <select
          aria-label={t('library.stats')}
          value={e.decision ?? 'unmarked'}
          onChange={(ev) =>
            save(ev.target.value === 'unmarked' ? null : (ev.target.value as LocalPaperEntry['decision']))
          }
        >
          {decisions.map((k) => (
            <option key={k} value={k}>
              {t(`library.${k}`)}
            </option>
          ))}
        </select>
        {note !== e.comment && <button onClick={() => save(e.decision)}>{t('download.save')}</button>}
        <button className="end primary" onClick={() => openPdf(e.filePath)}>
          <BookOpen />
          {t('library.continue')}
        </button>
        <button onClick={() => send({ type: 'home-reveal-file', filePath: e.filePath })}>
          <FolderOpen />
          {t('library.reveal')}
        </button>
      </footer>
    </article>
  );
}
export function LocalLibraryTab() {
  const { library, t, scanning } = useHome();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('recent');
  const [folder, setFolder] = useState('');
  const [filter, setFilter] = useState('all');
  const entries = library?.entries ?? [];
  const counts = library?.folderCounts ?? {};
  const papers = entries.filter(
    (e) =>
      (!folder || e.folderTag === folder) &&
      (filter === 'all' || (e.decision ?? 'unmarked') === filter) &&
      [e.title, e.fileName, e.authors?.join(' '), e.comment]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase())
  );
  if (sort === 'title') papers.sort((a, b) => a.title.localeCompare(b.title));
  else if (sort === 'modified') papers.sort((a, b) => b.mtimeMs - a.mtimeMs);
  else {
    const ranks = new Map(library?.recent.map((file, index) => [file, index]));
    papers.sort((a, b) => (ranks.get(a.filePath) ?? ranks.size) - (ranks.get(b.filePath) ?? ranks.size));
  }
  return (
    <div className="layout">
      <main>
        <h1>
          {t('home.library')} <small>{papers.length}</small>
        </h1>
        <div className="row wrap">
          <input
            className="grow"
            type="search"
            placeholder={t('library.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select aria-label={t('home.sort')} value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="recent">{t('home.recent')}</option>
            <option value="modified">{t('library.modified')}</option>
            <option value="title">{t('library.title')}</option>
          </select>
          <button
            disabled={scanning}
            onClick={() => {
              patch({ scanning: true });
              send({ type: 'home-library-scan' });
            }}
          >
            <RefreshCw />
            {t(scanning ? 'library.scanning' : 'library.scan')}
          </button>
        </div>
        <div className="filters row wrap">
          {(['all', ...decisions] as const).map((k) => (
            <button aria-pressed={filter === k} key={k} onClick={() => setFilter(k)}>
              {t(`library.${k}`)}
            </button>
          ))}
        </div>
        {library?.errorMessage ? (
          <div className="notice">{t('library.scanFailed')}</div>
        ) : (
          !papers.length && !scanning && <div className="empty">{t('library.empty')}</div>
        )}
        {papers.map((e) => (
          <ShelfCard key={e.id + e.comment} entry={e} />
        ))}
      </main>
      <aside>
        <section>
          <h2>{t('library.folders')}</h2>
          {['', ...Object.keys(counts)].map((k) => (
            <div key={k} className="row">
              <button className="name" aria-pressed={folder === k} onClick={() => setFolder(k)}>
                {k || t('library.all')} · {k ? counts[k] : entries.length}
              </button>
              {k && (
                <button
                  title={t('library.reveal')}
                  onClick={() => send({ type: 'home-open-folder', folderTag: k })}
                >
                  <FolderOpen />
                </button>
              )}
            </div>
          ))}
        </section>
        <section>
          <h2>{t('library.stats')}</h2>
          {decisions.map((k) => (
            <p key={k} className="row spread">
              {t(`library.${k}`)}
              <strong>{entries.filter((e) => (e.decision ?? 'unmarked') === k).length}</strong>
            </p>
          ))}
        </section>
        <Directory />
      </aside>
    </div>
  );
}
