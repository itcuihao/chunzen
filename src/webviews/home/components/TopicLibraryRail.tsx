import { useState } from 'react';
import { FolderOpen, Plus, RefreshCw, Settings2, Star, Trash2 } from 'lucide-react';
import type { TopicAutoCheckInterval } from '../../../types/models';
import { patch, selectTopic, useHome } from '../store';
import { openPdf, send } from '../vscode';

export function Directory() {
  const { t, config } = useHome();
  return (
    <section className="directory">
      <h2>{t('download.active')}</h2>
      <button onClick={() => send({ type: 'home-open-folder' })}>
        <FolderOpen />
        {config!.settings.downloadDir}
      </button>
      <button onClick={() => patch({ modal: true })}>
        <Settings2 />
        {t('download.configure')}
      </button>
    </section>
  );
}
export function TopicLibraryRail() {
  const { t, config, rail, library, refreshing, failed } = useHome();
  const [filter, setFilter] = useState('');
  const watches = config!.queries;
  const filtered = watches.filter((w) => w.query.toLowerCase().includes(filter.trim().toLowerCase()));
  const recent = library?.recent ?? [];
  const title = (path: string) =>
    library?.entries.find((e) => e.filePath === path)?.title ?? path.split(/[/\\]/).pop();
  return (
    <aside>
      <nav>
        <button aria-pressed={rail === 'topics'} onClick={() => patch({ rail: 'topics' })}>
          {t('home.topics')} ({watches.length})
        </button>
        <button aria-pressed={rail === 'recent'} onClick={() => patch({ rail: 'recent' })}>
          {t('home.recent')}
        </button>
      </nav>
      {rail === 'topics' ? (
        <>
          <input
            id="topics"
            type="search"
            placeholder={t('home.filter')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="row spread">
            <button
              disabled={refreshing || !watches.length}
              onClick={() => send({ type: 'home-watch-refresh-all' })}
            >
              <RefreshCw />
              {t(refreshing ? 'home.refreshing' : 'home.refresh')}
            </button>
            <button
              onClick={() => {
                patch({ input: '' });
                document.getElementById('query')?.focus();
              }}
            >
              <Plus />
              {t('home.new')}
            </button>
          </div>
          {failed > 0 && <div className="notice">{t('home.refreshError', { n: failed })}</div>}
          <div className="list">
            {!filtered.length && <p>{t('home.none')}</p>}
            {filtered.map((w) => (
              <div key={w.id} className="watch">
                <div className="row">
                  <button
                    title={t(w.pinned ? 'home.unpin' : 'home.pin')}
                    onClick={() => send({ type: 'home-watch-toggle-pin', id: w.id })}
                  >
                    <Star fill={w.pinned ? 'currentColor' : 'none'} />
                  </button>
                  <button className="name" onClick={() => selectTopic(w.query)}>
                    {w.query}
                  </button>
                  {!!w.unreadCount && <small>+{w.unreadCount}</small>}
                </div>
                <div className="row">
                  <select
                    aria-label={w.query}
                    value={w.autoCheck ?? 'manual'}
                    onChange={(e) =>
                      send({
                        type: 'home-watch-update',
                        id: w.id,
                        patch: { autoCheck: e.target.value as TopicAutoCheckInterval },
                      })
                    }
                  >
                    {(['manual', 'daily', 'weekly'] as const).map((k) => (
                      <option key={k} value={k}>
                        {t(`home.${k}`)}
                      </option>
                    ))}
                  </select>
                  {w.lastCheckedAt && (
                    <small>{new Date(w.lastCheckedAt).toLocaleDateString(config!.language)}</small>
                  )}
                  <button
                    className="end"
                    title={t('common.delete')}
                    onClick={() => send({ type: 'home-watch-remove', id: w.id })}
                  >
                    <Trash2 />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <small>{t('home.allTopics', { n: watches.length })}</small>
        </>
      ) : (
        <div className="list">
          {recent.length ? (
            recent.map((path) => (
              <button className="name" key={path} title={path} onClick={() => openPdf(path)}>
                {title(path)}
              </button>
            ))
          ) : (
            <p>{t('home.noRecent')}</p>
          )}
        </div>
      )}
      {recent[0] && (
        <button className="resume" title={recent[0]} onClick={() => openPdf(recent[0])}>
          <strong>
            {t('home.last')} · {t('home.resume')}
          </strong>
          <span>{title(recent[0])}</span>
        </button>
      )}
      <button
        className="dir-hint"
        title={t('download.configure')}
        onClick={() => patch({ modal: true })}
      >
        <FolderOpen />
        <span>{config!.settings.downloadDir}</span>
      </button>
    </aside>
  );
}
