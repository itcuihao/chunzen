// Data models shared across extension and webviews

import type { TargetLanguage } from '../services/engines/targetLanguages';

export interface TranslationResult {
  text: string;
  engine: string;
  cached: boolean;
}

export interface EngineDiagnoseResult {
  ok: boolean;
  message: string;
  hint?: string;
  requestUrl?: string;
  modelCount?: number;
  models?: string[];
}

export interface TranslationEngine {
  name: string;
  displayName: string;
  /** 为 true 时引擎自行通过 prompt 应用术语表，无需本地后处理 */
  usesGlossaryPrompt?: boolean;
  isConfigured(): boolean;
  /** 仅大模型类引擎实现：以任意 system prompt 完成一次对话（用于 AI 释义等非翻译场景） */
  complete?(systemPrompt: string, userText: string, configOverride?: Record<string, any>): Promise<string>;
  /** 仅大模型类引擎实现：不改动翻译设置地验证地址与 Key，并尽量返回可用模型列表 */
  diagnose?(baseUrl?: string, apiKey?: string, timeoutMs?: number): Promise<EngineDiagnoseResult>;
  /**
   * 仅大模型类引擎实现：判断一条失败信息是否「大概率是模型名不对」。
   * 设置页据此自动拉取真实模型列表，而不是让用户自己去猜名字。
   */
  isModelNameError?(status: number | undefined, detail: string | undefined): boolean;
  translate(text: string, sourceLang?: string, targetLang?: string, glossary?: GlossaryEntry[], configOverride?: Record<string, any>): Promise<string>;
}

export interface JournalInfo {
  name: string;
  issn?: string;
  eissn?: string;
  impactFactor?: string;
  casRanking?: string;
  casSubRanking?: string;
  jcrRanking?: string;
  warning?: string;
  doi?: string;
  url?: string;
  publisher?: string;
  country?: string;
  selfCitationRate?: string;
  submissionUrl?: string;
  publicationPeriod?: string;
  reviewSpeed?: string;
  acceptanceRate?: string;
  publishYear?: string;
  firstAuthor?: string;
  firstAuthorAffiliation?: string;
  lastAuthor?: string;
  lastAuthorAffiliation?: string;
  journalSource?: 'ablesci' | 'letpub';
  paperSource?: 'crossref' | 'openalex';
  citedByCount?: number;
  isOpenAccess?: boolean;
  openAccessUrl?: string;
  arxivId?: string;
  pmid?: string;
  pmcId?: string;
  openAlexId?: string;
  keywords?: string[];
  coverUrl?: string;
}

export interface GlossaryEntry {
  id: string;
  source: string;
  target: string;
  category?: string;
  /** 该术语译文所属目标语言；历史未标记条目兼容视为 zh-CN */
  targetLang?: TargetLanguage;
}

export interface TranslationHistoryEntry {
  original: string;
  translated: string;
  engine: string;
  timestamp: number;
}

export interface SelectionHighlight {
  id: string;
  pdfUri: string;
  pdfFingerprint?: string;
  pageNumber: number;
  paragraphId: string;
  text: string;
  color: 'yellow' | 'green' | 'blue' | 'purple' | 'none';
  note?: string;
  noteUpdatedAt?: number;
  colorUpdatedAt?: number;
  createdAt: number;
}
// ── Citations / references ──

export type CitationSource = 'openalex' | 'semantic-scholar' | 'llm' | 'local';

export type CitationFetchStatus =
  | 'idle'
  | 'loading'
  | 'ok'
  | 'not-found'
  | 'rate-limited'
  | 'network'
  | 'timeout';

export type CitationSortKey = 'year' | 'citedBy';
export type CitationSortDirection = 'asc' | 'desc';

export interface CitationWork {
  /** Stable identifier, e.g. OpenAlex work id, Semantic Scholar paper id, or local/llm id */
  id: string;
  source: CitationSource;
  title?: string;
  year?: number;
  authors?: string[];
  venue?: string;
  citedByCount?: number;
  doi?: string;
  arxivId?: string;
  abstract?: string;
  /** Only true/false when the data source explicitly reports it; undefined means unknown. */
  isRetracted?: boolean;
  isOpenAccess?: boolean;
  /** Validated HTTPS URL to an open-access PDF (only safe https URLs are kept). */
  pdfUrl?: string;
  landingUrl?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
}

export interface LocalBibliographyEntry {
  key: string;
  text: string;
  pageNumber: number;
  /** Original position in the PDF.js extracted array (preserves duplicate keys). */
  index?: number;
}

export type CitationMatchMethod = 'doi' | 'arxiv' | 'title' | 'author-year' | 'llm';

export interface CitationEntry {
  key: string;
  local?: LocalBibliographyEntry;
  work?: CitationWork;
  matchMethod?: CitationMatchMethod;
  llmParsed?: boolean;
}

export interface CitationPaper {
  title?: string;
  year?: number;
  authors?: string[];
  venue?: string;
  doi?: string;
  arxivId?: string;
  citedByCount?: number;
  /** Only true/false when explicitly reported; undefined means unknown / not checked. */
  isRetracted?: boolean;
  isOpenAccess?: boolean;
  pdfUrl?: string;
  landingUrl?: string;
  abstract?: string;
  source?: CitationSource;
  openAlexId?: string;
  pmid?: string;
  pmcId?: string;
  keywords?: string[];
}

export interface CitationDocumentState {
  uri?: string;
  runId: number;
  status: CitationFetchStatus;
  paper?: CitationPaper;
  references: CitationEntry[];
  citedBy: CitationWork[];
  related: CitationWork[];
  localBibliography: LocalBibliographyEntry[];
  error?: string;
  updatedAt?: number;
}

// ── Paper triage & skim ──

export type TriageDecision = 'skip' | 'skim' | 'read-later';

export interface PaperSkim {
  problem: string;
  method: string;
  results: string;
  limitations: string;
}

export interface PaperTriageRecord {
  pdfUri: string;
  pdfFingerprint?: string;
  decision: TriageDecision | null;
  /** Whether decision was explicitly set by the user (distinguishes explicit clear from untouched). */
  decisionExplicit?: boolean;
  comment: string;
  /** Whether comment was explicitly set by the user (distinguishes explicit clear from untouched). */
  commentExplicit?: boolean;
  skims: Partial<Record<TargetLanguage, PaperSkim>>;
  updatedAt: number;
}

export type TriageCaptionKind = 'figure' | 'table';

export interface TriageCaptionBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TriageCaptionAnchor {
  paragraphId?: string;
  normalizedPrefix: string;
  occurrence: number;
  bbox?: TriageCaptionBBox;
}

export interface TriageCaption {
  id: string;
  kind: TriageCaptionKind;
  label: string;
  text: string;
  pageNumber: number;
  anchor: TriageCaptionAnchor;
  continuationPages?: number[];
}

export interface TriageParagraph {
  pageNumber: number;
  id: string;
  text: string;
  blockType?: string;
  skipped?: boolean;
  skipReason?: string;
  section?: string;
  columnIndex?: number;
  lineMarker?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** Normalized (0..1) page bbox used as a last-resort highlight locator. */
  bbox?: TriageCaptionBBox;
}

export interface SkimCaptionSource {
  kind: TriageCaptionKind;
  label: string;
  text: string;
}

export interface PaperSkimSource {
  abstract: string;
  introFirst: string;
  introLast: string;
  conclusion: string;
  discussion: string;
  limitations: string;
  captions: SkimCaptionSource[];
  /** Total character count of all readable body paragraphs (used to detect whole-text fallback). */
  totalBodyChars: number;
  quality: 'ok' | 'limited';
}

export type TriageScanStatus = 'idle' | 'scanning' | 'paused' | 'complete' | 'partial' | 'failed';

export interface TriageScanState {
  scanId: string;
  status: TriageScanStatus;
  scannedPages: number;
  totalPages: number;
  failedPages: number[];
}

export interface TriageScanResult {
  scanId: string;
  status: 'complete' | 'partial';
  captions: TriageCaption[];
  skimSource: PaperSkimSource;
  failedPages: number[];
  scannedPages: number;
  totalPages: number;
}

export type TriageErrorCode =
  | 'no-llm'
  | 'llm-failed'
  | 'parse-failed'
  | 'insufficient-source'
  | 'translate-failed'
  | 'not-found'
  | 'save-failed'
  | 'stale';

// ── Module A: Topic tracker & Retraction Watch offline index ──

export type RetractionStatus =
  | 'retracted'
  | 'expression-of-concern'
  | 'corrected'
  | 'clear'
  | 'unknown';

export interface RetractionWatchEntry {
  doi: string;
  title?: string;
  journal?: string;
  status: Exclude<RetractionStatus, 'clear' | 'unknown'>;
  nature: string;
  reason?: string;
  retractionDate?: string;
  originalPaperDate?: string;
  recordId?: string;
}

export interface RetractionIndexMeta {
  loaded: boolean;
  entryCount: number;
  retractedCount: number;
  concernCount: number;
  correctedCount: number;
  updatedAt?: number;
  sourceName?: string;
}

export type TopicPaperSource = 'openalex' | 'arxiv' | 'pubmed' | 'semantic-scholar';
export type TopicSearchSort = 'newest' | 'cited' | 'relevance';
export type TopicAutoCheckInterval = 'manual' | 'daily' | 'weekly';

export interface TopicSearchFilters {
  yearRange?: 'all' | '1y' | '3y';
  sources?: TopicPaperSource[];
  onlyOaPdf?: boolean;
  hideRetracted?: boolean;
}

export interface TopicPaper {
  id: string;
  sources: TopicPaperSource[];
  title: string;
  authors: string[];
  venue?: string;
  year?: number;
  publishedDate?: string;
  citedByCount?: number;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  pmcId?: string;
  url?: string;
  openAccessPdfUrl?: string;
  abstract?: string;
  keywords?: string[];
  issns?: string[];
  retractionStatus: RetractionStatus;
  retractionEntry?: RetractionWatchEntry;
  pubPeerUrl?: string;
}

export type TopicWatchKind = 'topic' | 'journal' | 'author';

export interface TopicWatchAuthor {
  name: string;
  openAlexId?: string;
  semanticScholarId?: string;
  orcid?: string;
}

export interface TopicWatchRules {
  kind?: TopicWatchKind;
  keywords?: string[];
  excludeTerms?: string[];
  issns?: string[];
  authors?: TopicWatchAuthor[];
}

export interface TopicSearchSpec extends TopicWatchRules {
  query: string;
}

export interface TopicWatchQuery extends TopicWatchRules {
  id: string;
  query: string;
  label?: string;
  sort: TopicSearchSort;
  createdAt: number;
  lastCheckedAt?: number;
  resultCount?: number;
  pinned?: boolean;
  unreadCount?: number;
  autoCheck?: TopicAutoCheckInterval;
  knownPaperIds?: string[];
  ruleRevision?: number;
}

export type TopicPaperSnapshot = Pick<
  TopicPaper,
  | 'id'
  | 'sources'
  | 'title'
  | 'authors'
  | 'venue'
  | 'year'
  | 'publishedDate'
  | 'citedByCount'
  | 'doi'
  | 'arxivId'
  | 'pmid'
  | 'pmcId'
  | 'url'
  | 'openAccessPdfUrl'
  | 'keywords'
  | 'issns'
  | 'retractionStatus'
  | 'pubPeerUrl'
>;

export interface TopicFeedHit {
  watchId: string;
  discoveredAt: number;
  readAt?: number;
  createdRevision: number;
}

export interface TopicFeedEntry {
  id: string;
  identityKeys: string[];
  paper: TopicPaperSnapshot;
  firstDiscoveredAt: number;
  paperReadAt?: number;
  hits: TopicFeedHit[];
}

export interface TopicTrackingStateV2 {
  version: 2;
  revision: number;
  watches: TopicWatchQuery[];
  feed: TopicFeedEntry[];
}

export type HomeTabId = 'discover' | 'library';
export type DownloadSourceKind = 'arxiv' | 'openalex-oa' | 'europe-pmc' | 'ezproxy' | 'custom-template';

export interface DownloadSourceConfig {
  id: string;
  name: string;
  kind: DownloadSourceKind;
  enabled: boolean;
  urlTemplate?: string;
  hasSecretHeaders?: boolean;
}

export interface DownloadSettings {
  downloadDir: string;
  filenameTemplate: string;
  groupByTopic: boolean;
  sources: DownloadSourceConfig[];
}

export interface DownloadTaskState {
  paperId: string;
  status: 'idle' | 'downloading' | 'downloaded' | 'needs-auth' | 'error';
  progress?: number;
  sourceName?: string;
  localPath?: string;
  authUrl?: string;
  errorMessage?: string;
}

export interface LocalPaperEntry {
  id: string;
  filePath: string;
  fileName: string;
  folderTag?: string;
  sizeBytes: number;
  mtimeMs: number;
  title: string;
  authors?: string[];
  venue?: string;
  year?: number;
  citedByCount?: number;
  doi?: string;
  arxivId?: string;
  decision: TriageDecision | null;
  comment: string;
  lastOpenedAt?: number;
  pageProgress?: { current: number; total?: number };
  sourceName?: string;
}
