// Pure module: TTL-based journal metadata cache helpers (no vscode dependency)

import type { JournalInfo } from '../types/models';
import type { JournalSourceType } from '../types/config';

export const JOURNAL_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const JOURNAL_CACHE_DEFAULT_LIMIT = 500;
export const JOURNAL_CACHE_VERSION = 1;

export interface JournalCacheEntry {
  info: JournalInfo;
  savedAt: number;
}

export type JournalCacheMap = ReadonlyMap<string, JournalCacheEntry>;

export interface SerializedJournalCache {
  version: 1;
  entries: Array<[string, JournalCacheEntry]>;
}

function cloneJournalInfo(info: JournalInfo): JournalInfo {
  return { ...info };
}

function isValidJournalInfo(info: unknown): info is JournalInfo {
  if (!info || typeof info !== 'object') return false;
  const name = (info as Record<string, unknown>).name;
  return typeof name === 'string' && name.trim().length > 0;
}

function isValidEntry(entry: unknown, now: number, ttlMs: number): entry is JournalCacheEntry {
  if (!entry || typeof entry !== 'object') return false;
  const raw = entry as Record<string, unknown>;
  if (typeof raw.savedAt !== 'number' || !Number.isFinite(raw.savedAt)) return false;
  const age = now - raw.savedAt;
  if (age < 0 || age >= ttlMs) return false;
  return isValidJournalInfo(raw.info);
}

export function makeKey(source: JournalSourceType, query: string): string {
  return `${source}:${query.trim().toLowerCase()}`;
}

export function readCache(
  cache: JournalCacheMap,
  key: string,
  now: number,
  ttlMs: number = JOURNAL_CACHE_TTL_MS
): JournalInfo | undefined {
  const entry = cache.get(key);
  if (!entry || !isValidEntry(entry, now, ttlMs)) return undefined;
  return cloneJournalInfo(entry.info);
}

export function pruneCache(
  cache: JournalCacheMap,
  now: number,
  limit: number = JOURNAL_CACHE_DEFAULT_LIMIT,
  ttlMs: number = JOURNAL_CACHE_TTL_MS
): JournalCacheMap {
  const maxEntries = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : JOURNAL_CACHE_DEFAULT_LIMIT;
  const valid: Array<[string, JournalCacheEntry]> = [];
  for (const [key, entry] of cache.entries()) {
    if (typeof key !== 'string' || key.trim().length === 0) continue;
    if (!isValidEntry(entry, now, ttlMs)) continue;
    valid.push([key, { info: cloneJournalInfo(entry.info), savedAt: entry.savedAt }]);
  }

  if (valid.length > maxEntries) {
    // Oldest first; tie-break deterministically by key
    valid.sort((a, b) => {
      if (a[1].savedAt !== b[1].savedAt) {
        return a[1].savedAt - b[1].savedAt;
      }
      return a[0].localeCompare(b[0]);
    });
    valid.splice(0, valid.length - maxEntries);
  }

  return new Map(valid);
}

export function putCache(
  cache: JournalCacheMap,
  key: string,
  info: JournalInfo,
  now: number,
  limit: number = JOURNAL_CACHE_DEFAULT_LIMIT,
  ttlMs: number = JOURNAL_CACHE_TTL_MS
): JournalCacheMap {
  if (!key.trim() || !isValidJournalInfo(info)) {
    return pruneCache(cache, now, limit, ttlMs);
  }
  const next = new Map<string, JournalCacheEntry>();
  for (const [existingKey, existingEntry] of cache.entries()) {
    next.set(existingKey, existingEntry);
  }
  next.set(key, { info: cloneJournalInfo(info), savedAt: now });
  return pruneCache(next, now, limit, ttlMs);
}

export function decodeCache(
  raw: unknown,
  now: number,
  limit: number = JOURNAL_CACHE_DEFAULT_LIMIT,
  ttlMs: number = JOURNAL_CACHE_TTL_MS
): JournalCacheMap {
  if (!raw || typeof raw !== 'object') return new Map();
  const obj = raw as Record<string, unknown>;
  if (obj.version !== JOURNAL_CACHE_VERSION || !Array.isArray(obj.entries)) {
    return new Map();
  }

  const loaded = new Map<string, JournalCacheEntry>();
  for (const item of obj.entries) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [key, entry] = item;
    if (typeof key !== 'string' || key.trim().length === 0) continue;
    if (!isValidEntry(entry, now, ttlMs)) continue;
    loaded.set(key, { info: cloneJournalInfo(entry.info), savedAt: entry.savedAt });
  }

  return pruneCache(loaded, now, limit, ttlMs);
}

export function encodeCache(cache: JournalCacheMap): SerializedJournalCache {
  const entries: Array<[string, JournalCacheEntry]> = [];
  for (const [key, entry] of cache.entries()) {
    entries.push([key, { info: cloneJournalInfo(entry.info), savedAt: entry.savedAt }]);
  }
  return {
    version: JOURNAL_CACHE_VERSION,
    entries,
  };
}
