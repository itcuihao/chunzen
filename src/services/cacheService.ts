import * as vscode from 'vscode';
import { CACHE_MAX_SIZE, clampNumber } from './settingsNormalize';
import {
  isTargetLanguage,
  normalizeTargetLanguage,
  type TargetLanguage
} from './engines/targetLanguages';

/**
 * LRU 缓存服务 — 内存 + 磁盘持久化
 *
 * 内存逻辑上分为两个命名空间：
 * - legacy[text]：历史缓存（仅 zh-CN 回退读取）
 * - translations[targetLanguage][text]：按目标语言隔离的新分区
 *
 * LRU 与 maxSize 是全局约束；持久化使用带版本对象，加载时兼容旧的数组格式。
 */

const LEGACY_PARTITION = '__legacy__';
const CACHE_VERSION = 2;

interface CacheEntry {
  partition: string;
  key: string;
  value: string;
  timestamp: number;
}

interface LoadedEntry {
  partition: string;
  key: string;
  value: string;
  timestamp: number;
}

export class CacheService {
  /** compositeKey(partition, key) -> entry，Map 的插入顺序即全局 LRU 顺序（最旧在前） */
  private entries: Map<string, CacheEntry> = new Map();
  private storageDir: vscode.Uri;
  private persistPath: vscode.Uri;
  /** 内存写入代次：异步磁盘加载完成时据此避免覆盖新写入 */
  private mutationVersion = 0;
  /** clear 代次：加载期间发生 clear 时丢弃整份磁盘快照 */
  private clearVersion = 0;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private loadPromise: Promise<void>;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(context: vscode.ExtensionContext) {
    this.storageDir = context.globalStorageUri;
    this.persistPath = vscode.Uri.joinPath(
      context.globalStorageUri,
      'translation-cache.json'
    );
    this.loadPromise = this.loadFromDisk();
  }

  get maxCacheSize(): number {
    return clampNumber(
      vscode.workspace.getConfiguration('chunzen').get<number>('cache.maxSize'),
      CACHE_MAX_SIZE
    );
  }

  /**
   * 读取缓存。zh-CN 先读自己的新分区，再回退历史 legacy 分区；
   * 其他语言只读自己的分区，严格隔离。
   */
  get(key: string, targetLanguage: TargetLanguage = 'zh-CN'): string | undefined {
    const lang = normalizeTargetLanguage(targetLanguage);
    if (lang === 'zh-CN') {
      const current = this.getEntry(lang, key);
      if (current) return current.value;
      return this.getEntry(LEGACY_PARTITION, key)?.value;
    }
    return this.getEntry(lang, key)?.value;
  }

  /** 写入新分区（包括 zh-CN 也写入 translations['zh-CN']，不写 legacy） */
  set(key: string, value: string, targetLanguage: TargetLanguage = 'zh-CN'): void {
    const partition = normalizeTargetLanguage(targetLanguage);
    const composite = compositeKey(partition, key);
    if (this.entries.has(composite)) {
      this.entries.delete(composite);
    } else {
      this.evictIfNeeded();
    }
    this.entries.set(composite, { partition, key, value, timestamp: Date.now() });
    this.mutationVersion += 1;
    this.saveToDisk();
  }

  /** 清空全部分区 */
  clear(): void {
    this.entries.clear();
    this.mutationVersion += 1;
    this.clearVersion += 1;
    this.saveToDisk();
  }

  trimToMaxSize(): void {
    if (this.trimToMaxSizeInternal()) {
      this.mutationVersion += 1;
      this.saveToDisk();
    }
  }

  get size(): number {
    return this.entries.size;
  }

  /** 立即把当前内存快照写入磁盘（测试/显式刷新用） */
  async flushToDisk(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    await this.writeSnapshot();
  }

  private getEntry(partition: string, key: string): CacheEntry | undefined {
    const composite = compositeKey(partition, key);
    const entry = this.entries.get(composite);
    if (!entry) return undefined;
    // LRU：重新插入放到末尾
    this.entries.delete(composite);
    this.entries.set(composite, entry);
    return entry;
  }

  private evictIfNeeded(): void {
    const max = this.maxCacheSize;
    while (this.entries.size >= max) {
      const firstKey = this.entries.keys().next().value;
      if (!firstKey) break;
      this.entries.delete(firstKey);
    }
  }

  private trimToMaxSizeInternal(): boolean {
    const max = this.maxCacheSize;
    let changed = false;
    while (this.entries.size > max) {
      const firstKey = this.entries.keys().next().value;
      if (!firstKey) break;
      this.entries.delete(firstKey);
      changed = true;
    }
    return changed;
  }

  private async loadFromDisk(): Promise<void> {
    const startClearVersion = this.clearVersion;
    try {
      const data = await vscode.workspace.fs.readFile(this.persistPath);
      const json = JSON.parse(Buffer.from(data).toString('utf-8'));
      if (this.clearVersion !== startClearVersion) return;

      const loaded = parsePersisted(json);
      if (loaded.length === 0) return;

      if (this.mutationVersion === 0) {
        const sorted = [...loaded].sort((a, b) => a.timestamp - b.timestamp);
        for (const item of sorted) this.insertLoaded(item);
        this.trimToMaxSizeInternal();
        return;
      }

      // 加载期间已有新写入：保留新写入，合并磁盘中未冲突的旧条目（放在更旧的一端）
      const existingKeys = new Set(this.entries.keys());
      const missing = loaded
        .filter((item) => !existingKeys.has(compositeKey(item.partition, item.key)))
        .sort((a, b) => a.timestamp - b.timestamp);
      if (missing.length === 0) return;

      const currentEntries = [...this.entries.values()];
      this.entries.clear();
      for (const item of missing) this.insertLoaded(item);
      for (const entry of currentEntries) {
        this.entries.set(compositeKey(entry.partition, entry.key), entry);
      }
      this.trimToMaxSizeInternal();
    } catch {
      // 文件不存在或解析失败，忽略
    }
  }

  private insertLoaded(item: LoadedEntry): void {
    const composite = compositeKey(item.partition, item.key);
    if (this.entries.has(composite)) return;
    this.entries.set(composite, { ...item });
  }

  private serialize(): string {
    const legacy: Array<[string, { value: string; timestamp: number }]> = [];
    const translations: Record<string, Array<[string, { value: string; timestamp: number }]>> = {};
    for (const entry of this.entries.values()) {
      const record: [string, { value: string; timestamp: number }] = [
        entry.key,
        { value: entry.value, timestamp: entry.timestamp }
      ];
      if (entry.partition === LEGACY_PARTITION) {
        legacy.push(record);
      } else {
        (translations[entry.partition] ||= []).push(record);
      }
    }
    return JSON.stringify({
      version: CACHE_VERSION,
      legacy,
      translations
    });
  }

  private async writeSnapshot(): Promise<void> {
    const run = async () => {
      try {
        if (this.clearVersion === 0) {
          await this.loadPromise;
        }
        await vscode.workspace.fs.createDirectory(this.storageDir);
        const json = this.serialize();
        await vscode.workspace.fs.writeFile(
          this.persistPath,
          Buffer.from(json, 'utf-8')
        );
      } catch (err) {
        console.warn('[ChunZen] 翻译缓存写入磁盘失败:', err);
      }
    };
    this.writeChain = this.writeChain.then(run, run);
    return this.writeChain;
  }

  private saveToDisk(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.writeSnapshot();
    }, 2000);
    const maybeUnref = this.saveTimer as unknown as { unref?: () => void };
    maybeUnref.unref?.();
  }
}

function compositeKey(partition: string, key: string): string {
  return `${partition}\u0000${key}`;
}

function parsePersisted(json: unknown): LoadedEntry[] {
  const out: LoadedEntry[] = [];
  // 旧格式：[[key, value], ...]，历史缓存一律视为 zh-CN 的 legacy 回退分区
  if (Array.isArray(json)) {
    collectEntries(json, LEGACY_PARTITION, out);
    return out;
  }
  if (!json || typeof json !== 'object') return out;
  const obj = json as Record<string, unknown>;
  collectEntries(obj.legacy, LEGACY_PARTITION, out);
  const translations = obj.translations;
  if (translations && typeof translations === 'object' && !Array.isArray(translations)) {
    for (const [lang, partitionRaw] of Object.entries(translations as Record<string, unknown>)) {
      if (!isTargetLanguage(lang)) continue;
      collectEntries(partitionRaw, lang, out);
    }
  }
  return out;
}

function collectEntries(raw: unknown, partition: string, out: LoadedEntry[]): void {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!Array.isArray(item) || item.length < 2 || typeof item[0] !== 'string') continue;
      const parsed = parseValue(item[1]);
      if (!parsed) continue;
      out.push({ partition, key: item[0], ...parsed });
    }
    return;
  }
  if (raw && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const parsed = parseValue(value);
      if (!parsed) continue;
      out.push({ partition, key, ...parsed });
    }
  }
}

function parseValue(raw: unknown): { value: string; timestamp: number } | undefined {
  if (typeof raw === 'string') {
    return { value: raw, timestamp: 0 };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.value !== 'string') return undefined;
    const timestamp = typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
      ? obj.timestamp
      : 0;
    return { value: obj.value, timestamp };
  }
  return undefined;
}
