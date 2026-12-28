import { randomUUID } from 'node:crypto';
import type {
  TopicAutoCheckInterval,
  TopicFeedEntry,
  TopicPaper,
  TopicSearchSort,
  TopicTrackingStateV2,
  TopicWatchQuery
} from '../types/models';
import {
  getPaperIdentityKeys,
  getPaperTitleYearKey,
  hasConflictingStrongIdentifiers,
  isSameLocalDay,
  mergePaperSnapshots,
  toTopicPaperSnapshot
} from './topicPaperIdentity';
import {
  getTopicRuleKey,
  hasPositiveCondition,
  normalizeTopicRules
} from './topicWatchRules';

export const TOPIC_WATCH_STORAGE_KEY = 'chunzen.topicWatchQueries.v1';
export const TOPIC_TRACKING_STORAGE_KEY_V2 = 'chunzen.topicTracking.v2';

const MAX_WATCH_TOPICS = 30;
const MAX_LABEL_CHARS = 40;
const MAX_KNOWN_IDS = 100;
const FEED_SOFT_LIMIT = 300;
const FEED_HARD_LIMIT = 500;
const READ_FEED_TTL_MS = 30 * 86_400_000;
const DAY_MS = 86_400_000;

interface WatchStorage {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

type WatchPatch = Partial<Omit<TopicWatchQuery, 'id' | 'createdAt'>>;

export interface CheckResultInput {
  watchId: string;
  ruleRevision?: number;
  papers: TopicPaper[];
  checkedAt?: number;
  markRead?: boolean;
}

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0))];
}

function normalizeLabel(label?: string): string | undefined {
  if (typeof label !== 'string') return undefined;
  const text = label.trim().replace(/\s+/g, ' ');
  return Array.from(text).slice(0, MAX_LABEL_CHARS).join('').trimEnd() || undefined;
}

function normalizeWatch(watch: TopicWatchQuery): TopicWatchQuery {
  const rules = normalizeTopicRules(watch);
  return {
    ...watch,
    query: rules.query,
    label: normalizeLabel(watch.label),
    kind: rules.kind,
    keywords: rules.keywords,
    excludeTerms: rules.excludeTerms,
    issns: rules.issns,
    authors: rules.authors,
    ruleRevision: Number.isInteger(watch.ruleRevision) && (watch.ruleRevision ?? 0) >= 0 ? watch.ruleRevision : 0,
    sort: watch.sort === 'cited' || watch.sort === 'newest' ? watch.sort : 'relevance',
    pinned: watch.pinned === true,
    unreadCount: Math.max(0, Math.floor(watch.unreadCount || 0)),
    autoCheck: watch.autoCheck === 'daily' || watch.autoCheck === 'weekly' ? watch.autoCheck : 'manual',
    // An empty successful search is distinct from a watch without a baseline.
    knownPaperIds: Array.isArray(watch.knownPaperIds) ? uniqueIds(watch.knownPaperIds).slice(0, MAX_KNOWN_IDS) : undefined
  };
}

function isValidWatch(raw: any): raw is TopicWatchQuery {
  return Boolean(
    raw &&
    typeof raw.id === 'string' &&
    typeof raw.query === 'string' &&
    hasPositiveCondition(raw) &&
    Number.isFinite(raw.createdAt)
  );
}

function isEntryUnread(entry: TopicFeedEntry): boolean {
  return entry.hits.some(hit => hit.readAt === undefined);
}

function normalizeFeedEntry(raw: any): TopicFeedEntry | undefined {
  if (!raw || typeof raw.id !== 'string' || !raw.paper || typeof raw.paper.title !== 'string') return undefined;
  const hits = Array.isArray(raw.hits)
    ? raw.hits.filter((h: any) => h && typeof h.watchId === 'string' && Number.isFinite(h.discoveredAt))
        .map((h: any) => ({
          watchId: h.watchId,
          discoveredAt: h.discoveredAt,
          ...(Number.isFinite(h.readAt) ? { readAt: h.readAt } : {}),
          createdRevision: Number.isInteger(h.createdRevision) ? h.createdRevision : 0
        }))
    : [];
  if (!hits.length) return undefined;
  const paper = toTopicPaperSnapshot(raw.paper);
  const identityKeys = Array.isArray(raw.identityKeys) && raw.identityKeys.length
    ? uniqueIds([...raw.identityKeys, ...getPaperIdentityKeys(paper)])
    : getPaperIdentityKeys(paper);
  return {
    id: raw.id,
    identityKeys,
    paper,
    firstDiscoveredAt: Number.isFinite(raw.firstDiscoveredAt) ? raw.firstDiscoveredAt : hits[0].discoveredAt,
    ...(Number.isFinite(raw.paperReadAt) ? { paperReadAt: raw.paperReadAt } : {}),
    hits
  };
}

function syncDerivedUnreadCounts(watches: TopicWatchQuery[], feed: TopicFeedEntry[]): void {
  const hasFeed = feed.length > 0;
  const countByWatch = new Map<string, number>();
  for (const entry of feed) {
    for (const hit of entry.hits) {
      if (hit.readAt === undefined) {
        countByWatch.set(hit.watchId, (countByWatch.get(hit.watchId) ?? 0) + 1);
      }
    }
  }
  for (const watch of watches) {
    if (countByWatch.has(watch.id)) {
      watch.unreadCount = countByWatch.get(watch.id)!;
    } else if (hasFeed || watch.unreadCount === undefined) {
      watch.unreadCount = 0;
    }
  }
}

function pruneFeed(feed: TopicFeedEntry[], now: number): TopicFeedEntry[] {
  // 1. Remove entries with no hits and expired read entries
  let kept = feed.filter(entry => {
    if (!entry.hits.length) return false;
    if (!isEntryUnread(entry) && now - entry.firstDiscoveredAt > READ_FEED_TTL_MS) return false;
    return true;
  });

  // Sort newest discovered first
  kept.sort((a, b) => b.firstDiscoveredAt - a.firstDiscoveredAt);

  // 2. If above soft limit, trim oldest read entries first
  if (kept.length > FEED_SOFT_LIMIT) {
    const unread = kept.filter(isEntryUnread);
    const read = kept.filter(e => !isEntryUnread(e));
    const allowedRead = Math.max(0, FEED_SOFT_LIMIT - unread.length);
    kept = [...unread, ...read.slice(0, allowedRead)];
    kept.sort((a, b) => b.firstDiscoveredAt - a.firstDiscoveredAt);
  }

  // 3. Hard cap guard (preserve newest unread over oldest if needed)
  if (kept.length > FEED_HARD_LIMIT) {
    kept = kept.slice(0, FEED_HARD_LIMIT);
  }

  return kept;
}

function findMatchingFeedEntry(feed: TopicFeedEntry[], paper: TopicPaper): TopicFeedEntry | undefined {
  const keys = getPaperIdentityKeys(paper);
  const keySet = new Set(keys);
  if (keySet.size > 0) {
    const byKey = feed.find(entry =>
      entry.identityKeys.some(k => keySet.has(k)) && !hasConflictingStrongIdentifiers(entry.paper, paper)
    );
    if (byKey) return byKey;
  }
  const tyKey = getPaperTitleYearKey(paper);
  if (tyKey) {
    return feed.find(entry =>
      getPaperTitleYearKey(entry.paper) === tyKey && !hasConflictingStrongIdentifiers(entry.paper, paper)
    );
  }
  return undefined;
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

  private readState(): { state: TopicTrackingStateV2; fromV2: boolean } {
    const rawV2 = this.storage.get(TOPIC_TRACKING_STORAGE_KEY_V2) as Partial<TopicTrackingStateV2> | undefined;
    if (rawV2 && rawV2.version === 2 && Array.isArray(rawV2.watches)) {
      const watches = sortWatchQueries(rawV2.watches.filter(isValidWatch).map(normalizeWatch)).slice(0, MAX_WATCH_TOPICS);
      const validWatchIds = new Set(watches.map(w => w.id));
      const feed = (Array.isArray(rawV2.feed) ? rawV2.feed : [])
        .map(normalizeFeedEntry)
        .filter((e): e is TopicFeedEntry => Boolean(e))
        .map(e => ({ ...e, hits: e.hits.filter(h => validWatchIds.has(h.watchId)) }))
        .filter(e => e.hits.length > 0);
      syncDerivedUnreadCounts(watches, feed);
      return {
        state: {
          version: 2,
          revision: Number.isInteger(rawV2.revision) && (rawV2.revision ?? 0) >= 0 ? rawV2.revision! : 0,
          watches,
          feed
        },
        fromV2: true
      };
    }

    // Legacy v1 fallback: read in memory without forcing migration until the first write.
    const rawV1 = this.storage.get(TOPIC_WATCH_STORAGE_KEY);
    const watches = Array.isArray(rawV1)
      ? sortWatchQueries(rawV1.filter(isValidWatch).map(normalizeWatch)).slice(0, MAX_WATCH_TOPICS)
      : [];
    return {
      state: { version: 2, revision: 0, watches, feed: [] },
      fromV2: false
    };
  }

  list(): TopicWatchQuery[] {
    return this.readState().state.watches;
  }

  getFeedState(now = Date.now()): {
    revision: number;
    entries: TopicFeedEntry[];
    totalUnreadCount: number;
    todayCount: number;
  } {
    const { state } = this.readState();
    const entries = [...state.feed].sort((a, b) => b.firstDiscoveredAt - a.firstDiscoveredAt);
    const totalUnreadCount = this.computeTotalUnread(state);
    const todayCount = entries.filter(e => isSameLocalDay(e.firstDiscoveredAt, now)).length;
    return { revision: state.revision, entries, totalUnreadCount, todayCount };
  }

  getTodayCount(now = Date.now()): number {
    return this.readState().state.feed.filter(e => isSameLocalDay(e.firstDiscoveredAt, now)).length;
  }

  getRevision(): number {
    return this.readState().state.revision;
  }

  private computeTotalUnread(state: TopicTrackingStateV2): number {
    if (state.feed.length > 0) {
      return state.feed.filter(isEntryUnread).length;
    }
    return state.watches.reduce((sum, w) => sum + (w.unreadCount ?? 0), 0);
  }

  getTotalUnreadCount(): number {
    return this.computeTotalUnread(this.readState().state);
  }

  private mutateState(mutate: (state: TopicTrackingStateV2, nextRevision: number) => void | false): Promise<void> {
    const task = this.queue.then(async () => {
      const { state } = this.readState();
      const nextRevision = state.revision + 1;
      if (mutate(state, nextRevision) === false) return;
      state.revision = nextRevision;
      state.watches = sortWatchQueries(state.watches.map(normalizeWatch)).slice(0, MAX_WATCH_TOPICS);
      const validIds = new Set(state.watches.map(w => w.id));
      state.feed = pruneFeed(
        state.feed.map(e => ({ ...e, hits: e.hits.filter(h => validIds.has(h.watchId)) })),
        Date.now()
      );
      syncDerivedUnreadCounts(state.watches, state.feed);
      await this.storage.update(TOPIC_TRACKING_STORAGE_KEY_V2, state);
      this.onDidChange?.();
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  addOrUpdate(query: string, sort: TopicSearchSort = 'relevance', options: Omit<WatchPatch, 'query' | 'sort'> = {}, addOnly = false) {
    const candidateRules = normalizeTopicRules({ ...options, query });
    if (!hasPositiveCondition(candidateRules)) return Promise.resolve();
    const targetKey = getTopicRuleKey(candidateRules);
    return this.mutateState(state => {
      const existing = state.watches.find(w => getTopicRuleKey(w) === targetKey);
      if (existing && addOnly) return false;
      if (!existing && state.watches.length >= MAX_WATCH_TOPICS) return false;
      if (existing) Object.assign(existing, options, candidateRules, { sort });
      else state.watches.unshift({
        id: 'tw_' + randomUUID(), createdAt: Date.now(), ruleRevision: 0, sort,
        autoCheck: this.defaultInterval, ...options, ...candidateRules
      });
    });
  }

  update(id: string, patch: WatchPatch) {
    return this.mutateState(state => {
      const watch = state.watches.find(w => w.id === id);
      if (!watch) return false;
      const mergedRules = normalizeTopicRules({
        query: patch.query ?? watch.query,
        kind: 'kind' in patch ? patch.kind : watch.kind,
        keywords: 'keywords' in patch ? patch.keywords : watch.keywords,
        excludeTerms: 'excludeTerms' in patch ? patch.excludeTerms : watch.excludeTerms,
        issns: 'issns' in patch ? patch.issns : watch.issns,
        authors: 'authors' in patch ? patch.authors : watch.authors
      });
      if (!hasPositiveCondition(mergedRules)) return false;
      const nextKey = getTopicRuleKey(mergedRules);
      const prevKey = getTopicRuleKey(watch);
      if (state.watches.some(w => w !== watch && getTopicRuleKey(w) === nextKey)) return false;
      const queryChanged = mergedRules.query.toLowerCase() !== watch.query.toLowerCase();
      if (nextKey !== prevKey) {
        if (queryChanged && !('keywords' in patch)) {
          delete watch.keywords;
        }
        watch.ruleRevision = (watch.ruleRevision ?? 0) + 1;
        delete watch.lastCheckedAt;
        delete watch.resultCount;
        delete watch.knownPaperIds;
        watch.unreadCount = 0;
        // Prune only this watch's old hits; keep papers that still belong to other watches.
        for (const entry of state.feed) {
          entry.hits = entry.hits.filter(h => h.watchId !== id);
        }
      }
      Object.assign(watch, patch, mergedRules);
      if (queryChanged && !('keywords' in patch)) {
        delete watch.keywords;
      }
    });
  }

  remove(id: string) {
    return this.mutateState(state => {
      const index = state.watches.findIndex(w => w.id === id);
      if (index < 0) return false;
      state.watches.splice(index, 1);
      for (const entry of state.feed) {
        entry.hits = entry.hits.filter(h => h.watchId !== id);
      }
    });
  }

  togglePin(id: string) {
    return this.mutateState(state => {
      const watch = state.watches.find(w => w.id === id);
      if (!watch) return false;
      watch.pinned = !watch.pinned;
    });
  }

  markRead(id: string) {
    return this.markWatchRead(id);
  }

  markWatchRead(watchId: string) {
    return this.mutateState(state => {
      const watch = state.watches.find(w => w.id === watchId);
      if (!watch) return false;
      const now = Date.now();
      let changed = (watch.unreadCount ?? 0) > 0;
      watch.unreadCount = 0;
      for (const entry of state.feed) {
        for (const hit of entry.hits) {
          if (hit.watchId === watchId && hit.readAt === undefined) {
            hit.readAt = now;
            changed = true;
          }
        }
      }
      if (!changed) return false;
    });
  }

  markPaperRead(entryId: string) {
    return this.mutateState(state => {
      const entry = state.feed.find(e => e.id === entryId);
      if (!entry) return false;
      const now = Date.now();
      let changed = entry.paperReadAt === undefined;
      entry.paperReadAt = entry.paperReadAt ?? now;
      for (const hit of entry.hits) {
        if (hit.readAt === undefined) {
          hit.readAt = now;
          changed = true;
        }
      }
      if (!changed) return false;
    });
  }

  markAllRead(throughRevision?: number) {
    return this.mutateState(state => {
      const now = Date.now();
      let changed = false;
      const cutoff = throughRevision ?? state.revision;
      for (const entry of state.feed) {
        let entryTouched = false;
        for (const hit of entry.hits) {
          if (hit.readAt === undefined && hit.createdRevision <= cutoff) {
            hit.readAt = now;
            changed = true;
            entryTouched = true;
          }
        }
        if (entryTouched && !isEntryUnread(entry)) {
          entry.paperReadAt = entry.paperReadAt ?? now;
        }
      }
      if (state.feed.length === 0) {
        for (const w of state.watches) {
          if ((w.unreadCount ?? 0) > 0) {
            w.unreadCount = 0;
            changed = true;
          }
        }
      }
      if (!changed) return false;
    });
  }

  /**
   * Record a scheduled/manual watch check with full paper snapshots so the unified
   * deduplicated Feed can track newly discovered papers across all watches.
   */
  recordCheckResult(input: CheckResultInput) {
    return this.mutateState((state, nextRevision) => {
      const watch = state.watches.find(w => w.id === input.watchId);
      if (!watch) return false;
      if (input.ruleRevision !== undefined && (watch.ruleRevision ?? 0) !== input.ruleRevision) {
        return false;
      }

      const now = input.checkedAt ?? Date.now();
      const windowPapers = input.papers.slice(0, MAX_KNOWN_IDS);
      const known = new Set(watch.knownPaperIds);
      const hasBaseline = Array.isArray(watch.knownPaperIds);
      const windowIds: string[] = [];

      for (const paper of windowPapers) {
        const stableKeys = getPaperIdentityKeys(paper);
        const primaryKey = stableKeys[0] ?? paper.id;
        if (!primaryKey) continue;
        windowIds.push(paper.id);
        const isAlreadyKnown = known.has(paper.id) || stableKeys.some(k => known.has(k));
        if (!hasBaseline) {
          known.add(paper.id);
          for (const k of stableKeys) known.add(k);
          continue;
        }
        if (isAlreadyKnown) continue;

        known.add(paper.id);
        for (const k of stableKeys) known.add(k);

        const snapshot = toTopicPaperSnapshot(paper);
        const existingEntry = findMatchingFeedEntry(state.feed, paper);
        if (existingEntry) {
          existingEntry.paper = mergePaperSnapshots(existingEntry.paper, snapshot);
          existingEntry.identityKeys = uniqueIds([...existingEntry.identityKeys, ...stableKeys]);
          const hasHit = existingEntry.hits.some(h => h.watchId === watch.id);
          if (!hasHit) {
            const inheritRead = input.markRead || existingEntry.paperReadAt !== undefined;
            existingEntry.hits.push({
              watchId: watch.id,
              discoveredAt: now,
              ...(inheritRead ? { readAt: now } : {}),
              createdRevision: nextRevision
            });
          }
        } else {
          state.feed.unshift({
            id: 'fe_' + randomUUID(),
            identityKeys: stableKeys.length ? stableKeys : [paper.id],
            paper: snapshot,
            firstDiscoveredAt: now,
            ...(input.markRead ? { paperReadAt: now } : {}),
            hits: [
              {
                watchId: watch.id,
                discoveredAt: now,
                ...(input.markRead ? { readAt: now } : {}),
                createdRevision: nextRevision
              }
            ]
          });
        }
      }

      if (input.markRead) {
        for (const entry of state.feed) {
          for (const hit of entry.hits) {
            if (hit.watchId === watch.id && hit.readAt === undefined) hit.readAt = now;
          }
        }
        watch.unreadCount = 0;
      }
      watch.knownPaperIds = uniqueIds([...windowIds, ...known]).slice(0, MAX_KNOWN_IDS);
      watch.lastCheckedAt = now;
      watch.resultCount = input.papers.length;
    });
  }

  /** Backward-compatible ID-only recording method. */
  recordSearchResults(
    queryOrWatch: string | Pick<TopicWatchQuery, 'id' | 'query' | 'excludeTerms' | 'issns' | 'authors'>,
    sort: TopicSearchSort,
    paperIds: string[],
    markRead = false,
    expectedRuleRevision?: number
  ) {
    return this.mutateState(state => {
      const watch = typeof queryOrWatch === 'string'
        ? state.watches.find(w => w.query.toLowerCase() === queryOrWatch.trim().toLowerCase())
        : state.watches.find(w => w.id === queryOrWatch.id && getTopicRuleKey(w) === getTopicRuleKey(queryOrWatch));
      if (!watch) return false;
      if (expectedRuleRevision !== undefined && (watch.ruleRevision ?? 0) !== expectedRuleRevision) {
        return false;
      }
      const ids = uniqueIds(paperIds);
      const windowIds = ids.slice(0, MAX_KNOWN_IDS);
      const known = new Set(watch.knownPaperIds);
      if (markRead) {
        watch.unreadCount = 0;
        const now = Date.now();
        for (const entry of state.feed) {
          for (const hit of entry.hits) {
            if (hit.watchId === watch.id && hit.readAt === undefined) hit.readAt = now;
          }
        }
      } else if (watch.knownPaperIds) {
        watch.unreadCount = (watch.unreadCount ?? 0) + windowIds.filter(id => !known.has(id)).length;
      }
      watch.knownPaperIds = [...windowIds, ...known];
      watch.lastCheckedAt = Date.now();
      watch.resultCount = ids.length;
      watch.sort = sort;
    });
  }

  getDueForAutoCheck(now = Date.now()): TopicWatchQuery[] {
    return this.list().filter(w => w.autoCheck !== 'manual' &&
      (w.lastCheckedAt === undefined || now - w.lastCheckedAt >= DAY_MS * (w.autoCheck === 'weekly' ? 7 : 1)));
  }
}
