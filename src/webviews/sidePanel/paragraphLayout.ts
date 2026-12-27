// Paragraph model, role styles and block grouping for the translation tab (pure; unit-tested in tests/paragraphLayout.test.ts)

import type { ParagraphRole } from './textProcessing';
import type { TableCitationHotspot } from '../pdfViewer/tableRegions';
import type { TargetLanguage } from '../../services/engines/targetLanguages';

export interface AnnotatedPara {
  id: string;
  text: string;
  section?: 'header' | 'left' | 'right' | 'footer' | 'full';
  columnIndex?: number;
  sentences?: Array<{ id: string; text: string }>;
  fontSize?: number;
  height?: number;
  bold?: boolean;
  blockType?: string;
  skipped?: boolean;
  skipReason?: string;
  lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image' | 'formula-image';
  ruleX1?: number;
  ruleX2?: number;
  imageDataUrl?: string;
  imageAlt?: string;
  citationHotspots?: TableCitationHotspot[];
  role: ParagraphRole;
}

// ── Role-based style maps ──

const EN_STYLES: Record<ParagraphRole, string> = {
  title: 'font-serif text-[16px] font-bold text-center leading-[1.4] tracking-wide',
  heading: 'font-serif text-[12px] font-bold leading-[1.5]',
  body: 'font-serif text-[11px] leading-[1.65] text-justify',
  small: 'font-serif text-[9.5px] leading-[1.5] text-secondary-foreground/80',
};

const ZH_STYLES: Record<ParagraphRole, string> = {
  title: 'font-zhSerif text-[18px] font-bold text-center leading-[1.6] tracking-wider',
  heading: 'font-zhSerif text-[15px] font-bold leading-[1.7]',
  body: 'font-zhSerif text-[14px] font-medium leading-[2.0] tracking-wide text-justify',
  small: 'font-zhSerif text-[12px] leading-[1.7]',
};

// 双语对照：原文与译文保持一致的左对齐（避免原文居中/译文缩进竖线的跳跃感），
// 正体柔和浅灰英文与主阅读色中文拉开层级，消除长段斜体带来的视觉疲劳。
const BI_EN_STYLES: Record<ParagraphRole, string> = {
  title: 'font-serif text-[12.5px] font-bold text-left leading-[1.45] text-secondary-foreground/80',
  heading: 'font-serif text-[12px] font-bold text-left leading-[1.45] text-secondary-foreground/80',
  body: 'font-serif text-[11.5px] text-left leading-[1.55] text-secondary-foreground/80',
  small: 'font-serif text-[11px] text-left leading-[1.45] text-secondary-foreground/65',
};

const BI_ZH_STYLES: Record<ParagraphRole, string> = {
  title: 'font-zhSerif text-[15px] font-bold text-left leading-[1.6] tracking-wide text-foreground',
  heading: 'font-zhSerif text-[14px] font-bold text-left leading-[1.7] tracking-wide text-foreground',
  body: 'font-zhSerif text-[14px] leading-[1.9] font-medium tracking-wide text-left text-foreground',
  small: 'font-zhSerif text-[12px] leading-[1.7] text-left text-secondary-foreground',
};

// 双语块内垂直间距收紧，避免段落之间留白过多
const BI_SPACING: Record<ParagraphRole, string> = {
  title: 'mb-1.5',
  heading: 'mb-1',
  body: 'mb-1',
  small: 'mb-0.5',
};

const PARA_SPACING: Record<ParagraphRole, string> = {
  title: 'mb-5',
  heading: 'mb-3 mt-4 para-heading',
  body: 'mb-3',
  small: 'mb-2',
};

const ZH_INDENT: Record<ParagraphRole, string> = {
  title: '',
  heading: '',
  body: 'indent-8',
  small: '',
};

const EN_INDENT: Record<ParagraphRole, string> = {
  title: '',
  heading: '',
  body: 'indent-4',
  small: '',
};

export function isHeadingContinuation(prev: AnnotatedPara | undefined, cur: AnnotatedPara): boolean {
  if (!prev) return false;
  if (cur.role !== 'heading') return false;
  if (cur.skipped) return false;

  const prevIsHeadingLike = prev.role === 'heading' || prev.blockType === 'heading';
  if (!prevIsHeadingLike) return false;

  const prevText = prev.text.trim();
  const curText = cur.text.trim();
  if (!prevText || !curText) return false;
  if (/[.!?;:。！？；：]$/.test(prevText)) return false;

  if (/^[a-z0-9(]/.test(curText)) return true;
  if (/^(and|or|of|for|to|in|on|with|without|between|by)\b/i.test(curText)) return true;
  if (curText.length <= 42) return true;
  return false;
}

export interface TranslatableParagraphLike {
  id: string;
  text: string;
  skipped?: boolean;
  lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image' | 'formula-image';
}

/**
 * 当前页可翻译段落中尚未有非空译文的段落列表。
 * 与整页翻译的段落筛选口径一致：跳过 skipped、horizontal-rule 与空白段落。
 * 译文缺失、空字符串或纯空白都视为未翻译。
 */
export function findMissingTranslatableParagraphs<T extends TranslatableParagraphLike>(
  paragraphs: readonly T[],
  translations: Record<string, string> | undefined | null
): T[] {
  return paragraphs.filter(
    (para) =>
      !para.skipped &&
      para.lineMarker !== 'horizontal-rule' &&
      !!para.text.trim() &&
      !translations?.[para.id]?.trim()
  );
}

export function isCollapsibleNoiseSkip(para: AnnotatedPara | undefined): boolean {
  if (!para?.skipped) return false;
  const reason = (para.skipReason || '').toLowerCase();
  if (!reason) return false;
  return reason.includes('watermark')
    || reason.includes('http')
    || reason.includes('repeated-noise')
    || reason.includes('table-image')
    || reason.includes('figure-image')
    || reason.includes('formula-image')
    || reason.includes('header-or-authors')
    || reason.includes('edge-metadata')
    || reason.includes('top-metadata');
}

export function previousSemanticParagraph(paragraphs: AnnotatedPara[], index: number): AnnotatedPara | undefined {
  for (let i = index - 1; i >= 0; i--) {
    const prev = paragraphs[i];
    if (prev.lineMarker === 'horizontal-rule') return undefined;
    if (isCollapsibleNoiseSkip(prev)) continue;
    return prev;
  }
  return undefined;
}

// ── Layout block helpers ──

export interface LayoutBlock {
  type: 'single' | 'columns';
  paragraphs: AnnotatedPara[];
}

export function getParagraphColumnIndex(para: AnnotatedPara, columnsCount: number): number {
  if (para.columnIndex !== undefined && para.columnIndex >= 0) {
    return Math.min(para.columnIndex, Math.max(columnsCount - 1, 0));
  }
  if (para.section === 'left') return 0;
  if (para.section === 'right') return Math.min(1, Math.max(columnsCount - 1, 0));
  return -1;
}

export function groupParagraphsIntoBlocks(paragraphs: AnnotatedPara[], columnsCount: number): LayoutBlock[] {
  const blocks: LayoutBlock[] = [];
  for (const para of paragraphs) {
    const type = getParagraphColumnIndex(para, columnsCount) >= 0 ? 'columns' : 'single';
    if (blocks.length === 0 || blocks[blocks.length - 1].type !== type) {
      blocks.push({ type, paragraphs: [para] });
    } else {
      blocks[blocks.length - 1].paragraphs.push(para);
    }
  }
  return blocks;
}

export function splitChineseSentences(text: string): string[] {
  return splitTranslatedSentences(text, 'zh-CN');
}

/**
 * 把译文拆成"放出单元"：CZ 占位符（[[CZNUM_1]] 等）是原子单元不可拆，
 * 其余每个字符（按码点）各为一个单元。供字符级打字机流式使用。
 */
export function translationUnits(text: string): string[] {
  if (!text) return [];
  const units: string[] = [];
  const re = /\[\[CZ[A-Z]+_\d+\]\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    units.push(...Array.from(text.slice(last, m.index)));
    units.push(m[0]);
    last = re.lastIndex;
  }
  units.push(...Array.from(text.slice(last)));
  return units;
}

/**
 * 流式打字机效果：截取译文的前 units 个放出单元。
 * 占位符作为整体放出，永远不会出现半截 [[CZ...；
 * 渲染仍走 renderChineseParagraph 的占位符管线（按序号映射，前缀不破坏顺序）。
 */
export function takeTranslationPrefix(text: string, units: number): string {
  if (!text || units <= 0) return '';
  const all = translationUnits(text);
  if (units >= all.length) return text;
  return all.slice(0, units).join('');
}

/** 混排图注按标点判断边界，保留目标语言参数以兼容现有调用。 */
export function splitTranslatedSentences(
  text: string,
  _targetLanguage: TargetLanguage = 'zh-CN'
): string[] {
  if (!text) return [];
  const store: string[] = [];
  const mask = (match: string): string => {
    const token = `\uE000${store.length}\uE001`;
    store.push(match);
    return token;
  };

  const protectedText = text
    .replace(/\[\[CZ[A-Z]+_\d+\]\]/g, mask)
    .replace(/\b\d+(?:\.\d+)+\b/g, mask)
    .replace(/\bet\s+al\./gi, mask)
    .replace(/\b(?:e\.g|i\.e|figs?|eqs?|refs?|nos?|dr|mr|mrs|ms|prof|inc|vs|cf|approx|resp|st|vol|pp)\./gi, mask)
    .replace(/\b[A-Z]\./g, (m, offset: number, str: string) => {
      const before = str.slice(0, offset);
      const after = str.slice(offset + m.length);
      if (/^(?:-|\s+[A-Z]\.)/.test(after)) return mask(m);
      if (/\b[a-z]+\s+$/.test(before)) return m;
      return mask(m);
    })
    .replace(/\.{3,}|…/g, mask)
    .replace(/\[[0-9,\-–]+\]/g, mask);

  const results: string[] = [];
  // 只匹配句尾，从上一处边界切片，避免漏掉 URL 等含句点的文本。
  const re = /(?:[.!?]+["'”’»」』）】)\]]*(?=\s|$)|[。！？]+["'”’»」』）】)\]]*)\s*/g;
  let last = 0;
  while (re.exec(protectedText)) {
    results.push(protectedText.slice(last, re.lastIndex));
    last = re.lastIndex;
  }
  if (last < protectedText.length) {
    const rest = protectedText.slice(last).trim();
    if (rest) results.push(rest);
  }

  return results
    .map((sentence) => sentence.replace(/\uE000(\d+)\uE001/g, (_, idx: string) => store[Number(idx)]))
    .filter((sentence) => sentence.trim().length > 0);
}

export function alignSentences(
  englishSentences: Array<{ id: string; text: string }> | undefined,
  translatedText: string,
  targetLanguage: TargetLanguage = 'zh-CN'
): Array<{ id: string; text: string }> {
  if (!translatedText) return [];
  if (!englishSentences || englishSentences.length === 0) {
    return [{ id: '', text: translatedText }];
  }

  const targetSentences = splitTranslatedSentences(translatedText, targetLanguage);

  if (targetSentences.length === englishSentences.length) {
    return englishSentences.map((eng, idx) => ({
      id: eng.id,
      text: targetSentences[idx]
    }));
  }

  if (englishSentences.length === 1) {
    return [{ id: englishSentences[0].id, text: translatedText }];
  }

  return [{ id: englishSentences[0].id, text: translatedText }];
}

/**
 * 提取跨语言几乎不变的学术强锚点（用于单调区间锁定，避免局部缺标点扩散到整段）。
 * 返回带权重的规范化锚点表：图表号(3) > 引文/编号(2) > 数值/单位(1)。
 */
export function extractSentenceAnchors(sentence: string): Map<string, number> {
  const anchors = new Map<string, number>();
  if (!sentence) return anchors;
  const text = sentence
    .replace(/<\/?(?:i|b|sup|sub)>/gi, '')
    .replace(/\[\[CZ[A-Z]+_\d+\]\]/g, ' ');

  const add = (key: string, weight: number) => {
    const prev = anchors.get(key) ?? 0;
    if (weight > prev) anchors.set(key, weight);
  };

  // 图表引用：Fig. S1 A / Figure 2 / Table 1 / 图 1A / 表 2
  const figRe = /\b(fig(?:ure)?\.?|table)\s*(s?\d+)(?:\s*([a-z])(?![a-z0-9]))?/gi;
  let m: RegExpExecArray | null;
  while ((m = figRe.exec(text)) !== null) {
    const kind = /^tab/i.test(m[1]) ? 'tbl' : 'fig';
    const num = m[2].toLowerCase();
    const panel = m[3] ? m[3].toLowerCase() : '';
    add(`${kind}:${num}${panel}`, 3);
  }
  const zhFigRe = /(图|表)\s*(s?\d+)(?:\s*([a-z])(?![a-z0-9]))?/gi;
  while ((m = zhFigRe.exec(text)) !== null) {
    const kind = m[1] === '表' ? 'tbl' : 'fig';
    const num = m[2].toLowerCase();
    const panel = m[3] ? m[3].toLowerCase() : '';
    add(`${kind}:${num}${panel}`, 3);
  }

  // 作者年份引文：Wang et al. (2021) / Dobie et al., 2019
  const citeRe = /\b([a-z][a-z'-]{1,24})\s+et\s+al\.?\s*[,(]?\s*((?:19|20)\d{2}[a-z]?)\b/gi;
  while ((m = citeRe.exec(text)) !== null) {
    add(`cit:${m[1].toLowerCase()}-${m[2].toLowerCase()}`, 2);
  }

  // 数字方括号引用：[12] / [3, 4]
  const numCiteRe = /\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\]/g;
  while ((m = numCiteRe.exec(text)) !== null) {
    for (const part of m[1].split(/[,–-]/)) {
      const n = part.trim();
      if (n) add(`ref:${n}`, 2);
    }
  }

  // 显著数值/单位：200 μm / 25% / P < 0.001
  const pValRe = /\bp\s*([<>=≤≥])\s*(0?\.\d+)\b/gi;
  while ((m = pValRe.exec(text)) !== null) {
    add(`pval:${m[1]}${m[2]}`, 2);
  }
  const pctRe = /(\d+(?:\.\d+)?)\s*%/g;
  while ((m = pctRe.exec(text)) !== null) {
    add(`pct:${m[1]}`, 1);
  }
  const unitRe = /\b(\d+(?:\.\d+)?)\s*(μm|um|mm|cm|nm|kg|mg|μg|ml|μl|wk|days?|min|h)\b/gi;
  while ((m = unitRe.exec(text)) !== null) {
    const unit = m[2].toLowerCase() === 'um' ? 'μm' : m[2].toLowerCase();
    add(`unit:${m[1]}${unit}`, 1);
  }

  return anchors;
}

/** 计算严格单调不交叉的最大权重强锚点匹配对 */
function findMonotonicAnchorPairs(
  sourceSentences: string[],
  targetSentences: string[]
): Array<[number, number]> {
  const sLen = sourceSentences.length;
  const tLen = targetSentences.length;
  const sAnchors = sourceSentences.map(extractSentenceAnchors);
  const tAnchors = targetSentences.map(extractSentenceAnchors);

  // 统计每侧出现频率，避免段落里到处重复的单一数字误当锚点
  const sFreq = new Map<string, number>();
  const tFreq = new Map<string, number>();
  for (const map of sAnchors) for (const k of map.keys()) sFreq.set(k, (sFreq.get(k) ?? 0) + 1);
  for (const map of tAnchors) for (const k of map.keys()) tFreq.set(k, (tFreq.get(k) ?? 0) + 1);

  const score: number[][] = Array.from({ length: sLen }, () => new Array(tLen).fill(0));
  for (let i = 0; i < sLen; i++) {
    if (sAnchors[i].size === 0) continue;
    for (let j = 0; j < tLen; j++) {
      if (tAnchors[j].size === 0) continue;
      let w = 0;
      for (const [key, weight] of sAnchors[i]) {
        const tw = tAnchors[j].get(key);
        if (tw === undefined) continue;
        // 仅使用两侧都唯一的强锚点，或高权重图表/引文
        const isUnique = sFreq.get(key) === 1 && tFreq.get(key) === 1;
        if (isUnique || weight >= 2) {
          w += Math.min(weight, tw) * (isUnique ? 2 : 1);
        }
      }
      score[i][j] = w;
    }
  }

  // 动态规划求最大权重严格递增对齐（支持跳过未匹配句）
  const dp: number[][] = Array.from({ length: sLen + 1 }, () => new Array(tLen + 1).fill(0));
  const choice: number[][] = Array.from({ length: sLen + 1 }, () => new Array(tLen + 1).fill(0));
  // 1=match(i,j), 2=skip i, 3=skip j
  for (let i = 1; i <= sLen; i++) {
    for (let j = 1; j <= tLen; j++) {
      let best = dp[i - 1][j];
      let c = 2;
      if (dp[i][j - 1] > best) {
        best = dp[i][j - 1];
        c = 3;
      }
      const matchWeight = score[i - 1][j - 1];
      if (matchWeight >= 2) {
        const cand = dp[i - 1][j - 1] + matchWeight;
        if (cand >= best) {
          best = cand;
          c = 1;
        }
      }
      dp[i][j] = best;
      choice[i][j] = c;
    }
  }

  const pairs: Array<[number, number]> = [];
  let i = sLen;
  let j = tLen;
  while (i > 0 && j > 0) {
    const c = choice[i][j];
    if (c === 1) {
      pairs.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (c === 2) {
      i--;
    } else {
      j--;
    }
  }
  pairs.reverse();
  return pairs;
}

function mapSegmentByCoverage(
  localSourceIndex: number,
  sourceSlice: string[],
  targetSlice: string[],
  targetOffset: number
): number[] {
  const sLen = sourceSlice.length;
  const tLen = targetSlice.length;
  if (sLen === 0 || tLen === 0 || localSourceIndex < 0 || localSourceIndex >= sLen) return [];
  if (sLen === tLen) return [targetOffset + localSourceIndex];
  if (tLen === 1) return [targetOffset];

  const sourceLengths = sourceSlice.map((s) => Math.max(1, s.trim().length));
  const totalSource = sourceLengths.reduce((a, b) => a + b, 0);
  let sStart = 0;
  for (let i = 0; i < localSourceIndex; i++) sStart += sourceLengths[i];

  const targetLengths = targetSlice.map((s) => Math.max(1, s.trim().length));
  const totalTarget = targetLengths.reduce((a, b) => a + b, 0);
  // 归一化区间共用分母 totalSource * totalTarget，保留整数分子避免 35% 边界舍入。
  const start = sStart * totalTarget;
  const end = (sStart + sourceLengths[localSourceIndex]) * totalTarget;
  const matches: number[] = [];
  let bestOverlap = -1;
  let bestIdx = 0;
  let bestDistance = Infinity;
  let tCursor = 0;
  for (let j = 0; j < tLen; j++) {
    const tStart = tCursor * totalSource;
    const tEnd = (tCursor + targetLengths[j]) * totalSource;
    const overlap = Math.max(0, Math.min(end, tEnd) - Math.max(start, tStart));
    const targetCoverage = overlap / (tEnd - tStart);
    if (targetCoverage >= 0.35) matches.push(targetOffset + j);
    const distance = Math.abs(start + end - tStart - tEnd);
    if (overlap > bestOverlap || (overlap === bestOverlap && distance < bestDistance)) {
      bestOverlap = overlap;
      bestDistance = distance;
      bestIdx = j;
    }
    tCursor += targetLengths[j];
  }
  return matches.length ? matches : [targetOffset + bestIdx];
}

/**
 * 跨语言句级索引映射（用于左右句级 Hover 波浪线双向联动）：
 * 1. 句数一致时直接 1:1 映射；
 * 2. 句数不一致时优先用跨语言强锚点（Fig./Table/引文年份/关键数值）单调锁定区间；
 * 3. 在相邻锚点之间的子区间内，等长直接 1:1，不等长按 35% 覆盖率局部对齐，防止误差扩散。
 */
export function mapSentenceIndexAcrossLanguages(
  sourceIndex: number,
  sourceSentences: string[],
  targetSentences: string[]
): number[] {
  const sLen = sourceSentences.length;
  const tLen = targetSentences.length;
  if (sLen === 0 || tLen === 0 || sourceIndex < 0 || sourceIndex >= sLen) return [];
  if (sLen === tLen) return [sourceIndex];
  if (tLen === 1) return [0];

  const anchors = findMonotonicAnchorPairs(sourceSentences, targetSentences);
  if (anchors.length > 0) {
    for (const [si, tj] of anchors) {
      if (si === sourceIndex) return [tj];
    }
    let sLo = 0;
    let tLo = 0;
    let sHi = sLen;
    let tHi = tLen;
    for (const [si, tj] of anchors) {
      if (si < sourceIndex) {
        sLo = si + 1;
        tLo = tj + 1;
      } else {
        sHi = si;
        tHi = tj;
        break;
      }
    }
    if (sLo < sHi && tLo < tHi) {
      return mapSegmentByCoverage(
        sourceIndex - sLo,
        sourceSentences.slice(sLo, sHi),
        targetSentences.slice(tLo, tHi),
        tLo
      );
    }
  }

  return mapSegmentByCoverage(sourceIndex, sourceSentences, targetSentences, 0);
}

export function paraClass(
  para: AnnotatedPara,
  mode: 'en' | 'zh' | 'bi-en' | 'bi-zh',
  prevPara?: AnnotatedPara
): string {
  const role = para.role;
  const styles = mode === 'en' ? EN_STYLES
    : mode === 'zh' ? ZH_STYLES
    : mode === 'bi-en' ? BI_EN_STYLES
    : BI_ZH_STYLES;
  const indent = (mode === 'en') ? EN_INDENT[role]
    : (mode === 'zh') ? ZH_INDENT[role]
    : '';
  // Add font-bold from PDF data when role doesn't already include bold
  const boldClass = (para.bold && role !== 'title' && role !== 'heading') ? 'font-bold' : '';
  const isBilingual = mode === 'bi-en' || mode === 'bi-zh';
  const spacing = isBilingual
    ? (role === 'heading' && isHeadingContinuation(prevPara, para) ? 'mb-0.5' : BI_SPACING[role])
    : (role === 'heading' && isHeadingContinuation(prevPara, para) ? 'mb-1' : PARA_SPACING[role]);
  return `${styles[role]} ${indent} ${boldClass} ${spacing}`;
}
