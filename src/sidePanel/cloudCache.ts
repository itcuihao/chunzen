import { createHash } from 'node:crypto';

/**
 * Local persistent LRU cache for ChunZen Cloud P0 results (figure analysis, paper QA, related papers).
 * Stored exclusively in VS Code globalState — never uploaded to the server.
 */
export interface CacheStorage {
  get<T>(key: string, defaultValue?: T): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void> | void;
}

const STORAGE_KEY = 'chunzen.cloud.insightsCache';
const MAX_ENTRIES = 100;

interface CacheMap {
  [key: string]: { value: unknown; at: number };
}

export function buildCloudCacheKey(
  paperKey: string,
  task: 'figure_analyze' | 'paper_qa' | 'related_recommend',
  lang: string,
  detail: string
): string {
  return createHash('sha256').update(JSON.stringify([paperKey, task, lang, detail])).digest('hex');
}

export class CloudInsightsCache {
  private readonly storage?: CacheStorage;
  private entries: CacheMap;

  constructor(storage?: CacheStorage) {
    this.storage = storage;
    const raw = storage?.get<CacheMap>(STORAGE_KEY);
    this.entries = raw && typeof raw === 'object' ? { ...raw } : {};
  }

  get<T>(key: string): T | undefined {
    const hit = this.entries[key];
    if (!hit) return undefined;
    hit.at = Date.now();
    return hit.value as T;
  }

  set<T>(key: string, value: T): void {
    this.entries[key] = { value, at: Date.now() };
    const keys = Object.keys(this.entries);
    if (keys.length > MAX_ENTRIES) {
      keys.sort((a, b) => (this.entries[a]?.at ?? 0) - (this.entries[b]?.at ?? 0));
      for (let i = 0; i < keys.length - MAX_ENTRIES; i++) {
        delete this.entries[keys[i]];
      }
    }
    try {
      const res = this.storage?.update(STORAGE_KEY, this.entries);
      if (res && typeof (res as Promise<void>).catch === 'function') {
        void (res as Promise<void>).catch(() => {});
      }
    } catch { /* Local cache write failure must never break the feature. */ }
  }
}
