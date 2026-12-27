/**
 * 0-token academic keyword extractor.
 * Extracts author keywords from PDF front-page text (English & Chinese)
 * and PDF embedded metadata without invoking any LLM.
 */

const MAX_KEYWORDS = 12;
const MAX_KEYWORD_LENGTH = 80;
const MIN_KEYWORD_LENGTH = 2;

// 关键词标题后最多读取四行，避免把后续正文整段带入。
const KEYWORD_BLOCK_RE =
  /(?:(?:^|\n|[。.!?])[ \t]*|[ \t]{2,})(?:author\s+keywords?|key\s*words?|index\s+terms|关键词|关键字)[ \t]*(?:[:：—–-]\s*|\s+(?=[A-Z\u4e00-\u9fff]))([^\n]{1,600}(?:\n[^\n]{1,300}){0,3})/gi;

// 章节名只在行首或有明确标记时终止，避免截断 finite element methods、专业教育等术语。
const STOP_SECTION_RE =
  /(?:^|[;；,，、|•]\s*|\s+)(?:\d+\.?\s*(?:introduction\b|background\b|methods?\b|引言|前言)|(?:series|subject|doi|classification\s+code|tutor|majors?|received|accepted|e-?mail|methods?|background|中图分类号|文献标志码|文献标识码|文章编号|收稿日期|基金项目|作者简介|通讯作者|通信作者|分类号|导师|专业)\s*[:：]|©|\*?\s*corresponding\s+author\b)|^(?:introduction|background|methods?|materials?\s+and\s+methods?|highlights?|graphical\s+abstract|abbreviations?|available\s+online|published\s+online|copyright|article\s+info|article\s+history|引言|前言)(?:$|[:：])/i;

const NOISE_KEYWORD_RE =
  /^(?:https?:\/\/|doi\s*:|10\.\d{4,9}\/|issn\b|isbn\b|vol\.?\s*\d|pp\.?\s*\d|fig\.?\s*\d|table\s*\d|page\s*\d|\d+(?:[.,/-]\d+)*$|et\s+al\.?$|abstract$|introduction$|conclusion$|references$)/i;

function cleanKeywordToken(raw: string): string | undefined {
  let token = String(raw || '')
    .replace(/[\u00a0\u200b\ufeff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  token = token.replace(/^[•·▪▫◦●○◆◇■□\-–—*#"'“‘]+\s*/, '');
  token = token.replace(/[\s.,;；，、。:："'”’]+$/, '').trim();

  const isSingleCjk = /^[\u4e00-\u9fff]$/.test(token);
  if ((!isSingleCjk && token.length < MIN_KEYWORD_LENGTH) || token.length > MAX_KEYWORD_LENGTH) return undefined;
  if (NOISE_KEYWORD_RE.test(token)) return undefined;
  // Reject full prose sentences (too many spaces/words without being a concise term)
  const wordCount = token.split(/\s+/).length;
  if (wordCount > 8) return undefined;
  // Reject stray email/copyright fragments
  if (/@/.test(token) || /©/.test(token)) return undefined;

  return token;
}

function splitKeywordString(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  // Choose delimiter hierarchy: semicolons / Chinese separators / bullets / pipes take precedence over commas
  // so terms like "RNA, Circular" or "Boron, deficiency" aren't over-split when semicolons are used.
  let parts: string[];
  if (/[;；·•|]/.test(trimmed)) {
    parts = trimmed.split(/[;；·•|]+/);
  } else if (/[、，,]/.test(trimmed)) {
    parts = trimmed.split(/[、，,]+/);
  } else if (/\s{2,}/.test(trimmed)) {
    parts = trimmed.split(/\s{2,}/);
  } else {
    parts = [trimmed];
  }

  const out: string[] = [];
  for (const part of parts) {
    const cleaned = cleanKeywordToken(part);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

/**
 * Extract author keywords from PDF front-page text (0-token).
 */
export function extractKeywordsFromText(text: string | undefined | null): string[] {
  if (!text || typeof text !== 'string') return [];

  // Search within the first ~10,000 chars (covers front page + abstract/keywords page)
  const sample = text.slice(0, 10000).replace(/\r\n?/g, '\n');
  const candidates: string[] = [];

  KEYWORD_BLOCK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = KEYWORD_BLOCK_RE.exec(sample)) !== null) {
    const lines: string[] = [];
    for (const raw of match[1].split('\n')) {
      const line = raw.trim();
      const stop = line.search(STOP_SECTION_RE);
      const part = (stop < 0 ? line : line.slice(0, stop)).trim();
      if (!part) break;
      const prev = lines[lines.length - 1];
      if (prev && (/[.。!?]$/.test(prev) ||
          (!/[;；,，、·•|]$/.test(prev) && !/[;；,，、·•|]/.test(part)))) break;
      lines.push(part);
      if (stop >= 0) break;
    }
    const body = lines.join(' ').replace(/\.\s+[A-Z][a-z]+\s+[a-z]+.*$/, '');
    const parsed = splitKeywordString(body);
    if (parsed.length >= 2 || (parsed.length === 1 && parsed[0].length <= 40)) {
      candidates.push(...parsed);
      // Once we get a solid author keywords block (>= 2 terms), prefer it over later body mentions
      if (parsed.length >= 2) break;
    }
  }

  return mergePaperKeywords(candidates);
}

/**
 * Extract keywords from PDF embedded metadata `info.Keywords` (0-token).
 */
export function extractKeywordsFromPdfMetadata(raw: string | undefined | null): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const stripped = raw.replace(/^(?:keywords?|关键词)\s*[:：]\s*/i, '').trim();
  if (!stripped) return [];
  return mergePaperKeywords(splitKeywordString(stripped));
}

export function extractKeywordsFromOpenAlex(rawKeywords: unknown): string[] {
  if (!Array.isArray(rawKeywords)) return [];
  const names = rawKeywords
    .filter(k => typeof k?.display_name === 'string' && k.display_name.trim())
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
    .map(k => k.display_name.trim());
  return mergePaperKeywords(names);
}

/**
 * Merge multiple keyword sources in priority order, deduplicating case-insensitively
 * while preserving the original casing of the highest-priority occurrence.
 */
export function mergePaperKeywords(...lists: Array<ReadonlyArray<string> | undefined | null>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const cleaned = cleanKeywordToken(raw);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(cleaned);
      if (result.length >= MAX_KEYWORDS) return result;
    }
  }

  return result;
}
