// Pure text processing for the translation tab (no React / DOM dependency; unit-tested in tests/textProcessing.test.ts)

import { convertSupTagsToUnicode } from '../../utils/academicHelper';

export type ParagraphRole = 'title' | 'heading' | 'body' | 'small';

const HEADING_RE = /^(?:abstract|introduction|background|methods|materials?\s+and\s+methods?|methodology|results|discussion|conclusion|conclusions|references|acknowledgments?|summary|keywords?|key\s+words|related\s+work|literature\s+review|objectives?|purpose|aims?|scope|table\s+of\s+contents|appendix|supplementary|figure\s+\d|table\s+\d|fig\.\s+\d)/i;

export function protectMathAndCitations(text: string): {
  protectedText: string;
  maths: string[];
  citations: string[];
} {
  const maths: string[] = [];
  const citations: string[] = [];
  
  let protectedText = convertSupTagsToUnicode(text);

  protectedText = protectedText.replace(/\$\$(.+?)\$\$/gs, (match) => {
    maths.push(match);
    return `[[CZDISPLAYMATH_${maths.length - 1}]]`;
  });

  protectedText = protectedText.replace(/\$([^$\n]+?)\$/g, (match) => {
    maths.push(match);
    return `[[CZINLINEMATH_${maths.length - 1}]]`;
  });

  // 1. Bracket citations: [1], [1-3]
  protectedText = protectedText.replace(/\[\d+(?:\s*[-–,]\s*\d+)*\]/g, (match) => {
    citations.push(match);
    return `[[CZCITATION_${citations.length - 1}]]`;
  });

  // 2. Superscript citations: ¹, ¹⁻³
  protectedText = protectedText.replace(/(?<!\d)([⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:\s*[,⁻–-]\s*[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)(?!\d)/g, (match) => {
    citations.push(match);
    return `[[CZCITATION_${citations.length - 1}]]`;
  });

  return { protectedText, maths, citations };
}

export function restoreMathAndCitations(
  translatedText: string,
  maths: string[],
  citations: string[]
): string {
  let restored = translatedText;

  restored = restored.replace(/\[\[CZDISPLAYMATH_(\d+)\]\]/g, (match, idxStr) => {
    const idx = parseInt(idxStr, 10);
    return maths[idx] !== undefined ? maths[idx] : match;
  });

  restored = restored.replace(/\[\[CZINLINEMATH_(\d+)\]\]/g, (match, idxStr) => {
    const idx = parseInt(idxStr, 10);
    return maths[idx] !== undefined ? maths[idx] : match;
  });

  restored = restored.replace(/\[\[CZCITATION_(\d+)\]\]/g, (match, idxStr) => {
    const idx = parseInt(idxStr, 10);
    return citations[idx] !== undefined ? citations[idx] : match;
  });

  return restored;
}

export function restoreMathAndCitationsFallback(
  translatedText: string,
  originalText: string
): string {
  const { maths, citations } = protectMathAndCitations(originalText);
  return restoreMathAndCitations(translatedText, maths, citations);
}


export function mapHtmlToPlain(html: string): { plainText: string; mapIdx: number[] } {
  let plain = '';
  const mapIdx: number[] = [];
  
  let i = 0;
  while (i < html.length) {
    if (html[i] === '<') {
      const closeIdx = html.indexOf('>', i);
      if (closeIdx !== -1) {
        i = closeIdx + 1;
        continue;
      }
    }
    mapIdx.push(i);
    plain += html[i];
    i++;
  }
  mapIdx.push(i);
  return { plainText: plain, mapIdx };
}


export function mergeSplitDoi(text: string): string {
  const splitDoiRegex = /\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]*)\s+([-._;()/:A-Z0-9]+)/gi;
  let prevText = text;
  while (true) {
    const nextText = prevText.replace(splitDoiRegex, (match, g1, g2) => {
      const endsWithConnector = /[/.\-_]$/.test(g1);
      const startsWithConnector = /^[/.\-_]/.test(g2);
      if (endsWithConnector || startsWithConnector) {
        return g1 + g2;
      }
      return match;
    });
    if (nextText === prevText) break;
    prevText = nextText;
  }
  return prevText;
}

export function mergeSplitUrl(text: string): string {
  const splitUrlRegex = /\b(https?:\/\/[^\s()<>]+)\s+([^\s()<>]+)/gi;
  let prevText = text;
  while (true) {
    const nextText = prevText.replace(splitUrlRegex, (match, g1, g2) => {
      const endsWithConnector = /[/.\-_=?&]$/.test(g1);
      const startsWithConnector = /^[/.\-_=?&]/.test(g2);
      if (endsWithConnector || startsWithConnector) {
        return g1 + g2;
      }
      return match;
    });
    if (nextText === prevText) break;
    prevText = nextText;
  }
  return prevText;
}

export function preprocessLinks(text: string): string {
  if (!text) return '';
  return mergeSplitUrl(mergeSplitDoi(text));
}


export function protectTextWithPlaceholders(text: string): string {
  if (!text) return '';

  const preprocessed = convertSupTagsToUnicode(preprocessLinks(text));
  const { plainText, mapIdx } = mapHtmlToPlain(preprocessed);

  // Appended Group 11 for unicode superscript citations
  const unionRegexWithoutHtml = /\[(\d+(?:\s*[-–,]\s*\d+)*)\]|\[((?:Figure|Fig\.|Table)\s*(?:S\d+|s\d+|\d+)(?:\s*[a-zA-Z])?)\]|\b((?:Figure|Fig\.|Table)\s*(?:S\d+|s\d+|\d+)(?:\s*[a-zA-Z])?)\b|\b([A-Z][a-zA-Z\u00C0-\u017F-]+)(?:\s+et\s+al\.|\s+等|\s+and\s+[A-Z][a-zA-Z\u00C0-\u017F-]+)?\s*\((18\d{2}|19\d{2}|20\d{2})([a-z])?\)|(\(((?:[A-Z][a-zA-Z\u00C0-\u017F-]+(?:\s+et\s+al\.|\s+等|\s+and\s+[A-Z][a-zA-Z\u00C0-\u017F-]+)?,\s*\d{4}[a-z]?(?:\s*;|，|;|,)?\s*)+)\))|\b(https?:\/\/[^\s()<>]+[^\s()<>.,;:!?"'])\b|\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b|(?<!\d)([⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:\s*[,⁻–-]\s*[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)(?!\d)/gi;

  const citations: Array<{
    type: 'CZNUM' | 'CZFIG' | 'CZNAR' | 'CZPAR' | 'CZURL' | 'CZDOI' | 'CZSUP';
    taggedStart: number;
    taggedEnd: number;
  }> = [];

  let match;
  unionRegexWithoutHtml.lastIndex = 0;
  while ((match = unionRegexWithoutHtml.exec(plainText)) !== null) {
    const plainStart = match.index;
    const plainEnd = unionRegexWithoutHtml.lastIndex;
    const taggedStart = mapIdx[plainStart];
    const taggedEnd = mapIdx[plainEnd];
    
    let type: 'CZNUM' | 'CZFIG' | 'CZNAR' | 'CZPAR' | 'CZURL' | 'CZDOI' | 'CZSUP';
    if (match[1]) type = 'CZNUM';
    else if (match[2] || match[3]) type = 'CZFIG';
    else if (match[4]) type = 'CZNAR';
    else if (match[7]) type = 'CZPAR';
    else if (match[9]) type = 'CZURL';
    else if (match[10]) type = 'CZDOI';
    else if (match[11]) type = 'CZSUP';
    else continue;

    citations.push({ type, taggedStart, taggedEnd });
  }

  const htmlTags: Array<{ taggedStart: number; taggedEnd: number; tag: string }> = [];
  const htmlTagRegex = /<(i|sup|sub)>([\s\S]*?)<\/\1>/gi;
  let htmlMatch;
  while ((htmlMatch = htmlTagRegex.exec(preprocessed)) !== null) {
    const taggedStart = htmlMatch.index;
    const taggedEnd = htmlTagRegex.lastIndex;
    
    const isInsideCitation = citations.some(c => taggedStart >= c.taggedStart && taggedEnd <= c.taggedEnd);
    if (!isInsideCitation) {
      htmlTags.push({
        taggedStart,
        taggedEnd,
        tag: htmlMatch[1]
      });
    }
  }

  const allMatches: Array<{
    type: 'CZNUM' | 'CZFIG' | 'CZNAR' | 'CZPAR' | 'CZHTML' | 'CZURL' | 'CZDOI' | 'CZSUP';
    taggedStart: number;
    taggedEnd: number;
  }> = [];

  for (const c of citations) {
    allMatches.push({ type: c.type, taggedStart: c.taggedStart, taggedEnd: c.taggedEnd });
  }
  for (const h of htmlTags) {
    allMatches.push({ type: 'CZHTML', taggedStart: h.taggedStart, taggedEnd: h.taggedEnd });
  }

  allMatches.sort((a, b) => a.taggedStart - b.taggedStart);

  let result = '';
  let lastIdx = 0;
  
  let refIndex = 0;
  let figIndex = 0;
  let narIndex = 0;
  let parIndex = 0;
  let htmlIndex = 0;
  let urlIndex = 0;
  let doiIndex = 0;
  let supIndex = 0;

  for (const m of allMatches) {
    result += preprocessed.substring(lastIdx, m.taggedStart);
    if (m.type === 'CZNUM') {
      result += `[[CZNUM_${refIndex++}]]`;
    } else if (m.type === 'CZSUP') {
      result += `[[CZSUP_${supIndex++}]]`;
    } else if (m.type === 'CZFIG') {
      result += `[[CZFIG_${figIndex++}]]`;
    } else if (m.type === 'CZNAR') {
      result += `[[CZNAR_${narIndex++}]]`;
    } else if (m.type === 'CZPAR') {
      result += `[[CZPAR_${parIndex++}]]`;
    } else if (m.type === 'CZHTML') {
      result += `[[CZHTML_${htmlIndex++}]]`;
    } else if (m.type === 'CZURL') {
      result += `[[CZURL_${urlIndex++}]]`;
    } else if (m.type === 'CZDOI') {
      result += `[[CZDOI_${doiIndex++}]]`;
    }
    lastIdx = m.taggedEnd;
  }
  result += preprocessed.substring(lastIdx);
  return result;
}


export function splitTableCells(text: string): string[] {
  const normalized = text.replace(/\u00a0/g, ' ').trim();
  if (!normalized) return [];

  const tabCells = normalized.split('\t').map(cell => cell.trim()).filter(Boolean);
  if (tabCells.length > 1) return tabCells;

  const multiSpaceCells = normalized.split(/\s{2,}/).map(cell => cell.trim()).filter(Boolean);
  if (multiSpaceCells.length > 1) return multiSpaceCells;

  return [normalized];
}

export function classifyParagraphs(
  paragraphs: Array<{
    text: string;
    fontSize?: number;
    blockType?: string;
    skipped?: boolean;
    lineMarker?: string;
  }>
): ParagraphRole[] {
  const withFont = paragraphs.filter(
    (p): p is { text: string; fontSize: number; blockType?: string; skipped?: boolean; lineMarker?: string } =>
      p.fontSize !== undefined && p.fontSize > 0
  );

  if (withFont.length === 0) {
    return paragraphs.map(() => 'body');
  }

  const NON_BODY_BASELINE_TYPES = new Set([
    'figure-caption',
    'table',
    'reference',
    'authors',
    'header',
    'footer',
  ]);
  const visible = withFont.filter(p => !p.skipped && !p.lineMarker);
  const bodyVisible = visible.filter(p => !p.blockType || !NON_BODY_BASELINE_TYPES.has(p.blockType));
  const pool = bodyVisible.length > 0 ? bodyVisible : visible.length > 0 ? visible : withFont;

  const cleanLengths = pool.map(p => p.text.replace(/<[^>]+>/g, '').trim().length);
  const useWeighted = cleanLengths.some(len => len >= 25);

  let median: number;
  if (useWeighted) {
    const entries = pool
      .map((p, idx) => ({
        fontSize: p.fontSize,
        weight: Math.max(1, Math.min(1000, cleanLengths[idx])),
      }))
      .sort((a, b) => a.fontSize - b.fontSize);
    const totalWeight = entries.reduce((sum, e) => sum + e.weight, 0);
    const target = totalWeight / 2;
    let acc = 0;
    median = entries[entries.length - 1].fontSize;
    for (const entry of entries) {
      acc += entry.weight;
      if (acc >= target) {
        median = entry.fontSize;
        break;
      }
    }
  } else {
    const sorted = pool.map(p => p.fontSize).sort((a, b) => a - b);
    median = sorted[Math.floor(sorted.length / 2)];
  }

  return paragraphs.map(para => {
    // Use blockType from textLayer when available
    if (para.blockType === 'title') return 'title';
    if (para.blockType === 'heading') return 'heading';
    if (para.blockType === 'authors' || para.blockType === 'table'
        || para.blockType === 'figure-caption' || para.blockType === 'reference') return 'small';

    // Fall back to font-size heuristic for body/unknown
    const fs = para.fontSize;
    if (!fs) return 'body';

    const ratio = fs / median;
    const text = para.text.trim();
    const cleanText = text.replace(/<[^>]+>/g, '').trim();
    const sentenceEndCount = (cleanText.match(/[.!?。！？](?=\s|$)/g) || []).length;
    const looksLikeBodyProse = cleanText.length >= 180 || sentenceEndCount >= 2;

    if (ratio >= 1.5 && !looksLikeBodyProse) return 'title';
    if (ratio >= 1.15 && cleanText.length < 80) return 'heading';
    if (HEADING_RE.test(cleanText) && cleanText.length < 60) return 'heading';
    if (ratio < 0.85) return 'small';
    return 'body';
  });
}

export function normalizeHighlightWhitespace(str: string): string {
  return str.replace(/\s+/g, ' ').trim();
}

/**
 * 计算一条高亮记录（可能落在单句内，也可能跨越多句）在当前句子纯文本中应当高亮的片段。
 * 返回 null 表示当前句子未命中该高亮。
 */
export function resolveHighlightSegmentText(segmentPlain: string, highlightText: string): string | null {
  const seg = normalizeHighlightWhitespace(segmentPlain);
  const hl = normalizeHighlightWhitespace(highlightText);
  if (!seg || !hl) return null;

  // 1. 单句内完整包含高亮文本
  if (seg.includes(hl)) {
    return hl;
  }

  // 2. 跨句高亮：当前整句被包含在用户选区内
  if (hl.length > seg.length && hl.includes(seg)) {
    return seg;
  }

  // 3. 跨句高亮起始句：当前句尾部 == 高亮开头（要求至少 3 个字符，防止单字母误匹配）
  const maxOverlap = Math.min(seg.length, hl.length);
  for (let len = maxOverlap; len >= 3; len--) {
    const suffix = seg.slice(seg.length - len);
    if (hl.startsWith(suffix)) {
      return suffix;
    }
  }

  // 4. 跨句高亮结束句：当前句头部 == 高亮结尾
  for (let len = maxOverlap; len >= 3; len--) {
    const prefix = seg.slice(0, len);
    if (hl.endsWith(prefix)) {
      return prefix;
    }
  }

  return null;
}

export interface HighlightLayerInput {
  id: string;
  matchText: string;
  hasNote: boolean;
  isTemp?: boolean;
}

export interface HighlightSlice {
  text: string;
  highlightId: string | null;
  isLastOccurrenceOfId: boolean;
}

function escapeRegExpForLayer(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildTagInsensitiveHighlightRegex(hlText: string): RegExp {
  const words = hlText.trim().split(/\s+/);
  const wordPatterns = words.map((w) =>
    [...w].map((char) => escapeRegExpForLayer(char)).join('(?:<[^>]+>)*')
  );
  return new RegExp(wordPatterns.join('\\s*(?:<[^>]+>)*\\s*'), 'gi');
}

/**
 * 将一段可能包含多个重叠高亮（例如整段纯划线 + 局部词写想法）的文本拆分为互不重叠的渲染切片：
 * - 优先级：有想法（hasNote） > 纯划线 > 临时 AI 解释；同级别下更短/更精确的选区优先于整段长划线。
 * - 自动避开 HTML 标签内部边界，确保不破坏 <sup>/<i> 等标签。
 */
export function splitTextByHighlightLayers(
  text: string,
  layers: readonly HighlightLayerInput[]
): HighlightSlice[] {
  if (!text || layers.length === 0) {
    return text ? [{ text, highlightId: null, isLastOccurrenceOfId: false }] : [];
  }

  type Span = { start: number; end: number; layer: HighlightLayerInput; priority: number };
  const spans: Span[] = [];

  for (const layer of layers) {
    if (!layer.matchText.trim()) continue;
    const regex = buildTagInsensitiveHighlightRegex(layer.matchText);
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      if (m[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      const basePriority = layer.isTemp ? 0 : layer.hasNote ? 2000 : 1000;
      // 同级别下，更短更精确的选区得分更高，避免整段划线吞掉局部词
      const specificity = Math.max(0, 500 - Math.min(500, layer.matchText.length));
      spans.push({
        start: m.index,
        end: m.index + m[0].length,
        layer,
        priority: basePriority + specificity
      });
    }
  }

  if (spans.length === 0) {
    return [{ text, highlightId: null, isLastOccurrenceOfId: false }];
  }

  // 记录所有 HTML 标签区间，避免切点落进标签内部
  const tagRanges: Array<[number, number]> = [];
  const tagRe = /<[^>]+>/g;
  let tm: RegExpExecArray | null;
  while ((tm = tagRe.exec(text)) !== null) {
    tagRanges.push([tm.index, tm.index + tm[0].length]);
  }
  const isInsideTag = (pos: number): boolean =>
    tagRanges.some(([s, e]) => pos > s && pos < e);

  const pointSet = new Set<number>([0, text.length]);
  for (const sp of spans) {
    if (!isInsideTag(sp.start)) pointSet.add(sp.start);
    if (!isInsideTag(sp.end)) pointSet.add(sp.end);
  }
  const points = [...pointSet].sort((a, b) => a - b);

  const rawSlices: Array<{ text: string; highlightId: string | null }> = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    if (start >= end) continue;
    const sliceText = text.slice(start, end);
    let winner: Span | undefined;
    for (const sp of spans) {
      if (sp.start <= start && sp.end >= end) {
        if (!winner || sp.priority >= winner.priority) {
          winner = sp;
        }
      }
    }
    const id = winner ? winner.layer.id : null;
    const prev = rawSlices[rawSlices.length - 1];
    if (prev && prev.highlightId === id) {
      prev.text += sliceText;
    } else {
      rawSlices.push({ text: sliceText, highlightId: id });
    }
  }

  // 平衡跨切片的成对内联格式标签（<i>/<sup>/<sub>），防止每个切片独立渲染时裸露原始 HTML 标签
  const openTagStack: string[] = [];
  const inlineTagTokenRe = /<(\/?)(i|sup|sub)>/gi;
  const balancedSlices = rawSlices.map((sl) => {
    const prefix = openTagStack.map((tag) => `<${tag}>`).join('');
    inlineTagTokenRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = inlineTagTokenRe.exec(sl.text)) !== null) {
      const isClosing = m[1] === '/';
      const tagName = m[2].toLowerCase();
      if (!isClosing) {
        openTagStack.push(tagName);
      } else {
        const idx = openTagStack.lastIndexOf(tagName);
        if (idx !== -1) openTagStack.splice(idx, 1);
      }
    }
    const suffix = [...openTagStack].reverse().map((tag) => `</${tag}>`).join('');
    return {
      text: `${prefix}${sl.text}${suffix}`,
      highlightId: sl.highlightId
    };
  });

  const lastIndexById = new Map<string, number>();
  balancedSlices.forEach((sl, idx) => {
    if (sl.highlightId) lastIndexById.set(sl.highlightId, idx);
  });

  return balancedSlices.map((sl, idx) => ({
    text: sl.text,
    highlightId: sl.highlightId,
    isLastOccurrenceOfId: Boolean(sl.highlightId && lastIndexById.get(sl.highlightId) === idx)
  }));
}
