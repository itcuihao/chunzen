// Paragraph model, role styles and block grouping for the translation tab (pure; unit-tested in tests/paragraphLayout.test.ts)

import type { ParagraphRole } from './textProcessing';
import type { TableCitationHotspot } from '../pdfViewer/tableRegions';
import {
  isCjkTargetLanguage,
  normalizeTargetLanguage,
  type TargetLanguage
} from '../../services/engines/targetLanguages';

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
  lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image';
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
  lineMarker?: 'horizontal-rule' | 'table-image' | 'figure-image';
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
  const results: string[] = [];
  // 中文句末标点后通常不跟空白，不能要求空白才断句
  const re = /[^。！？]*[。！？]+\s*/g;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(text)) !== null) {
    results.push(m[0]);
    last = re.lastIndex;
  }
  if (last < text.length) {
    const rest = text.slice(last).trim();
    if (rest) results.push(rest);
  }
  return results.filter(s => s.trim().length > 0);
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

function splitNonCjkSentences(text: string): string[] {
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
    .replace(/\b[A-Z]\./g, mask)
    .replace(/\.{3,}|…/g, mask)
    .replace(/\[[0-9,\-–]+\]/g, mask);

  const results: string[] = [];
  // 西文/韩文：句末标点后必须有空白或行尾才算断句；同时吃掉引号/括号与后续空白
  const re = /[^.!?。！？]*(?:[.!?]+["'”’»)\]]*(?=\s|$)\s*|[。！？]+["'”’」』）】]*\s*)/g;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(protectedText)) !== null) {
    results.push(m[0]);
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

/** 按目标语言拆分译文句子；中文保留原有 splitChineseSentences 行为 */
export function splitTranslatedSentences(
  text: string,
  targetLanguage: TargetLanguage = 'zh-CN'
): string[] {
  const lang = normalizeTargetLanguage(targetLanguage);
  if (isCjkTargetLanguage(lang)) return splitChineseSentences(text);
  return splitNonCjkSentences(text);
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
 * 跨语言句级索引映射（用于左右句级 Hover 波浪线双向联动）：
 * - 句数一致时直接 1:1 映射；
 * - 句数不一致时按字符占比区间映射，返回覆盖该区间的 1~N 个目标句索引。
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

  const sourceLengths = sourceSentences.map((s) => Math.max(1, s.trim().length));
  const totalSource = sourceLengths.reduce((a, b) => a + b, 0);
  let sStart = 0;
  for (let i = 0; i < sourceIndex; i++) sStart += sourceLengths[i];
  const sEnd = sStart + sourceLengths[sourceIndex];
  const startRatio = sStart / totalSource;
  const endRatio = sEnd / totalSource;

  const targetLengths = targetSentences.map((s) => Math.max(1, s.trim().length));
  const totalTarget = targetLengths.reduce((a, b) => a + b, 0);
  const matched: number[] = [];
  let tCursor = 0;
  for (let j = 0; j < tLen; j++) {
    const tStart = tCursor / totalTarget;
    tCursor += targetLengths[j];
    const tEnd = tCursor / totalTarget;
    // 区间有实质重叠即命中
    if (tEnd > startRatio + 0.001 && tStart < endRatio - 0.001) {
      matched.push(j);
    }
  }
  if (matched.length > 0) return matched;
  // 极短句边界兜底：按中点比例取最接近的目标句
  const midRatio = (startRatio + endRatio) / 2;
  const fallbackIdx = Math.min(tLen - 1, Math.max(0, Math.floor(midRatio * tLen)));
  return [fallbackIdx];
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
