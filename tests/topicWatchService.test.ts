import test from 'node:test';
import assert from 'node:assert/strict';
import { TOPIC_WATCH_STORAGE_KEY, TopicWatchService } from '../src/services/topicWatchService';
import { TopicTrackerService } from '../src/services/topicTrackerService';
import type { TopicWatchQuery } from '../src/types/models';

function service(items: TopicWatchQuery[] = []) {
  return new TopicWatchService({
    get(key) {
      assert.equal(key, 'chunzen.topicWatchQueries.v1');
      return items;
    },
    async update(key, next) {
      assert.equal(key, TOPIC_WATCH_STORAGE_KEY);
      await Promise.resolve();
      items = next;
    }
  });
}

test('v1 watches normalize display metadata without using labels as identity', async () => {
  const watches = service();
  await watches.addOrUpdate('Boron', 'newest', {
    label: '  油菜缺硼 \n  ·  BR/JA  ',
    keywords: ['  Brassica napus ', '', 'BRASSICA NAPUS', '  ', 'Boron', 'boron']
  });
  await watches.addOrUpdate('Brassica', 'cited', { label: '油菜缺硼 · BR/JA' });
  const items = watches.list();
  assert.equal(items.length, 2);
  assert.ok(items.every(w => w.label === '油菜缺硼 · BR/JA'));
  const first = items.find(w => w.query === 'Boron')!;
  assert.deepEqual(first.keywords, ['Brassica napus', 'Boron']);
  await watches.addOrUpdate(' BORON ', 'newest', { label: 'ignored', keywords: ['ignored'] }, true);
  assert.deepEqual(watches.list().find(w => w.id === first.id), first);

  const keywords = Array.from({ length: 14 }, (_, i) => 'term' + i);
  const label = '硼'.repeat(39) + '𠀀';
  await watches.addOrUpdate('boron', 'newest', { label: label + 'extra', keywords });
  const updated = watches.list().find(w => w.id === first.id)!;
  assert.equal(updated.label, label);
  assert.deepEqual(updated.keywords, keywords.slice(0, 12));
  await watches.update(first.id, { keywords: [' ', ''] });
  assert.equal(watches.list().find(w => w.id === first.id)?.keywords, undefined);
});

test('renaming and clearing a legacy watch leave its baseline and unread count intact', async () => {
  const watches = service([{
    id: 'a', query: 'Boron', sort: 'newest', createdAt: 1,
    lastCheckedAt: 42, knownPaperIds: ['1', '2'], resultCount: 2, unreadCount: 1
  }]);
  const [original] = watches.list();
  assert.equal(original.label, undefined);
  assert.equal(original.keywords, undefined);
  for (const empty of ['', '  ', undefined]) {
    await watches.update('a', { label: '  植物   营养 ' });
    assert.deepEqual(watches.list()[0], { ...original, label: '植物 营养' });
    await watches.update('a', { label: empty });
    assert.deepEqual(watches.list()[0], original);
  }
  await watches.update('a', { keywords: ['Boron', 'Plant nutrition'] });
  await watches.update('a', { query: 'Rapeseed' });
  const [changed] = watches.list();
  assert.equal(changed.knownPaperIds, undefined);
  assert.equal(changed.lastCheckedAt, undefined);
  assert.equal(changed.resultCount, undefined);
  assert.equal(changed.unreadCount, 0);
  assert.equal(changed.keywords, undefined);
});

test('legacy watches establish a baseline, count distinct arrivals and retain read history', async () => {
  const watches = service([{ id: 'a', query: 'ABC', sort: 'newest', createdAt: 1 }]);
  const [old] = watches.list();
  assert.equal(old.autoCheck, 'manual');
  assert.equal(old.pinned, false);
  await watches.addOrUpdate(' abc ', 'relevance');
  assert.equal(watches.list().length, 1);
  await watches.recordSearchResults('abc', 'relevance', ['1']);
  assert.equal(watches.getTotalUnreadCount(), 0);
  await Promise.all([['2', '2'], ['1', '3']].map(ids => watches.recordSearchResults('abc', 'newest', ids)));
  assert.equal(watches.getTotalUnreadCount(), 2);
  await watches.markRead('a');
  await watches.recordSearchResults('abc', 'newest', ['2']);
  assert.equal(watches.getTotalUnreadCount(), 0);
  await watches.recordSearchResults('abc', 'newest', Array.from({ length: 110 }, (_, i) => String(i)));
  assert.equal(watches.list()[0].knownPaperIds?.length, 100);
  await watches.markRead('a');
  await watches.recordSearchResults('abc', 'newest', Array.from({ length: 110 }, (_, i) => String(i)));
  assert.equal(watches.getTotalUnreadCount(), 0);
  await watches.update('a', { query: 'changed' });
  assert.equal(watches.getTotalUnreadCount(), 0);
});

test('serialized saves preserve pins and cap at 30, daily and weekly checks honor exact boundaries', async () => {
  const watches = service();
  await watches.addOrUpdate('first');
  const id = watches.list()[0].id;
  await watches.togglePin(id);
  await Promise.all(Array.from({ length: 35 }, (_, i) => watches.addOrUpdate(String(i))));
  assert.equal(watches.list().length, 30);
  assert.equal(watches.list()[0].id, id);
  const second = watches.list()[1].id;
  await watches.update(id, { autoCheck: 'daily', lastCheckedAt: 0 });
  await watches.update(second, { autoCheck: 'weekly', lastCheckedAt: 0 });
  assert.deepEqual(watches.getDueForAutoCheck(86400000).map(w => w.id), [id]);
  assert.equal(watches.getDueForAutoCheck(7 * 86400000).length, 2);
  await watches.remove(id);
  assert.ok(!watches.list().some(w => w.id === id));
});

test('a failed save does not poison subsequent updates', async () => {
  let fail = true;
  const watches = new TopicWatchService({
    get: () => [],
    async update() {
      if (fail) throw new Error('storage');
    }
  });
  await assert.rejects(watches.addOrUpdate('one'), /storage/);
  fail = false;
  await watches.addOrUpdate('two');
});

test('filtered relevance search preserves source rank, normalizes PMC and targets direct identifiers', async () => {
  const calls: URL[] = [];
  const year = new Date().getUTCFullYear();
  const tracker = new TopicTrackerService({ fetch: async url => {
    calls.push(new URL(url));
    return {
      ok: true,
      json: async () => ({ results: [
        { display_name: 'First', publication_year: year - 1, doi: '10.1234/abc', ids: { pmcid: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC123/' } },
        { display_name: 'Second', publication_year: year },
        { display_name: 'Withdrawn', publication_year: year, is_retracted: true },
        { display_name: 'Old', publication_year: year - 4 }
      ].map(row => ({ ...row, best_oa_location: { pdf_url: 'https://example.org/p.pdf' } })).concat([
        { display_name: 'Closed', publication_year: year, best_oa_location: { pdf_url: '' } }
      ]) }),
      text: async () => '<entry><id>https://arxiv.org/abs/2401.12345</id><title>Paper</title></entry>'
    };
  } });
  const result = await tracker.search('term', 'relevance', {
    sources: ['openalex'], yearRange: '3y', onlyOaPdf: true, hideRetracted: true
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].searchParams.has('sort'), false);
  assert.deepEqual(result.papers.map(p => p.title), ['First', 'Second']);
  assert.equal(result.papers[0].pmcId, 'PMC123');
  assert.equal((await tracker.search('https://doi.org/10.1234/ABC', 'newest', { sources: ['openalex'] })).papers.length, 1);
  assert.equal(calls[1].searchParams.get('filter'), 'doi:10.1234/abc');
  assert.equal((await tracker.search('arXiv:2401.12345v2', 'newest', { sources: ['arxiv'] })).papers.length, 1);
  assert.equal(calls[2].searchParams.get('id_list'), '2401.12345');
});

test('concurrent additions only fill free slots and add-only requests preserve existing settings', async () => {
  const watches = service(Array.from({ length: 29 }, (_, i) => ({
    id: String(i), query: 'term' + i, createdAt: i, sort: 'cited', autoCheck: 'daily'
  })));
  const before = watches.list();
  let changes = 0;
  watches.onDidChange = () => changes++;
  await Promise.all([
    watches.addOrUpdate('last'),
    watches.addOrUpdate('overflow'),
    watches.addOrUpdate(' TERM0 ', 'newest', { knownPaperIds: ['reset'] }, true)
  ]);
  assert.equal(changes, 1);
  assert.equal(watches.list().length, 30);
  assert.deepEqual(watches.list().filter(w => w.query !== 'last'), before);
  await watches.addOrUpdate('term0', 'relevance');
  assert.equal(watches.list().find(w => w.id === '0')?.sort, 'relevance');
});
