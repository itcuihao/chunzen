import { randomUUID } from 'node:crypto';
import type { TopicAutoCheckInterval, TopicSearchSort, TopicWatchQuery } from '../types/models';

export const TOPIC_WATCH_STORAGE_KEY = 'chunzen.topicWatchQueries.v1';
const MAX_WATCH_TOPICS = 30;
const MAX_KNOWN_IDS = 100;
const DAY_MS = 86_400_000;

interface WatchStorage {
  get(key: string): unknown;
  update(key: string, value: TopicWatchQuery[]): PromiseLike<void>;
}

type WatchPatch = Partial<Omit<TopicWatchQuery, 'id' | 'createdAt'>>;

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0))];
}

function normalize(watch: TopicWatchQuery): TopicWatchQuery {
  return {
    ...watch,
    query: watch.query.trim(),
    sort: watch.sort === 'cited' || watch.sort === 'relevance' ? watch.sort : 'newest',
    pinned: watch.pinned === true,
    unreadCount: Math.max(0, Math.floor(watch.unreadCount || 0)),
    autoCheck: watch.autoCheck === 'daily' || watch.autoCheck === 'weekly' ? watch.autoCheck : 'manual',
    // An empty successful search is distinct from a watch without a baseline.
    knownPaperIds: Array.isArray(watch.knownPaperIds) ? uniqueIds(watch.knownPaperIds).slice(0, MAX_KNOWN_IDS) : undefined
  };
}

export function sortWatchQueries(queries: TopicWatchQuery[]): TopicWatchQuery[] {
  return [...queries].sort((a, b) =>
    Number(!!b.pinned) - Number(!!a.pinned)
    || (b.lastCheckedAt ?? b.createdAt) - (a.lastCheckedAt ?? a.createdAt));
}

export class TopicWatchService {
  onDidChange?: () => void;
  private queue = Promise.resolve();
  private readonly storage: WatchStorage;
  private readonly defaultInterval: TopicAutoCheckInterval;

  constructor(storage: WatchStorage, defaultInterval: TopicAutoCheckInterval = 'manual') {
    this.storage = storage;
    this.defaultInterval = defaultInterval;
  }

  list(): TopicWatchQuery[] {
    const raw = this.storage.get(TOPIC_WATCH_STORAGE_KEY);
    if (!Array.isArray(raw)) return [];
    return sortWatchQueries(raw.filter(w => typeof w?.id === 'string' && typeof w.query === 'string'
      && w.query.trim() && Number.isFinite(w.createdAt)).map(normalize)).slice(0, MAX_WATCH_TOPICS);
  }

  private save(mutate: (items: TopicWatchQuery[]) => void | false): Promise<void> {
    const task = this.queue.then(async () => {
      const items = this.list();
      if (mutate(items) === false) return;
      await this.storage.update(TOPIC_WATCH_STORAGE_KEY, sortWatchQueries(items.map(normalize)));
      this.onDidChange?.();
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  addOrUpdate(query: string, sort: TopicSearchSort = 'newest', options: Omit<WatchPatch, 'query' | 'sort'> = {}, addOnly = false) {
    const trimmed = query.trim();
    if (!trimmed) return Promise.resolve();
    return this.save(items => {
      const existing = items.find(w => w.query.toLowerCase() === trimmed.toLowerCase());
      if (existing && addOnly) return false;
      if (!existing && items.length >= MAX_WATCH_TOPICS) return false;
      if (existing) Object.assign(existing, options, { sort });
      else items.unshift({
        id: 'tw_' + randomUUID(), createdAt: Date.now(), query: trimmed, sort,
        autoCheck: this.defaultInterval, ...options
      });
    });
  }

  update(id: string, patch: WatchPatch) {
    return this.save(items => {
      const watch = items.find(w => w.id === id);
      if (!watch) return;
      const query = (patch.query ?? watch.query).trim();
      if (!query || items.some(w => w !== watch && w.query.toLowerCase() === query.toLowerCase())) return;
      if (query.toLowerCase() !== watch.query.toLowerCase()) {
        delete watch.lastCheckedAt;
        delete watch.resultCount;
        delete watch.knownPaperIds;
        watch.unreadCount = 0;
      }
      Object.assign(watch, patch, { query });
    });
  }

  remove(id: string) {
    return this.save(items => {
      const index = items.findIndex(w => w.id === id);
      if (index >= 0) items.splice(index, 1);
    });
  }

  togglePin(id: string) {
    return this.save(items => {
      const watch = items.find(w => w.id === id);
      if (watch) watch.pinned = !watch.pinned;
    });
  }

  markRead(id: string) {
    return this.update(id, { unreadCount: 0 });
  }

  recordSearchResults(query: string, sort: TopicSearchSort, paperIds: string[], markRead = false) {
    return this.save(items => {
      const watch = items.find(w => w.query.toLowerCase() === query.trim().toLowerCase());
      if (!watch) return;
      const ids = uniqueIds(paperIds);
      // Only compare the window we can retain, or a repeated large result looks new.
      const windowIds = ids.slice(0, MAX_KNOWN_IDS);
      const known = new Set(watch.knownPaperIds);
      if (markRead) watch.unreadCount = 0;
      else if (watch.knownPaperIds) {
        watch.unreadCount = (watch.unreadCount ?? 0) + windowIds.filter(id => !known.has(id)).length;
      }
      watch.knownPaperIds = [...windowIds, ...known];
      watch.lastCheckedAt = Date.now();
      watch.resultCount = ids.length;
      watch.sort = sort;
    });
  }

  getTotalUnreadCount(): number {
    return this.list().reduce((sum, w) => sum + (w.unreadCount ?? 0), 0);
  }

  getDueForAutoCheck(now = Date.now()): TopicWatchQuery[] {
    return this.list().filter(w => w.autoCheck !== 'manual' &&
      (w.lastCheckedAt === undefined || now - w.lastCheckedAt >= DAY_MS * (w.autoCheck === 'weekly' ? 7 : 1)));
  }
}
