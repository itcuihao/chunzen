import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOPIC_WATCH_STORAGE_KEY,
  TopicWatchService,
} from '../src/services/topicWatchService';
import {
  getPaperIdentityKeys,
  hasConflictingStrongIdentifiers,
  toTopicPaperSnapshot,
} from '../src/services/topicPaperIdentity';
import type { TopicPaper } from '../src/types/models';

function createMemoryStorage(initial: Record<string, unknown> = {}) {
  const map = new Map<string, unknown>(Object.entries(initial));
  return {
    get: (key: string) => map.get(key),
    update: async (key: string, value: unknown) => {
      map.set(key, structuredClone(value));
    },
  };
}

function makePaper(overrides: Partial<TopicPaper>): TopicPaper {
  return {
    id: overrides.id ?? 'oa:W1',
    sources: overrides.sources ?? ['openalex'],
    title: overrides.title ?? 'Default Study',
    authors: overrides.authors ?? ['Zhang Y'],
    year: overrides.year ?? 2026,
    retractionStatus: overrides.retractionStatus ?? 'unknown',
    ...overrides,
  };
}

test('v1 storage loads cleanly without forced migration', () => {
  const storage = createMemoryStorage({
    [TOPIC_WATCH_STORAGE_KEY]: [
      { id: 'tw_old', query: 'Boron', sort: 'newest', createdAt: 1000, unreadCount: 2 },
    ],
  });
  const service = new TopicWatchService(storage);
  assert.equal(service.list().length, 1);
  assert.equal(service.list()[0].query, 'Boron');
  assert.equal(service.getTotalUnreadCount(), 2);
});

test('deduplicates feed entries across watches by DOI/PMID and keeps distinct unread counts', async () => {
  const storage = createMemoryStorage();
  const service = new TopicWatchService(storage);
  await service.addOrUpdate('Boron', 'newest');
  await service.addOrUpdate('Brassica', 'newest');
  const [boron, brassica] = service.list();

  // First check builds baseline -> 0 unread
  await service.recordCheckResult({ watchId: boron.id, papers: [makePaper({ id: 'oa:W1', doi: '10.1000/base' })] });
  await service.recordCheckResult({ watchId: brassica.id, papers: [makePaper({ id: 'oa:W2', doi: '10.1000/base2' })] });
  assert.equal(service.getTotalUnreadCount(), 0);

  // Second check discovers SAME paper from OpenAlex (Boron) and PubMed (Brassica)
  const t1 = Date.now();
  await service.recordCheckResult({
    watchId: boron.id,
    checkedAt: t1,
    papers: [makePaper({ id: 'oa:W10', sources: ['openalex'], doi: '10.1000/shared', pmid: '123456' })],
  });
  await service.recordCheckResult({
    watchId: brassica.id,
    checkedAt: t1 + 100,
    papers: [makePaper({ id: 'pmid:123456', sources: ['pubmed'], pmid: '123456', title: 'Shared Paper' })],
  });

  const feed = service.getFeedState(t1 + 200);
  assert.equal(feed.entries.length, 1);
  assert.equal(feed.entries[0].hits.length, 2);
  assert.equal(feed.totalUnreadCount, 1); // Distinct paper count!
  assert.deepEqual(feed.entries[0].paper.sources.sort(), ['openalex', 'pubmed']);

  // Mark one watch read -> other watch hit stays unread, global unread stays 1
  await service.markWatchRead(boron.id);
  assert.equal(service.list().find(w => w.id === boron.id)?.unreadCount, 0);
  assert.equal(service.list().find(w => w.id === brassica.id)?.unreadCount, 1);
  assert.equal(service.getTotalUnreadCount(), 1);

  // Mark paper read -> clears all hits
  await service.markPaperRead(feed.entries[0].id);
  assert.equal(service.getTotalUnreadCount(), 0);
});

test('markAllRead respects throughRevision so concurrently discovered papers remain unread', async () => {
  const storage = createMemoryStorage();
  const service = new TopicWatchService(storage);
  await service.addOrUpdate('Boron', 'newest');
  const watch = service.list()[0];
  await service.recordCheckResult({ watchId: watch.id, papers: [] });

  await service.recordCheckResult({
    watchId: watch.id,
    papers: [makePaper({ id: 'oa:W1', doi: '10.1000/first' })],
  });
  const revAtClick = service.getRevision();

  // New paper arrives after user clicked mark-all-read at revAtClick
  await service.recordCheckResult({
    watchId: watch.id,
    papers: [
      makePaper({ id: 'oa:W1', doi: '10.1000/first' }),
      makePaper({ id: 'oa:W2', doi: '10.1000/second' }),
    ],
  });
  assert.equal(service.getTotalUnreadCount(), 2);

  await service.markAllRead(revAtClick);
  assert.equal(service.getTotalUnreadCount(), 1);
  const unread = service.getFeedState().entries.filter(e => e.hits.some(h => h.readAt === undefined));
  assert.equal(unread[0].paper.doi, '10.1000/second');
});

test('deleting one watch prunes only its hits and preserves shared feed entries', async () => {
  const storage = createMemoryStorage();
  const service = new TopicWatchService(storage);
  await service.addOrUpdate('Boron', 'newest');
  await service.addOrUpdate('Rapeseed', 'newest');
  const [w1, w2] = service.list();
  await service.recordCheckResult({ watchId: w1.id, papers: [] });
  await service.recordCheckResult({ watchId: w2.id, papers: [] });

  const shared = makePaper({ id: 'oa:W7', doi: '10.1000/shared7' });
  await service.recordCheckResult({ watchId: w1.id, papers: [shared] });
  await service.recordCheckResult({ watchId: w2.id, papers: [shared] });
  assert.equal(service.getFeedState().entries[0].hits.length, 2);

  await service.remove(w1.id);
  const after = service.getFeedState();
  assert.equal(after.entries.length, 1);
  assert.deepEqual(after.entries[0].hits.map(h => h.watchId), [w2.id]);
});

test('topicPaperIdentity rejects conflicting strong IDs and strips full abstract from snapshots', () => {
  const a = makePaper({ id: 'pmid:111', pmid: '111', title: 'Editorial', abstract: 'Long text' });
  const b = makePaper({ id: 'pmid:222', pmid: '222', title: 'Editorial' });
  assert.equal(hasConflictingStrongIdentifiers(a, b), true);
  assert.ok(getPaperIdentityKeys(a).includes('pmid:111'));
  assert.equal('abstract' in toTopicPaperSnapshot(a), false);
});
