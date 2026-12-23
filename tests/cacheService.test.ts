import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { CacheService } from '../src/services/cacheService.ts';

const context = {
  globalStorageUri: { fsPath: '/storage', scheme: 'file', toString: () => 'file:///storage' }
} as any;

function resetEnv(fs?: { readFile?: any; writeFile?: any; createDirectory?: any }, config: Record<string, any> = {}) {
  (globalThis as any).__chunzenTestConfig = config;
  (globalThis as any).__chunzenTestFs = {
    readFile: fs?.readFile ?? (async () => { throw new Error('ENOENT'); }),
    writeFile: fs?.writeFile ?? (async () => {}),
    createDirectory: fs?.createDirectory ?? (async () => {})
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => resetEnv());

test('不同目标语言分区严格隔离，默认 get 为 zh-CN', () => {
  const cache = new CacheService(context);
  cache.set('hello', 'baidu\x00你好', 'zh-CN');
  cache.set('hello', 'baidu\x00こんにちは', 'ja');
  assert.equal(cache.get('hello'), 'baidu\x00你好');
  assert.equal(cache.get('hello', 'zh-CN'), 'baidu\x00你好');
  assert.equal(cache.get('hello', 'ja'), 'baidu\x00こんにちは');
  assert.equal(cache.get('hello', 'en'), undefined);
  assert.equal(cache.size, 2);
});

test('旧数组格式加载到 legacy 分区：仅 zh-CN 可回退读取', async () => {
  const legacyArray = [
    ['hello', 'baidu\x00旧译文'],
    ['other', { value: 'deepl\x00旧对象', timestamp: 1 }]
  ];
  resetEnv({
    readFile: async () => Buffer.from(JSON.stringify(legacyArray), 'utf-8')
  });
  const cache = new CacheService(context);
  await tick();
  assert.equal(cache.get('hello', 'zh-CN'), 'baidu\x00旧译文');
  assert.equal(cache.get('other', 'zh-CN'), 'deepl\x00旧对象');
  assert.equal(cache.get('hello', 'ja'), undefined);
  assert.equal(cache.get('hello', 'en'), undefined);
});

test('zh-CN 新分区优先于 legacy，其他语言不读取 legacy', async () => {
  resetEnv({
    readFile: async () => Buffer.from(JSON.stringify([['hello', 'baidu\x00旧译文']]), 'utf-8')
  });
  const cache = new CacheService(context);
  await tick();
  cache.set('hello', 'baidu\x00新译文', 'zh-CN');
  assert.equal(cache.get('hello', 'zh-CN'), 'baidu\x00新译文');
  assert.equal(cache.get('hello', 'ja'), undefined);
});

test('异步磁盘加载不覆盖加载期间的新写入，并合并未冲突旧条目', async () => {
  let resolveRead!: (data: Buffer) => void;
  const readPromise = new Promise<Buffer>((resolve) => { resolveRead = resolve; });
  resetEnv({ readFile: () => readPromise });
  const cache = new CacheService(context);
  cache.set('same', 'baidu\x00新值', 'zh-CN');
  resolveRead(Buffer.from(JSON.stringify([
    ['same', 'baidu\x00旧值'],
    ['other', 'baidu\x00历史值']
  ]), 'utf-8'));
  await tick();
  assert.equal(cache.get('same', 'zh-CN'), 'baidu\x00新值');
  assert.equal(cache.get('other', 'zh-CN'), 'baidu\x00历史值');
});

test('加载期间 clear 会丢弃磁盘快照', async () => {
  let resolveRead!: (data: Buffer) => void;
  const readPromise = new Promise<Buffer>((resolve) => { resolveRead = resolve; });
  resetEnv({ readFile: () => readPromise });
  const cache = new CacheService(context);
  cache.clear();
  resolveRead(Buffer.from(JSON.stringify([['hello', 'baidu\x00旧值']]), 'utf-8'));
  await tick();
  assert.equal(cache.get('hello', 'zh-CN'), undefined);
  assert.equal(cache.size, 0);
});

test('持久化为版本化对象并兼容重新加载', async () => {
  let written = '';
  const fs = {
    writeFile: async (_uri: unknown, data: Buffer) => { written = Buffer.from(data).toString('utf-8'); }
  };
  resetEnv(fs);
  const cache = new CacheService(context);
  cache.set('zh', 'baidu\x00中文', 'zh-CN');
  cache.set('ja', 'baidu\x00日本語', 'ja');
  await cache.flushToDisk();

  const saved = JSON.parse(written);
  assert.equal(saved.version, 2);
  assert.ok(Array.isArray(saved.legacy));
  assert.ok(Array.isArray(saved.translations['zh-CN']));
  assert.ok(Array.isArray(saved.translations.ja));

  resetEnv({ readFile: async () => Buffer.from(written, 'utf-8') });
  const reloaded = new CacheService(context);
  await tick();
  assert.equal(reloaded.get('zh', 'zh-CN'), 'baidu\x00中文');
  assert.equal(reloaded.get('ja', 'ja'), 'baidu\x00日本語');
  assert.equal(reloaded.get('zh', 'ja'), undefined);
});

test('全局 LRU 与 maxSize 约束跨分区生效，clear 清空全部分区', () => {
  resetEnv(undefined, { chunzen: { 'cache.maxSize': 50 } });
  const cache = new CacheService(context);
  for (let i = 0; i < 30; i++) cache.set(`zh-${i}`, `zh-v-${i}`, 'zh-CN');
  for (let i = 0; i < 20; i++) cache.set(`ja-${i}`, `ja-v-${i}`, 'ja');
  assert.equal(cache.size, 50);
  // 新增一条会淘汰最旧的 zh-0（跨分区全局 LRU）
  cache.set('en-0', 'en-v-0', 'en');
  assert.equal(cache.size, 50);
  assert.equal(cache.get('zh-0', 'zh-CN'), undefined);
  assert.equal(cache.get('ja-0', 'ja'), 'ja-v-0');
  assert.equal(cache.get('en-0', 'en'), 'en-v-0');

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.get('zh-1', 'zh-CN'), undefined);
  assert.equal(cache.get('ja-1', 'ja'), undefined);
  assert.equal(cache.get('en-0', 'en'), undefined);
});
