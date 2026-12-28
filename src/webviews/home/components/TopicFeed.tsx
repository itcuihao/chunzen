import { Check, CheckCheck, Inbox, RefreshCw } from 'lucide-react';
import { isSameLocalDay } from '../../../services/topicPaperIdentity';
import { formatWatchDisplay } from '../topicFormat';
import { selectTopic, useHome } from '../store';
import { send } from '../vscode';
import { PaperResultCard } from './PaperResultCard';

export function TopicFeed() {
  const { t, config, feedView, feedEntries, totalUnreadCount, trackingRevision, refreshing } = useHome();
  const watches = config!.queries;
  const watchMap = new Map(watches.map((w) => [w.id, w]));
  const now = Date.now();

  const filtered = feedEntries.filter((entry) => {
    if (feedView === 'today') return isSameLocalDay(entry.firstDiscoveredAt, now);
    if (feedView === 'unread') return entry.hits.some((h) => h.readAt === undefined);
    return true;
  });

  return (
    <section className="topic-feed" aria-live="polite">
      <div className="row wrap overview-heading">
        <h2>
          {feedView === 'today' ? t('home.feedToday') : t('home.feedUnread')} · {filtered.length}
        </h2>
        <div className="row wrap end">
          <button
            type="button"
            disabled={totalUnreadCount === 0}
            onClick={() => send({ type: 'home-feed-mark-all-read', throughRevision: trackingRevision })}
          >
            <CheckCheck />
            {t('home.markAllRead')}
          </button>
          <button
            type="button"
            disabled={refreshing || watches.length === 0}
            onClick={() => send({ type: 'home-watch-refresh-all' })}
          >
            <RefreshCw />
            {t(refreshing ? 'home.refreshing' : 'home.refresh')}
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="empty">
          <Inbox />
          <p>{feedView === 'today' ? t('home.feedEmptyToday') : t('home.feedEmptyUnread')}</p>
        </div>
      ) : (
        <div className="feed-list">
          {filtered.map((entry) => {
            const isUnread = entry.hits.some((h) => h.readAt === undefined);
            return (
              <div key={entry.id} className={`feed-item${isUnread ? ' unread-item' : ''}`}>
                <div className="row wrap feed-item-meta">
                  <span className="feed-time">
                    {new Date(entry.firstDiscoveredAt).toLocaleString(config!.language, {
                      month: 'numeric',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                  <span className="row wrap feed-hits">
                    {entry.hits.map((hit) => {
                      const watch = watchMap.get(hit.watchId);
                      if (!watch) return null;
                      const display = formatWatchDisplay(watch);
                      return (
                        <button
                          key={hit.watchId}
                          type="button"
                          className="feed-hit-tag"
                          title={watch.query}
                          onClick={() => selectTopic(watch.id)}
                        >
                          {display.shortTitle}
                        </button>
                      );
                    })}
                  </span>
                  {isUnread && (
                    <button
                      type="button"
                      className="end mark-read-btn"
                      onClick={() => send({ type: 'home-feed-mark-paper-read', entryId: entry.id })}
                    >
                      <Check />
                      {t('home.markRead')}
                    </button>
                  )}
                </div>
                <PaperResultCard paper={entry.paper} />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
