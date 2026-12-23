import type { GlossaryEntry } from '../../types/models';
import {
  getTargetLanguageDefinition,
  normalizeTargetLanguage,
  type TargetLanguage
} from './targetLanguages';

export const DEFAULT_TRANSLATION_SYSTEM_PROMPT =
  '你是一个学术论文翻译专家。请将以下英文学术句子翻译成中文，保持专业术语准确，语言简洁流畅。只输出翻译结果，不要解释。';

/** 按目标语言生成默认翻译 system prompt；zh-CN 保持原有指令体验 */
export function buildDefaultTranslationPrompt(targetLanguage: TargetLanguage = 'zh-CN'): string {
  const lang = normalizeTargetLanguage(targetLanguage);
  if (lang === 'zh-CN') return DEFAULT_TRANSLATION_SYSTEM_PROMPT;
  const def = getTargetLanguageDefinition(lang);
  return `你是一个学术论文翻译专家。请将以下英文学术句子翻译成${def.label}（${def.llmDescription}），保持专业术语准确，语言简洁流畅。只输出翻译结果，不要解释。`;
}

/**
 * 解析最终使用的翻译 system prompt：
 * - 空值或精确等于旧默认中文 prompt：按目标语言生成默认指令
 * - 自定义 prompt / profile prompt：替换 {{target_language}} 并在末尾追加明确的目标语言指令
 */
export function resolveTranslationSystemPrompt(
  rawPrompt: unknown,
  targetLanguage: TargetLanguage = 'zh-CN'
): string {
  const lang = normalizeTargetLanguage(targetLanguage);
  const trimmed = typeof rawPrompt === 'string' ? rawPrompt.trim() : '';
  if (!trimmed || trimmed === DEFAULT_TRANSLATION_SYSTEM_PROMPT) {
    return buildDefaultTranslationPrompt(lang);
  }
  const def = getTargetLanguageDefinition(lang);
  const withPlaceholder = trimmed.split('{{target_language}}').join(def.llmDescription);
  return `${withPlaceholder}\n\n请将内容翻译为${def.llmDescription}（${def.label}），只输出翻译结果，不要解释。`;
}

/** AI 释义：先给译文，再给解释。输出格式固定，便于前端分栏展示 */
export const AI_EXPLAIN_SYSTEM_PROMPT = [
  '你是一个资深的学术论文导师。用户会给你一段英文学术文本（单词、缩写、术语或句子），请按下面格式用中文回答，不要使用 Markdown 标记：',
  '译文：<对原文的准确中文翻译；若原文是单词或缩写，写出全称与对应中文>',
  '解释：<简明解释它在论文中的含义、背景与常见用法，不超过100字；不要复述译文>',
  '只输出这两部分，且必须以“译文：”和“解释：”开头。'
].join('\n');

/**
 * AI 释义的 system prompt，附带命中的术语表，保证与整页翻译用词一致。
 * 第一版术语表仅对 zh-CN 注入；其他目标语言仅要求译文与解释正文使用选定语言。
 */
export function buildExplainSystemPrompt(
  glossary?: GlossaryEntry[],
  targetLanguage: TargetLanguage = 'zh-CN'
): string {
  const lang = normalizeTargetLanguage(targetLanguage);
  if (lang === 'zh-CN') {
    return AI_EXPLAIN_SYSTEM_PROMPT + buildGlossaryPrompt(glossary);
  }
  const def = getTargetLanguageDefinition(lang);
  const prompt = [
    `你是一个资深的学术论文导师。用户会给你一段英文学术文本（单词、缩写、术语或句子），请按下面格式用${def.llmDescription}（${def.label}）回答，不要使用 Markdown 标记：`,
    '译文：<对原文的准确翻译；若原文是单词或缩写，写出全称与对应译文>',
    '解释：<简明解释它在论文中的含义、背景与常见用法，不超过100字；不要复述译文>',
    '只输出这两部分，且必须以“译文：”和“解释：”开头。译文与解释正文均使用目标语言。'
  ].join('\n');
  return prompt;
}

export interface ParsedExplain {
  translation?: string;
  explanation?: string;
}

/**
 * 解析 AI 释义输出。兼容中英文标签（译文/解释、Translation/Explanation）、
 * 中英文冒号与多行内容；模型未遵循格式时整段作为解释返回，不丢内容（原文回退）。
 */
export function parseExplainOutput(raw: string): ParsedExplain {
  const text = raw.trim();
  if (!text) return {};
  const match = text.match(
    /(?:^|\n)\s*(?:译文|Translation)\s*[:：]\s*([\s\S]*?)(?:\r?\n\s*(?:解释|Explanation)\s*[:：]\s*([\s\S]*))?\s*$/i
  );
  if (!match) return { explanation: text };
  const translation = match[1].trim();
  const explanation = match[2]?.trim();
  if (!translation && !explanation) return { explanation: text };
  return {
    translation: translation || undefined,
    explanation: explanation || undefined
  };
}

/** 把术语表拼成追加在 system prompt 末尾的约束文本 */
export function buildGlossaryPrompt(glossary?: GlossaryEntry[]): string {
  if (!glossary || glossary.length === 0) return '';
  return '\n\n在翻译时，请严格遵守以下学术专有名词/术语对照表：\n' +
    glossary.map(g => `- ${g.source} -> ${g.target}`).join('\n');
}
