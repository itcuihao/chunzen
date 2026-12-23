import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  JOURNAL_CACHE_DEFAULT_LIMIT,
  JOURNAL_CACHE_TTL_MS,
  JOURNAL_CACHE_VERSION,
  decodeCache,
  encodeCache,
  makeKey,
  pruneCache,
  putCache,
  readCache,
} from '../src/services/journalCache.ts';
import type { JournalInfo } from '../src/types/models.ts';
import { JournalService } from '../src/services/journalService.ts';

const NOW = 1_700_000_000_000;

test('makeKey 规范化大小写与首尾空白', () => {
  assert.equal(makeKey('ablesci', '  Nature Communications '), 'ablesci:nature communications');
  assert.equal(makeKey('letpub', '0028-0836'), 'letpub:0028-0836');
});

test('TTL 边界：未过期命中且不续期，等于或超过 TTL 过期，未来时间视为非法', () => {
  const key = makeKey('ablesci', 'Nature');
  const info: JournalInfo = { name: 'Nature', impactFactor: '64.8' };
  const cache = putCache(new Map(), key, info, NOW);

  // 刚写入命中
  assert.deepEqual(readCache(cache, key, NOW), info);
  // TTL 前 1ms 仍有效
  assert.deepEqual(readCache(cache, key, NOW + JOURNAL_CACHE_TTL_MS - 1), info);
  // 恰好等于 TTL 过期
  assert.equal(readCache(cache, key, NOW + JOURNAL_CACHE_TTL_MS), undefined);
  // 超过 TTL 过期
  assert.equal(readCache(cache, key, NOW + JOURNAL_CACHE_TTL_MS + 1000), undefined);
  // 未来时间（now < savedAt）丢弃
  assert.equal(readCache(cache, key, NOW - 1), undefined);
  // 读取不续期
  assert.equal(cache.get(key)?.savedAt, NOW);
});

test('不可变性与返回值克隆：外部修改不会污染缓存或原输入', () => {
  const originalInfo: JournalInfo = { name: 'Cell', impactFactor: '66.8' };
  const empty = new Map();
  const key = makeKey('ablesci', 'Cell');

  const cache = putCache(empty, key, originalInfo, NOW);
  assert.equal(empty.size, 0);

  originalInfo.impactFactor = '999';
  assert.equal(readCache(cache, key, NOW)?.impactFactor, '66.8');

  const read = readCache(cache, key, NOW)!;
  read.doi = '10.1000/xyz';
  assert.equal(readCache(cache, key, NOW)?.doi, undefined);
});

test('容量上限淘汰：先清过期，再按 savedAt 从旧到新并按键稳定排序', () => {
  assert.equal(JOURNAL_CACHE_DEFAULT_LIMIT, 500);

  let cache = putCache(new Map(), 'ablesci:expired', { name: 'Old' }, NOW - JOURNAL_CACHE_TTL_MS - 1, 3);
  cache = putCache(cache, 'ablesci:b', { name: 'B' }, NOW - 200, 3);
  cache = putCache(cache, 'ablesci:a', { name: 'A' }, NOW - 200, 3);
  cache = putCache(cache, 'ablesci:c', { name: 'C' }, NOW - 100, 3);
  cache = putCache(cache, 'ablesci:d', { name: 'D' }, NOW, 3);

  assert.equal(cache.size, 3);
  // savedAt 同为 NOW-200 时按键排序，'ablesci:a' 更靠前先被淘汰
  assert.equal(cache.has('ablesci:expired'), false);
  assert.equal(cache.has('ablesci:a'), false);
  assert.equal(cache.has('ablesci:b'), true);
  assert.equal(cache.has('ablesci:c'), true);
  assert.equal(cache.has('ablesci:d'), true);
});

test('putCache 忽略空查询词或缺失有效 name 的条目', () => {
  const base = putCache(new Map(), 'ablesci:ok', { name: 'Valid' }, NOW);
  const afterBadKey = putCache(base, '   ', { name: 'Valid' }, NOW);
  const afterBadInfo = putCache(base, 'ablesci:bad', { name: '   ' }, NOW);

  assert.equal(afterBadKey.size, 1);
  assert.equal(afterBadInfo.size, 1);
});

test('encodeCache / decodeCache 往返序列化并过滤损坏或未知版本数据', () => {
  const cache = new Map([
    ['ablesci:nature', { info: { name: 'Nature', issn: '0028-0836' }, savedAt: NOW - 1000 }],
    ['letpub:expired', { info: { name: 'Expired' }, savedAt: NOW - JOURNAL_CACHE_TTL_MS - 10 }],
  ]);

  const encoded = encodeCache(cache);
  assert.equal(encoded.version, JOURNAL_CACHE_VERSION);

  const decoded = decodeCache(encoded, NOW);
  assert.equal(decoded.size, 1);
  assert.deepEqual(readCache(decoded, 'ablesci:nature', NOW), { name: 'Nature', issn: '0028-0836' });

  // 未知版本 / 非法结构降级为空缓存
  assert.equal(decodeCache({ version: 2, entries: encoded.entries }, NOW).size, 0);
  assert.equal(decodeCache(null, NOW).size, 0);
  assert.equal(decodeCache('corrupted', NOW).size, 0);
  assert.equal(
    decodeCache(
      {
        version: 1,
        entries: [
          ['bad', { info: { name: '' }, savedAt: NOW }],
          ['future', { info: { name: 'Future' }, savedAt: NOW + 5000 }],
          ['nan', { info: { name: 'NaN' }, savedAt: Number.NaN }],
          ['good', { info: { name: 'Science' }, savedAt: NOW - 10 }],
          'not-a-tuple',
        ],
      },
      NOW
    ).size,
    1
  );
});

test('pruneCache 清理过期并保持输入不可变', () => {
  const input = new Map([
    ['ablesci:old', { info: { name: 'Old' }, savedAt: NOW - JOURNAL_CACHE_TTL_MS }],
    ['ablesci:new', { info: { name: 'New' }, savedAt: NOW - 10 }],
  ]);
  const pruned = pruneCache(input, NOW, 10);
  assert.equal(input.size, 2);
  assert.equal(pruned.size, 1);
  assert.equal(pruned.has('ablesci:new'), true);
});

test('切换首选源后可直接复用未过期的备用源缓存', () => {
  const query = 'Nature';
  const fallbackKey = makeKey('ablesci', query);
  const preferredKey = makeKey('letpub', query);
  const info: JournalInfo = { name: 'Nature', issn: '0028-0836', impactFactor: '64.8' };

  const cache = putCache(new Map(), fallbackKey, info, NOW);

  // 首选源未命中，备用源有效命中且返回克隆对象
  assert.equal(readCache(cache, preferredKey, NOW + 1000), undefined);
  const fallbackHit = readCache(cache, fallbackKey, NOW + 1000);
  assert.deepEqual(fallbackHit, info);
  fallbackHit!.impactFactor = 'mutated';
  assert.equal(readCache(cache, fallbackKey, NOW + 1000)?.impactFactor, '64.8');

  // 过期后备用源缓存也不再命中
  assert.equal(readCache(cache, fallbackKey, NOW + JOURNAL_CACHE_TTL_MS), undefined);
});

test('首选源等待期间并发写入的备用源缓存可直接复用，补写首选键且不续期', async (t) => {
  const service = new JournalService();
  const info = { name: 'Nature', impactFactor: '64.8' };
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<undefined>();
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  service['fetchFromAblesci'] = () => {
    started.resolve();
    return pending.promise;
  };
  const letpub = t.mock.fn(async () => ({ ...info }));
  service['fetchFromLetpub'] = letpub;

  const first = service.query('Nature', 'ablesci');
  await started.promise;
  now += 100;
  await service.query('Nature', 'letpub');
  const expected = { info, savedAt: now };
  now += 100;
  pending.resolve(undefined);
  const result = await first;

  assert.equal(letpub.mock.callCount(), 1);
  assert.deepEqual(result, info);
  result!.impactFactor = 'mutated';
  assert.deepEqual(service['cache'].get('letpub:nature'), expected);
  assert.deepEqual(service['cache'].get('ablesci:nature'), expected);
});
