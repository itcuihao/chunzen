import { create } from 'zustand';
import type { ExtToHomeMessage } from '../../types/messages';
import type { DownloadTaskState, HomeTabId, TopicSearchFilters, TopicSearchSort } from '../../types/models';
import { createTranslator } from '../sidePanel/i18n/dictionary';
import { send } from './vscode';

type Message<T extends ExtToHomeMessage['type']> = Extract<ExtToHomeMessage, { type: T }>;
interface HomeState {
  config?: Message<'home-init-state'>;
  tab: HomeTabId;
  input: string;
  activeWatchId?: string;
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
  filters: {},
  sort: 'newest',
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
  query = useHome.getState().input,
  sort = useHome.getState().sort,
  filters = useHome.getState().filters
) {
  query = query.trim();
  if (!query) return;
  const { config, activeWatchId } = useHome.getState();
  const active = config?.queries.find(w => w.id === activeWatchId);
  patch({
    input: query, loading: true, sort, filters, result: undefined, matches: {},
    activeWatchId: active?.query.toLowerCase() === query.toLowerCase() ? activeWatchId : undefined,
  });
  send({ type: 'home-topic-search', query, sort, filters, requestId: ++requestId });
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
  search(watch?.query ?? watchId, watch?.sort ?? 'newest', {});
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
