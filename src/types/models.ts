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
  color: 'yellow' | 'green' | 'blue' | 'purple';
  note?: string;
  createdAt: number;
}