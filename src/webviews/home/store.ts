import { create } from 'zustand';
import type { ExtToHomeMessage } from '../../types/messages';
import type {
  DownloadTaskState,
  HomeTabId,
  TopicFeedEntry,
  TopicSearchFilters,
  TopicSearchSort,
  TopicSearchSpec
} from '../../types/models';
import { getTopicRuleKey, hasPositiveCondition } from '../../services/topicWatchRules';
import { createTranslator } from '../sidePanel/i18n/dictionary';
import { send } from './vscode';

type Message<T extends ExtToHomeMessage['type']> = Extract<ExtToHomeMessage, { type: T }>;
export type FeedViewMode = 'today' | 'unread' | 'overview';

interface HomeState {
  config?: Message<'home-init-state'>;
  tab: HomeTabId;
  input: string;
  activeWatchId?: string;
  feedView: FeedViewMode;
  feedEntries: TopicFeedEntry[];
  totalUnreadCount: number;
  todayCount: number;
  trackingRevision: number;
  filters: TopicSearchFilters;
  sort: TopicSearchSort;
  loading: boolean;
  result?: Message<'home-topic-search-result'>;
  library?: Message<'home-library-state'>;
  scanning: boolean;
  matches: Record<string, string>;
  tasks: Record<string, DownloadTaskState>;
  refreshing: boolean;
  failed: number;
  modal: boolean;
  error: boolean;
  rail: 'topics' | 'recent';
  t: ReturnType<typeof createTranslator>;
}
export const useHome = create<HomeState>(() => ({
  tab: 'discover',
  input: '',
  feedView: 'overview',
  feedEntries: [],
  totalUnreadCount: 0,
  todayCount: 0,
  trackingRevision: 0,
  filters: {},
  sort: 'relevance',
  loading: false,
  scanning: true,
  matches: {},
  tasks: {},
  refreshing: false,
  failed: 0,
  modal: false,
  error: false,
  rail: 'topics',
  t: createTranslator('zh-CN'),
}));
export const patch = useHome.setState;
let requestId = 0;
export function search(
  queryOrSpec: string | TopicSearchSpec = useHome.getState().input,
  sort = useHome.getState().sort,
  filters = useHome.getState().filters
) {
  const spec: TopicSearchSpec = typeof queryOrSpec === 'string'
    ? { query: queryOrSpec.trim() }
    : { ...queryOrSpec, query: queryOrSpec.query.trim() };
  if (!hasPositiveCondition(spec)) return;
  const { config, activeWatchId } = useHome.getState();
  const active = config?.queries.find(w => w.id === activeWatchId);
  const matchedWatchId = active && getTopicRuleKey(active) === getTopicRuleKey(spec)
    ? activeWatchId
    : undefined;
  patch({
    input: spec.query, loading: true, sort, filters, result: undefined, matches: {},
    activeWatchId: matchedWatchId,
  });
  send({
    type: 'home-topic-search',
    query: spec.query,
    sort,
    filters,
    requestId: ++requestId,
    ...(spec.kind ? { kind: spec.kind } : {}),
    ...(spec.keywords?.length ? { keywords: spec.keywords } : {}),
    ...(spec.excludeTerms?.length ? { excludeTerms: spec.excludeTerms } : {}),
    ...(spec.issns?.length ? { issns: spec.issns } : {}),
    ...(spec.authors?.length ? { authors: spec.authors } : {}),
  });
}
export function clearSearch() {
  ++requestId;
  patch({ input: '', activeWatchId: undefined, loading: false, result: undefined, matches: {} });
}
export function selectTopic(watchId: string) {
  const watches = useHome.getState().config?.queries;
  // Navigation from the reader can still supply a query instead of an ID.
  const watch = watches?.find(w => w.id === watchId)
    ?? watches?.find(w => w.query.toLowerCase() === watchId.trim().toLowerCase());
  patch({ tab: 'discover', activeWatchId: watch?.id });
  if (watch) {
    // Always default to relevance instead of legacy watch.sort ?? 'relevance'.
    search(
      {
        query: watch.query,
        kind: watch.kind,
        keywords: watch.keywords,
        excludeTerms: watch.excludeTerms,
        issns: watch.issns,
        authors: watch.authors,
      },
      'relevance',
      {}
    );
  } else {
    search(watchId, 'relevance', {});
  }
  document.querySelector('main')?.scrollTo(0, 0);
}
export function receive(m: ExtToHomeMessage) {
  const state = useHome.getState();
  switch (m.type) {
    case 'home-init-state':
      document.documentElement.lang = m.language;
      document.body.classList.remove('theme-light', 'theme-dark', 'theme-white');
      if (m.theme !== 'auto') document.body.classList.add('theme-' + m.theme);
      patch({
        config: m,
        t: createTranslator(m.language),
        tab: state.config ? state.tab : m.tab,
        tasks: Object.fromEntries(m.downloads.map((task) => [task.paperId, task])),
      });
      break;
    case 'home-navigate':
      if (m.tab) patch({ tab: m.tab });
      if (m.query) selectTopic(m.query);
      if (m.openSettings) patch({ modal: true });
      break;
    case 'home-theme-changed':
      if (state.config) receive({ ...state.config, theme: m.theme, downloads: Object.values(state.tasks) });
      break;
    case 'home-watch-state':
      if (state.config) patch({
        config: { ...state.config, queries: m.queries },
        activeWatchId: m.queries.find(w => w.id === state.activeWatchId)?.id,
        totalUnreadCount: m.totalUnreadCount,
        ...(m.todayCount !== undefined ? { todayCount: m.todayCount } : {}),
        ...(m.revision !== undefined ? { trackingRevision: m.revision } : {}),
      });
      break;
    case 'home-feed-state':
      patch({
        feedEntries: m.entries,
        totalUnreadCount: m.totalUnreadCount,
        todayCount: m.todayCount,
        trackingRevision: m.revision,
        ...(state.feedEntries.length === 0 && m.entries.length > 0 && state.feedView === 'overview'
          ? { feedView: m.todayCount > 0 ? 'today' : m.totalUnreadCount > 0 ? 'unread' : 'overview' }
          : {}),
      });
      break;
    case 'home-refresh-state':
      patch({ refreshing: m.refreshing, failed: m.failed });
      break;
    case 'home-topic-search-result':
      if (m.requestId === requestId) patch({ result: m, loading: false });
      break;
    case 'home-local-matches':
      if (m.requestId === requestId) patch({ matches: m.paths });
      break;
    case 'home-download-state':
      patch({ tasks: { ...state.tasks, [m.task.paperId]: m.task } });
      break;
    case 'home-library-state':
      patch({ library: m, scanning: false });
      break;
    case 'home-download-settings-saved':
      if (!m.errorMessage && state.config)
        patch({ config: { ...state.config, settings: m.settings }, modal: false });
      break;
    case 'home-operation-failed':
      patch({ error: true, loading: false, scanning: false });
      break;
  }
}
export const sources = { openalex: 'OpenAlex', pubmed: 'PubMed', arxiv: 'arXiv', 'semantic-scholar': 'Semantic Scholar' };
