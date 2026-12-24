import type { GlossaryEntry } from '../../types/models';
import {
  getTargetLanguageDefinition,
  glossaryMatchesTargetLanguage,
  normalizeTargetLanguage,
  type TargetLanguage
} from './targetLanguages';

/** 默认整页翻译 System Prompt 的动态模板（{{targetLanguage}} 在渲染时按目标语言替换） */
export const TRANSLATION_SYSTEM_PROMPT_TEMPLATE =
  '你是一个学术论文翻译专家。请将以下英文学术句子翻译成{{targetLanguage}}，保持专业术语准确，语言简洁流畅。只输出翻译结果，不要解释。';

/** 历史默认中文翻译 Prompt：用于精确识别用户未改动/旧版本写入的设置 */
export const DEFAULT_TRANSLATION_SYSTEM_PROMPT =
  '你是一个学术论文翻译专家。请将以下英文学术句子翻译成中文，保持专业术语准确，语言简洁流畅。只输出翻译结果，不要解释。';

/** 划词 AI 释义的动态 System Prompt 模板（{{targetLanguage}} 在渲染时按目标语言替换） */
export const AI_EXPLAIN_SYSTEM_PROMPT_TEMPLATE = [
  '你是一个资深的学术论文导师。用户会给你一段英文学术文本（单词、缩写、术语或句子），请按下面格式用{{targetLanguage}}回答，不要使用 Markdown 标记：',
  '译文：<对原文的准确{{targetLanguage}}翻译；若原文是单词或缩写，写出全称与对应{{targetLanguage}}>',
  '解释：<简明解释它在论文中的含义、背景与常见用法，不超过100字；不要复述译文>',
  '只输出这两部分，且必须以“译文：”和“解释：”开头。'
].join('\n');

/** AI 释义（zh-CN 默认）：先给译文，再给解释。输出格式固定，便于前端分栏展示 */
export const AI_EXPLAIN_SYSTEM_PROMPT = renderPromptTemplate(
  AI_EXPLAIN_SYSTEM_PROMPT_TEMPLATE,
  'zh-CN'
);

function targetLanguagePromptPhrase(lang: TargetLanguage): string {
  const normalized = normalizeTargetLanguage(lang);
  if (normalized === 'zh-CN') return '中文';
  const def = getTargetLanguageDefinition(normalized);
  if (def.label === def.llmDescription) return def.label;
  return `${def.label}（${def.llmDescription}）`;
}

/** 渲染含 {{targetLanguage}} 的 Prompt 模板（未知目标语言按 zh-CN 处理） */
export function renderPromptTemplate(template: string, targetLanguage: TargetLanguage = 'zh-CN'): string {
  const phrase = targetLanguagePromptPhrase(targetLanguage);
  return template
    .split('{{targetLanguage}}').join(phrase)
    .split('{{target_language}}').join(phrase);
}

/** 按目标语言生成默认翻译 system prompt；zh-CN 保持原有指令体验，en 不假设源文为英文 */
export function buildDefaultTranslationPrompt(targetLanguage: TargetLanguage = 'zh-CN'): string {
  const lang = normalizeTargetLanguage(targetLanguage);
  if (lang === 'zh-CN') return DEFAULT_TRANSLATION_SYSTEM_PROMPT;
  if (lang === 'en') {
    return renderPromptTemplate(
      '你是一个学术论文翻译专家。请将以下学术句子翻译成{{targetLanguage}}，保持专业术语准确，语言简洁流畅。只输出翻译结果，不要解释。',
      lang
    );
  }
  return renderPromptTemplate(TRANSLATION_SYSTEM_PROMPT_TEMPLATE, lang);
}

/**
 * 解析最终使用的翻译 system prompt：
 * - 空值、旧默认中文 prompt 或默认模板：按目标语言生成默认指令
 * - 自定义 prompt / profile prompt：替换 {{targetLanguage}} 与旧 {{target_language}} 并在末尾追加明确的目标语言指令
 */
export function resolveTranslationSystemPrompt(
  rawPrompt: unknown,
  targetLanguage: TargetLanguage = 'zh-CN'
): string {
  const lang = normalizeTargetLanguage(targetLanguage);
  const trimmed = typeof rawPrompt === 'string' ? rawPrompt.trim() : '';
  if (
    !trimmed ||
    trimmed === DEFAULT_TRANSLATION_SYSTEM_PROMPT ||
    trimmed === TRANSLATION_SYSTEM_PROMPT_TEMPLATE
  ) {
    return buildDefaultTranslationPrompt(lang);
  }
  const def = getTargetLanguageDefinition(lang);
  const replaced = trimmed
    .split('{{targetLanguage}}').join(def.llmDescription)
    .split('{{target_language}}').join(def.llmDescription);
  return `${replaced}\n\n请将内容翻译为${def.llmDescription}（${def.label}），只输出翻译结果，不要解释。`;
}

/**
 * AI 释义的 system prompt，附带命中的术语表（由调用方按当前目标语言过滤后传入，
 * 此处再按目标语言兜底过滤，防止混译）。
 */
export function buildExplainSystemPrompt(
  glossary?: GlossaryEntry[],
  targetLanguage: TargetLanguage = 'zh-CN'
): string {
  const lang = normalizeTargetLanguage(targetLanguage);
  const localizedGlossary = (glossary ?? []).filter((entry) =>
    glossaryMatchesTargetLanguage(entry.targetLang, lang)
  );
  const base = lang === 'zh-CN'
    ? AI_EXPLAIN_SYSTEM_PROMPT
    : renderPromptTemplate(AI_EXPLAIN_SYSTEM_PROMPT_TEMPLATE, lang) +
      '\n译文与解释正文均使用目标语言。';
  return base + buildGlossaryPrompt(localizedGlossary);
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
