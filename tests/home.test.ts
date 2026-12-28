import test from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { directory, headersFor, saveSettings, settings } from '../src/home/downloadSettings';
import { downloadSourceHeaderSecretKey, secretStore } from '../src/services/secretStore';
import { TopicWatchService } from '../src/services/topicWatchService';

test('Home keeps secrets out of settings, restores them only on the original site, and clears them', async () => {
  const config = {};
  (globalThis as any).__chunzenTestConfig = { 'chunzen.library': config };
  const data = new Map<string, string>();
  const storage = {
    get: async (k: string) => data.get(k),
    store: async (k: string, v: string) => {
      data.set(k, v);
    },
    delete: async (k: string) => {
      data.delete(k);
    },
  };
  await secretStore.init(storage as any);
  assert.equal(directory(), join(homedir(), 'Papers'));
  const draft = await settings();
  const source = {
    id: 'campus',
    kind: 'ezproxy' as const,
    name: 'Campus',
    enabled: true,
    urlTemplate: 'https://library.example.edu/login?url={url}',
  };
  draft.sources.unshift(source);
  await saveSettings(draft, { campus: { Cookie: 'session=private' } });
  secretStore.reset();
  await secretStore.init(storage as any);
  const restored = await settings();
  assert.equal(restored.sources[0].hasSecretHeaders, true);
  assert.doesNotMatch(JSON.stringify([config, restored]), /session=private/);
  assert.deepEqual(await headersFor(source), { Cookie: 'session=private' });
  const other = { ...source, urlTemplate: 'https://other.example.org/{url}' };
  assert.deepEqual(await headersFor(other), {});
  (config as any).downloadSources = [other];
  assert.deepEqual(await headersFor(other), {});
  await saveSettings(draft, { campus: null });
  assert.equal(data.has(downloadSourceHeaderSecretKey('campus')), false);
  assert.equal((await settings()).sources[0].hasSecretHeaders, false);
  await assert.rejects(saveSettings({ ...draft, downloadDir: '../relative' }));
  await assert.rejects(
    saveSettings({ ...draft, sources: [{ ...source, urlTemplate: 'http://example.org/{url}' }] })
  );
});

test('Home and reader share one watch queue without a transient unread badge on manual search', async () => {
  let data: unknown = [];
  const service = new TopicWatchService({
    get: () => data,
    update: async (_, next) => {
      data = next;
    },
  });
  const counts: number[] = [];
  service.onDidChange = () => counts.push(service.getTotalUnreadCount());
  await service.addOrUpdate('birds', 'newest', { knownPaperIds: ['a'], autoCheck: 'daily' });
  const id = service.list()[0].id;
  await Promise.all([service.togglePin(id), service.recordSearchResults('birds', 'newest', ['a', 'b'])]);
  await service.recordSearchResults('birds', 'newest', ['a', 'b', 'c'], true);
  assert.deepEqual(counts, [0, 0, 1, 0]);
  assert.equal(service.list()[0].pinned, true);
  assert.equal(service.getDueForAutoCheck().length, 0);
});

test('Home ignores stale search and match results and keeps the active tab on theme changes', async () => {
  const sent: any[] = [];
  (globalThis as any).acquireVsCodeApi = () => ({ postMessage: (msg: unknown) => sent.push(msg) });
  (globalThis as any).document = { documentElement: {}, body: { classList: { add() {}, remove() {} } } };
  const { receive, search, useHome } = await import('../src/webviews/home/store');
  receive({
    type: 'home-init-state',
    language: 'zh-CN',
    theme: 'auto',
    tab: 'library',
    queries: [],
    settings: await settings(),
    downloads: [],
    defaultCheckInterval: 'manual',
  });
  search('first');
  search('second');
  for (const item of sent.reverse()) {
    receive({ ...item, type: 'home-topic-search-result', papers: [], sources: [] });
    receive({ type: 'home-local-matches', requestId: item.requestId, paths: { id: item.query } });
  }
  receive({ type: 'home-download-state', task: { paperId: 'id', status: 'downloading' } });
  receive({ type: 'home-theme-changed', theme: 'dark' });
  const state = useHome.getState();
  assert.equal(state.tab, 'library');
  assert.equal(state.result?.query, 'second');
  assert.equal(state.matches.id, 'second');
  assert.equal(state.tasks.id.status, 'downloading');
});

test('selectTopic defaults to relevance search even when saved watch has sort newest', async () => {
  (globalThis as any).document = { querySelector: () => null };
  const { useHome, selectTopic } = await import('../src/webviews/home/store');
  useHome.setState({
    config: {
      type: 'home-init-state',
      queries: [{ id: 'w1', query: 'transformer', kind: 'keyword', sort: 'newest', createdAt: 1 }],
    } as any,
  });
  selectTopic('w1');
  assert.equal(useHome.getState().input, 'transformer');
  assert.equal(useHome.getState().loading, true);
  assert.equal(useHome.getState().sort, 'relevance');
});

test('Home discovery card and rail alignment hooks stay wired', async () => {
  const { readFileSync } = await import('node:fs');
  const card = readFileSync('src/webviews/home/components/PaperResultCard.tsx', 'utf8');
  const rail = readFileSync('src/webviews/home/components/TopicLibraryRail.tsx', 'utf8');
  const css = readFileSync('src/webviews/home/styles/home.css', 'utf8');
  assert.ok(card.includes('row wrap card-actions'));
  assert.ok(card.includes('row wrap link-group'));
  assert.ok(!card.includes('end link-group'));
  assert.ok(rail.includes("'watch is-editing'"));
  assert.ok(rail.includes('className="rail-refresh"'));
  assert.ok(css.includes('.watch.is-editing select'));
  assert.ok(css.includes('justify-content: space-between'));
});
