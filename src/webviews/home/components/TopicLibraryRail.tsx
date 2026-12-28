import { useState } from 'react';
import { ArrowRight, Check, Clock3, FolderOpen, Inbox, Pencil, Plus, RefreshCw, Settings2, Star, Trash2, X } from 'lucide-react';
import type { TopicAutoCheckInterval, TopicWatchQuery } from '../../../types/models';
import { formatWatchDisplay } from '../topicFormat';
import { clearSearch, patch, selectTopic, useHome } from '../store';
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

function useTotalUnread() {
  return useHome(s =>
    s.feedEntries.length > 0
      ? s.totalUnreadCount
      : s.config?.queries.reduce((sum, w) => sum + (w.unreadCount ?? 0), 0) ?? 0
  );
}

function TopicPreview({ watch }: { watch: TopicWatchQuery }) {
  const t = useHome(s => s.t);
  const { shortTitle, chips, overflow } = formatWatchDisplay(watch);
  const ruleTags = [
    watch.excludeTerms?.length ? t('home.ruleExcludeCount', { n: watch.excludeTerms.length }) : '',
    watch.issns?.length ? t('home.ruleIssnCount', { n: watch.issns.length }) : '',
    watch.authors?.length ? t('home.ruleAuthorCount', { n: watch.authors.length }) : '',
  ].filter(Boolean);
  return (
    <span className="topic-preview">
      <strong>{shortTitle}</strong>
      {(chips.length > 0 || ruleTags.length > 0) && (
        <span className="topic-chips">
          {chips.map((chip, index) => <span key={index}>{chip}</span>)}
          {overflow > 0 && <b>+{overflow}</b>}
          {ruleTags.map((tag) => <span key={tag} className="rule-tag">{tag}</span>)}
        </span>
      )}
    </span>
  );
}

function Unread({ count = 0 }: { count?: number }) {
  const t = useHome(s => s.t);
  return count > 0 ? <span className="unread" title={t('home.unreadTotal', { n: count })}>+{count}</span> : null;
}

function CheckedDate({ at }: { at?: number }) {
  const language = useHome(s => s.config!.language);
  const t = useHome(s => s.t);
  return (
    <span className="checked-date">
      {at === undefined ? t('home.neverChecked') : new Date(at).toLocaleDateString(language)}
    </span>
  );
}

function RefreshAll({ className }: { className?: string }) {
  const { refreshing, t } = useHome();
  return (
    <button className={className} disabled={refreshing} onClick={() => send({ type: 'home-watch-refresh-all' })}>
      <RefreshCw />
      {t(refreshing ? 'home.refreshing' : 'home.refresh')}
    </button>
  );
}

export function TopicOverview() {
  const { config, t, failed } = useHome();
  const watches = config!.queries;
  const unread = useTotalUnread();
  return (
    <section className="overview">
      <div className="row wrap overview-heading">
        <h2>{t('home.overviewTitle')}</h2>
        <span>{t('home.unreadTotal', { n: unread })}</span>
        <RefreshAll />
      </div>
      {failed > 0 && <div className="notice" role="status">{t('home.refreshError', { n: failed })}</div>}
      <div className="topic-grid">
        {watches.map(w => (
          <button key={w.id} className="topic-card" title={w.query} onClick={() => selectTopic(w.id)}>
            <span className="row">
              {w.pinned && <Star fill="currentColor" />}
              <small>{t(`home.${w.autoCheck ?? 'manual'}`)}</small>
              <Unread count={w.unreadCount} />
            </span>
            <TopicPreview watch={w} />
            <span className="row topic-footer">
              <Clock3 />
              <CheckedDate at={w.lastCheckedAt} />
              <span className="row end">{t('home.viewUpdates')} <ArrowRight /></span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function TopicLibraryRail() {
  const { t, config, rail, library, result, loading, input, failed, activeWatchId } = useHome();
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<{ id: string; label: string }>();
  const saveLabel = () => {
    if (!editing) return;
    send({ type: 'home-watch-update', id: editing.id, patch: { label: editing.label } });
    setEditing(undefined);
  };
  const watches = config!.queries;
  const overview = !result && !loading;
  const activeQuery = (result?.query ?? input).trim().toLowerCase();
  const unread = useTotalUnread();
  const term = filter.trim().toLowerCase();
  const filtered = watches.filter(w =>
    [
      w.query,
      w.label,
      ...(w.keywords ?? []),
      ...(w.issns ?? []),
      ...(w.authors?.map(a => a.name) ?? []),
      ...(w.excludeTerms ?? []),
    ].some(value => value?.toLowerCase().includes(term))
  );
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
          <button
            className="all-updates"
            aria-current={overview ? 'true' : undefined}
            onClick={() => {
              clearSearch();
              document.querySelector('main')?.scrollTo(0, 0);
            }}
          >
            <Inbox />
            {t('home.allUpdates')}
            <Unread count={unread} />
          </button>
          <div className="row topic-filter">
            <input
              id="topics"
              type="search"
              aria-label={t('home.filter')}
              placeholder={t('home.filter')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button
              onClick={() => {
                clearSearch();
                document.getElementById('query')?.focus();
              }}
            >
              <Plus />
              {t('home.new')}
            </button>
          </div>
          {!overview && failed > 0 && <div className="notice">{t('home.refreshError', { n: failed })}</div>}
          <div className="list">
            {!filtered.length && <p>{t('home.none')}</p>}
            {filtered.map((w) => (
              <div
                key={w.id}
                className={editing?.id === w.id ? 'watch is-editing' : 'watch'}
                aria-current={(activeWatchId ? activeWatchId === w.id : activeQuery === w.query.toLowerCase()) || undefined}
              >
                {editing?.id === w.id ? (
                  <div className="row rename-watch">
                    <input
                      autoFocus
                      aria-label={t('home.rename')}
                      placeholder={t('home.labelPlaceholder')}
                      value={editing.label}
                      onChange={e => setEditing({ id: w.id, label: e.target.value })}
                      onKeyDown={e => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter') saveLabel();
                        if (e.key === 'Escape') setEditing(undefined);
                      }}
                    />
                    <button title={t('home.save')} aria-label={t('home.save')} onClick={saveLabel}>
                      <Check />
                    </button>
                    <button title={t('common.cancel')} aria-label={t('common.cancel')} onClick={() => setEditing(undefined)}>
                      <X />
                    </button>
                  </div>
                ) : (
                  <div className="row">
                    <button
                      aria-pressed={!!w.pinned}
                      title={t(w.pinned ? 'home.unpin' : 'home.pin')}
                      onClick={() => send({ type: 'home-watch-toggle-pin', id: w.id })}
                    >
                      <Star fill={w.pinned ? 'currentColor' : 'none'} />
                    </button>
                    <button className="name" title={w.query} onClick={() => selectTopic(w.id)}>
                      <TopicPreview watch={w} />
                    </button>
                    <Unread count={w.unreadCount} />
                    <button
                      title={t('home.rename')}
                      aria-label={t('home.rename')}
                      onClick={() => setEditing({ id: w.id, label: w.label ?? '' })}
                    >
                      <Pencil />
                    </button>
                  </div>
                )}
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
                  <CheckedDate at={w.lastCheckedAt} />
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
          {!overview && watches.length > 0 && <RefreshAll className="rail-refresh" />}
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
