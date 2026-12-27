// Configuration types

import type { TargetLanguage } from '../services/engines/targetLanguages';
import type { THEMES } from '../services/settingsNormalize';
import type { UiLanguage, ResolvedUiLanguage } from '../services/uiLanguage';
export type { DownloadSourceConfig, DownloadSettings, TopicAutoCheckInterval } from './models';
export type { TargetLanguage } from '../services/engines/targetLanguages';
export type { UiLanguage, ResolvedUiLanguage } from '../services/uiLanguage';

export type JournalSourceType = 'ablesci' | 'letpub';

export interface JournalSource {
  type: JournalSourceType;
}

export interface UiLanguageState {
  uiLanguage: UiLanguage;
  resolvedUiLanguage: ResolvedUiLanguage;
}

export type SidePanelDefaultTab = 'journal' | 'translation';

export interface GeneralSettings {
  cacheMaxSize?: number;
  journalEnabled?: boolean;
  journalSource?: JournalSource;
  sidePanelAutoOpen?: boolean;
  sidePanelDefaultTab?: SidePanelDefaultTab;
  targetLanguage?: TargetLanguage;
  layout?: Partial<LayoutConfig>;
}

export interface LayoutConfig {
  useModel: boolean;
  modelEndpoint: string;
  timeoutMs: number;
  hoverHighlightStyle: 'overlay' | 'bar';
  theme: typeof THEMES[number];
  renderScale: 'auto' | 'balanced' | 'high';
  experimentalOverlay?: boolean;
}

export interface AcademicDataConfig {
  openalexApiKey: string;
  semanticScholarApiKey: string;
}

export interface MineruConfig {
  enable: boolean;
  apiType: 'agent' | 'standard';
  token: string;
}
