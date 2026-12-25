// Pure render helpers: turn paragraph text into React nodes with citation/figure/DOI/URL jumps and highlights.
// No hooks and no store access — they depend only on their arguments and postMessage.

import { ReactNode, type MouseEvent as ReactMouseEvent } from 'react';
import { postMessage } from '../vscode';
import { SelectionHighlight } from '../../../types/models';
import { convertSupTagsToUnicode, parseCitationKeys, parseAuthorYearCitations } from '../../../utils/academicHelper';
import {
  mapHtmlToPlain,
  normalizeHighlightWhitespace,
  preprocessLinks,
  resolveHighlightSegmentText,
  splitTextByHighlightLayers
} from '../textProcessing';
import type { AnnotatedPara } from '../paragraphLayout';
import type { TranslateFn } from '../i18n';
import { dispatchCitationPopoverLeave, dispatchCitationPopoverOpen } from './CitationPanel';


const citationHoverTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearCitationHoverTimer(key: string): void {
  const timer = citationHoverTimers.get(key);
  if (timer !== undefined) {
    clearTimeout(timer);
    citationHoverTimers.delete(key);
  }
}

/** Hover previews after 200ms; click pins the preview card. Never jumps directly to a PDF page. */
function citationInteractionProps(key: string) {
  return {
    'data-citation-key': key,
    onMouseEnter: (e: ReactMouseEvent<HTMLElement>) => {
      clearCitationHoverTimer(key);
      const el = e.currentTarget;
      const timer = setTimeout(() => {
        citationHoverTimers.delete(key);
        if (!el.isConnected) return;
        const rect = el.getBoundingClientRect();
        dispatchCitationPopoverOpen({
          key,
          rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
          pinned: false
        });
      }, 200);
      citationHoverTimers.set(key, timer);
    },
    onMouseLeave: () => {
      clearCitationHoverTimer(key);
      dispatchCitationPopoverLeave();
    },
    onClick: (e: ReactMouseEvent<HTMLElement>) => {
      e.stopPropagation();
      clearCitationHoverTimer(key);
      window.getSelection()?.removeAllRanges();
      const rect = e.currentTarget.getBoundingClientRect();
      dispatchCitationPopoverOpen({
        key,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
        pinned: true
      });
    }
  };
}

function renderCitationKeySpan(key: string, hasRef: boolean, t: TranslateFn): ReactNode {
  const className = hasRef
    ? "text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-mono font-bold px-0.5"
    : "text-zinc-600 dark:text-zinc-400 font-mono px-0.5 cursor-pointer hover:underline";
  return (
    <span
      {...citationInteractionProps(key)}
      className={className}
      title={t('renderer.citationPreview', { key })}
    >
      {key}
    </span>
  );
}

function renderFormattedContent(text: string): ReactNode {
  if (!text) return '';
  const htmlTagSplitRegex = /(<(?:i|sup|sub)>[\s\S]*?<\/(?:i|sup|sub)>)/gi;
  if (!htmlTagSplitRegex.test(text)) {
    return text;
  }
  const parts = text.split(htmlTagSplitRegex);
  return parts.map((part, idx) => {
    const match = part.match(/^<(i|sup|sub)>([\s\S]*?)<\/\1>$/i);
    if (match) {
      const Tag = match[1].toLowerCase() as 'i' | 'sup' | 'sub';
      const innerContent = match[2];
      return (
        <Tag key={`formatted-${idx}`}>
          {renderFormattedContent(innerContent)}
        </Tag>
      );
    } else {
      return part;
    }
  });
}

function renderTextSegmentWithJumps(
  text: string,
  bibliography: Record<string, { text: string; pageNumber: number }>,
  t: TranslateFn
): ReactNode {
  if (!text) return '';

  const preprocessed = convertSupTagsToUnicode(preprocessLinks(text));
  const { plainText, mapIdx } = mapHtmlToPlain(preprocessed);

  // Appended Group 12 for unicode superscript citations
  const jumpRegex = /\[(\d+(?:\s*[-–,]\s*\d+)*)\]|\[((?:Figure|Fig\.|Table|图|表)\s*(?:S\d+|s\d+|\d+)(?:\s*[a-zA-Z])?)\]|\b((?:Figure|Fig\.|Table)\s*(?:S\d+|s\d+|\d+)(?:\s*[a-zA-Z])?)\b|((?:图|表)\s*(?:S\d+|s\d+|\d+)(?:\s*[a-zA-Z])?)|\b([A-Z][a-zA-Z\u00C0-\u017F-]+)(?:\s+et\s+al\.|\s+等|\s+and\s+[A-Z][a-zA-Z\u00C0-\u017F-]+)?\s*\((18\d{2}|19\d{2}|20\d{2})([a-z])?\)|(\(((?:[A-Z][a-zA-Z\u00C0-\u017F-]+(?:\s+et\s+al\.|\s+等|\s+and\s+[A-Z][a-zA-Z\u00C0-\u017F-]+)?(?:,\s*|，\s*)\d{4}[a-z]?(?:(?:,\s*|，\s*)(?:\d{4}[a-z]?|[a-z]))*(?:\s*[;；]\s*)?)+)\))|\b(https?:\/\/[^\s()<>]+[^\s()<>.,;:!?"'])\b|\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b|(?<!\d)([⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:\s*[,⁻–-]\s*[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)(?!\d)/gi;
  const parts: ReactNode[] = [];
  let lastPlainIndex = 0;
  let match;

  while ((match = jumpRegex.exec(plainText)) !== null) {
    const matchIndex = match.index;
    const matchEndIndex = jumpRegex.lastIndex;

    const taggedStart = mapIdx[matchIndex];
    const taggedEnd = mapIdx[matchEndIndex];
    const taggedPrevEnd = mapIdx[lastPlainIndex];

    if (taggedStart > taggedPrevEnd) {
      parts.push(renderFormattedContent(preprocessed.substring(taggedPrevEnd, taggedStart)));
    }

    const taggedMatchText = preprocessed.substring(taggedStart, taggedEnd);

    if (match[1]) {
      const citationKeysStr = match[1];
      const keys = parseCitationKeys(citationKeysStr);

      parts.push(
        <span key={`citation-${matchIndex}`} className="select-none text-zinc-500 dark:text-zinc-400 font-sans">
          [
          {keys.map((key, idx) => (
            <span key={idx}>
              {idx > 0 && ','}
              {renderCitationKeySpan(key, !!bibliography[key], t)}
            </span>
          ))}
          ]
        </span>
      );
    } else if (match[2] || match[3] || match[4]) {
      const figQuery = (match[2] || match[3] || match[4]).trim();
      parts.push(
        <span 
          key={`fig-${matchIndex}`}
          className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-sans font-bold px-0.5"
          onClick={(e) => {
            e.stopPropagation();
            window.getSelection()?.removeAllRanges();
            postMessage({
              type: 'find-and-jump-to-caption',
              query: figQuery
            });
          }}
          title={t('renderer.jumpToFigure', { query: figQuery })}
        >
          {renderFormattedContent(taggedMatchText)}
        </span>
      );
    } else if (match[5]) {
      const author = match[5].toLowerCase();
      const year = (match[6] + (match[7] || '')).toLowerCase();
      const key = `${author}-${year}`;
      const hasRef = bibliography[key];
      
      parts.push(
        <span
          key={`narrative-${matchIndex}`}
          {...citationInteractionProps(key)}
          className={hasRef
            ? "text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-bold px-0.5"
            : "text-zinc-600 dark:text-zinc-400 px-0.5 cursor-pointer hover:underline"}
          title={t('renderer.citationPreview', { key })}
        >
          {renderFormattedContent(taggedMatchText)}
        </span>
      );
    } else if (match[8]) {
      const innerText = match[9];
      const innerStartPlain = matchIndex + match[0].indexOf(innerText);
      const items = innerText.split(/[;；]/);
      const renderedItems: ReactNode[] = [];
      let currentPlainOffset = innerStartPlain;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const itemStartPlain = currentPlainOffset;
        const itemEndPlain = itemStartPlain + item.length;
        currentPlainOffset = itemEndPlain + 1;

        if (i > 0) {
          renderedItems.push('; ');
        }

        const itemTaggedStart = mapIdx[itemStartPlain];
        const itemTaggedEnd = mapIdx[itemEndPlain];
        const itemTaggedText = preprocessed.substring(itemTaggedStart, itemTaggedEnd);

        const parsedCites = parseAuthorYearCitations(item);

        if (parsedCites.length > 1) {
          let lastIdx = 0;
          for (let ci = 0; ci < parsedCites.length; ci++) {
            const cite = parsedCites[ci];
            const found = itemTaggedText.indexOf(cite.rawText, lastIdx);
            if (found !== -1) {
              if (found > lastIdx) {
                renderedItems.push(renderFormattedContent(itemTaggedText.substring(lastIdx, found)));
              }
              const hasRef = bibliography[cite.key];
              renderedItems.push(
                <span
                  key={`parenthetical-multi-${i}-${ci}`}
                  {...citationInteractionProps(cite.key)}
                  className={hasRef
                    ? "text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-bold px-0.5"
                    : "text-zinc-600 dark:text-zinc-400 px-0.5 cursor-pointer hover:underline"}
                  title={t('renderer.citationPreview', { key: cite.key })}
                >
                  {cite.rawText}
                </span>
              );
              lastIdx = found + cite.rawText.length;
            }
          }
          if (lastIdx < itemTaggedText.length) {
            renderedItems.push(renderFormattedContent(itemTaggedText.substring(lastIdx)));
          }
        } else if (parsedCites.length === 1) {
          const key = parsedCites[0].key;
          const hasRef = bibliography[key];

          renderedItems.push(
            <span
              key={`parenthetical-item-${i}`}
              {...citationInteractionProps(key)}
              className={hasRef
                ? "text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-bold px-0.5"
                : "text-zinc-600 dark:text-zinc-400 px-0.5 cursor-pointer hover:underline"}
              title={t('renderer.citationPreview', { key })}
            >
              {renderFormattedContent(itemTaggedText.trim())}
            </span>
          );
        } else {
          renderedItems.push(renderFormattedContent(itemTaggedText));
        }
      }
      
      parts.push(
        <span key={`parenthetical-block-${matchIndex}`}>
          ({renderedItems})
        </span>
      );
    } else if (match[10]) {
      const url = match[10];
      parts.push(
        <a
          key={`url-${matchIndex}`}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-sans"
          onClick={(e) => {
            e.stopPropagation();
            window.getSelection()?.removeAllRanges();
          }}
          title={url}
        >
          {renderFormattedContent(taggedMatchText)}
        </a>
      );
    } else if (match[11]) {
      const doi = match[11];
      parts.push(
        <a
          key={`doi-${matchIndex}`}
          href={`https://doi.org/${doi}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-sans font-medium"
          onClick={(e) => {
            e.stopPropagation();
            window.getSelection()?.removeAllRanges();
          }}
          title={`https://doi.org/${doi}`}
        >
          {renderFormattedContent(taggedMatchText)}
        </a>
      );
    } else if (match[12]) {
      const citationKeysStr = match[12];
      const keys = parseCitationKeys(citationKeysStr);
      parts.push(
        <sup key={`citation-${matchIndex}`} className="select-none text-zinc-500 dark:text-zinc-400 font-sans">
          {keys.map((key, idx) => (
            <span key={idx}>
              {idx > 0 && ','}
              {renderCitationKeySpan(key, !!bibliography[key], t)}
            </span>
          ))}
        </sup>
      );
    }

    lastPlainIndex = jumpRegex.lastIndex;
  }

  const taggedPrevEnd = mapIdx[lastPlainIndex];
  if (taggedPrevEnd < preprocessed.length) {
    parts.push(renderFormattedContent(preprocessed.substring(taggedPrevEnd)));
  }

  return parts.length > 0 ? parts : preprocessed;
}

export function renderTextWithHighlightsAndCitations(
  text: string,
  paragraphId: string,
  bibliography: Record<string, { text: string; pageNumber: number }>,
  highlights: SelectionHighlight[],
  onHighlightClick: (hl: SelectionHighlight, rect: DOMRect, mode?: 'highlight' | 'note') => void,
  t: TranslateFn
): ReactNode {
  if (!text) return '';

  const plainText = text.replace(/<[^>]+>/g, '');
  const resolvedPairs: Array<{ hl: SelectionHighlight; matchText: string; showNoteBadge: boolean }> = [];
  const normalizedPlain = normalizeHighlightWhitespace(plainText);

  for (const hl of highlights) {
    if (hl.paragraphId !== paragraphId) continue;
    const matchText = resolveHighlightSegmentText(plainText, hl.text);
    if (!matchText) continue;
    const normalizedHl = normalizeHighlightWhitespace(hl.text);
    // 跨句高亮只在最后一句（或单句命中时）展示「注」角标，避免每句重复挂角标
    const showNoteBadge =
      normalizedPlain.includes(normalizedHl) || normalizedHl.endsWith(normalizeHighlightWhitespace(matchText));
    resolvedPairs.push({ hl, matchText, showNoteBadge });
  }

  if (resolvedPairs.length === 0) {
    return renderTextSegmentWithJumps(text, bibliography, t);
  }

  const pairById = new Map<string, { hl: SelectionHighlight; matchText: string; showNoteBadge: boolean }>();
  for (const p of resolvedPairs) {
    pairById.set(p.hl.id, p);
  }

  const slices = splitTextByHighlightLayers(
    text,
    resolvedPairs.map((p) => ({
      id: p.hl.id,
      matchText: p.matchText,
      hasNote: Boolean(p.hl.note && p.hl.note.trim()),
      isTemp: p.hl.id === '__ai_explain_active__'
    }))
  );

  const resultNodes: ReactNode[] = [];

  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i];
    if (!slice.text) continue;

    const matchedPair = slice.highlightId ? pairById.get(slice.highlightId) : undefined;

    if (matchedPair) {
      const matchedHl = matchedPair.hl;
      const isTempExplain = matchedHl.id === '__ai_explain_active__';
      const hasNote = Boolean(matchedHl.note && matchedHl.note.trim());

      // 视觉区分：
      // - 纯划线 / AI 临时释义：仅彩色下划线（不加底色高亮，保持纸面清爽）
      // - 划线 + 想法（color !== 'none' 且有 note）：柔和彩色背景高亮 + 下划线 +「注」角标
      // - 仅想法（color === 'none' 且有 note）：无底色 + 下划虚线 +「注」角标
      const underlineOnlyMap = {
        yellow: 'border-b-2 border-amber-500/85 hover:bg-amber-500/10 text-foreground',
        green: 'border-b-2 border-emerald-500/85 hover:bg-emerald-500/10 text-foreground',
        blue: 'border-b-2 border-sky-500/85 hover:bg-sky-500/10 text-foreground',
        purple: 'border-b-2 border-purple-500/85 hover:bg-purple-500/10 text-foreground'
      };
      const noteHighlightMap = {
        yellow: 'bg-amber-100/90 dark:bg-amber-950/45 border-b-2 border-amber-500/85 text-foreground',
        green: 'bg-emerald-100/90 dark:bg-emerald-950/45 border-b-2 border-emerald-500/85 text-foreground',
        blue: 'bg-sky-100/90 dark:bg-sky-950/45 border-b-2 border-sky-500/85 text-foreground',
        purple: 'bg-purple-100/90 dark:bg-purple-950/45 border-b-2 border-purple-500/85 text-foreground'
      };
      const noteOnlyClass = 'border-b border-dashed border-amber-600/70 dark:border-amber-400/70 hover:bg-amber-500/10 text-foreground';
      const colorClass = isTempExplain
        ? underlineOnlyMap.yellow
        : matchedHl.color === 'none'
          ? noteOnlyClass
          : hasNote
            ? (noteHighlightMap[matchedHl.color] || noteHighlightMap.yellow)
            : (underlineOnlyMap[matchedHl.color] || underlineOnlyMap.yellow);

      resultNodes.push(
        <span
          key={`hl-${matchedHl.id}-${i}`}
          data-highlight-id={matchedHl.id}
          className={`${colorClass} ${isTempExplain ? '' : 'cursor-pointer hover:opacity-95'} transition-all ${hasNote ? 'px-0.5 rounded-sm' : ''} relative inline group/hl`}
          onClick={isTempExplain ? undefined : (e) => {
            // 双击或拖选单个单词/片段时，不触发已有高亮的操作浮窗，避免打断划词与写想法
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
              return;
            }
            e.stopPropagation();
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            onHighlightClick(matchedHl, rect, matchedHl.color === 'none' && hasNote ? 'note' : 'highlight');
          }}
          title={isTempExplain ? undefined : (matchedHl.note ? t('renderer.annotation', { note: matchedHl.note }) : t('renderer.highlightHint'))}
        >
          {renderFormattedContent(slice.text)}
          {hasNote && matchedPair.showNoteBadge && slice.isLastOccurrenceOfId && (
            <span
              data-note-badge="true"
              onClick={(e) => {
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
                  return;
                }
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                onHighlightClick(matchedHl, rect, 'note');
              }}
              className="inline-flex items-center ml-1 select-none cursor-pointer text-[9px] bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-amber-700 dark:text-amber-300 rounded px-1 py-0.5 font-sans leading-none align-middle"
            >
              {t('renderer.noteBadge')}
            </span>
          )}
        </span>
      );
    } else {
      const jumpedNodes = renderTextSegmentWithJumps(slice.text, bibliography, t);
      if (Array.isArray(jumpedNodes)) {
        resultNodes.push(...jumpedNodes);
      } else {
        resultNodes.push(jumpedNodes);
      }
    }
  }

  return resultNodes.length > 0 ? resultNodes : text;
}

export function renderTextWithPlaceholders(
  translated: string,
  para: AnnotatedPara,
  bibliography: Record<string, { text: string; pageNumber: number }>,
  t: TranslateFn
): ReactNode {
  const nums: Array<{ match: string; key: string }> = [];
  const sups: Array<{ match: string; key: string }> = [];
  const figs: Array<{ match: string; query: string }> = [];
  const nars: Array<{ match: string; author: string; year: string }> = [];
  const pars: Array<{ match: string; items: Array<{ text: string; taggedText: string }> }> = [];
  const htmls: Array<{ match: string; tag: string; content: string }> = [];
  const urls: Array<{ match: string; url: string }> = [];
  const dois: Array<{ match: string; doi: string }> = [];

  const preprocessedParaText = convertSupTagsToUnicode(preprocessLinks(para.text));
  const { plainText, mapIdx } = mapHtmlToPlain(preprocessedParaText);

  // Appended Group 11 for unicode superscript citations
  const unionRegexWithoutHtml = /\[(\d+(?:\s*[-–,]\s*\d+)*)\]|\[((?:Figure|Fig\.|Table)\s*(?:S\d+|s\d+|\d+)(?:\s*[a-zA-Z])?)\]|\b((?:Figure|Fig\.|Table)\s*(?:S\d+|s\d+|\d+)(?:\s*[a-zA-Z])?)\b|\b([A-Z][a-zA-Z\u00C0-\u017F-]+)(?:\s+et\s+al\.|\s+等|\s+and\s+[A-Z][a-zA-Z\u00C0-\u017F-]+)?\s*\((18\d{2}|19\d{2}|20\d{2})([a-z])?\)|(\(((?:[A-Z][a-zA-Z\u00C0-\u017F-]+(?:\s+et\s+al\.|\s+等|\s+and\s+[A-Z][a-zA-Z\u00C0-\u017F-]+)?,\s*\d{4}[a-z]?(?:\s*;|，|;|,)?\s*)+)\))|\b(https?:\/\/[^\s()<>]+[^\s()<>.,;:!?"'])\b|\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b|(?<!\d)([⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:\s*[,⁻–-]\s*[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*)(?!\d)/gi;

  const citations: Array<{
    type: 'CZNUM' | 'CZFIG' | 'CZNAR' | 'CZPAR' | 'CZURL' | 'CZDOI' | 'CZSUP';
    taggedStart: number;
    taggedEnd: number;
    match: any;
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

    citations.push({ type, taggedStart, taggedEnd, match });
  }

  const htmlTags: Array<{ taggedStart: number; taggedEnd: number; tag: string; content: string }> = [];
  const htmlTagRegex = /<(i|sup|sub)>([\s\S]*?)<\/\1>/gi;
  let htmlMatch;
  while ((htmlMatch = htmlTagRegex.exec(preprocessedParaText)) !== null) {
    const taggedStart = htmlMatch.index;
    const taggedEnd = htmlTagRegex.lastIndex;
    
    const isInsideCitation = citations.some(c => taggedStart >= c.taggedStart && taggedEnd <= c.taggedEnd);
    if (!isInsideCitation) {
      htmlTags.push({
        taggedStart,
        taggedEnd,
        tag: htmlMatch[1],
        content: htmlMatch[2]
      });
    }
  }

  const allMatches: Array<{
    type: 'CZNUM' | 'CZFIG' | 'CZNAR' | 'CZPAR' | 'CZHTML' | 'CZURL' | 'CZDOI' | 'CZSUP';
    taggedStart: number;
    taggedEnd: number;
    data: any;
  }> = [];

  for (const c of citations) {
    allMatches.push({ type: c.type, taggedStart: c.taggedStart, taggedEnd: c.taggedEnd, data: c.match });
  }
  for (const h of htmlTags) {
    allMatches.push({ type: 'CZHTML', taggedStart: h.taggedStart, taggedEnd: h.taggedEnd, data: h });
  }

  allMatches.sort((a, b) => a.taggedStart - b.taggedStart);

  for (const m of allMatches) {
    const taggedMatchText = preprocessedParaText.substring(m.taggedStart, m.taggedEnd);
    if (m.type === 'CZNUM') {
      nums.push({ match: taggedMatchText, key: m.data[1] });
    } else if (m.type === 'CZSUP') {
      sups.push({ match: taggedMatchText, key: m.data[11] });
    } else if (m.type === 'CZFIG') {
      figs.push({ match: taggedMatchText, query: (m.data[2] || m.data[3]).trim() });
    } else if (m.type === 'CZNAR') {
      nars.push({ match: taggedMatchText, author: m.data[4], year: m.data[5] + (m.data[6] || '') });
    } else if (m.type === 'CZPAR') {
      const innerText = m.data[8];
      const innerStartPlain = m.data.index + m.data[0].indexOf(innerText);
      const itemsPlain = innerText.split(/[;；]/);
      const itemsData: Array<{ text: string; taggedText: string }> = [];
      let currentPlainOffset = innerStartPlain;
      
      for (const item of itemsPlain) {
        const itemStartPlain = currentPlainOffset;
        const itemEndPlain = itemStartPlain + item.length;
        currentPlainOffset = itemEndPlain + 1;
        
        const itemTaggedStart = mapIdx[itemStartPlain];
        const itemTaggedEnd = mapIdx[itemEndPlain];
        const itemTaggedText = preprocessedParaText.substring(itemTaggedStart, itemTaggedEnd);
        
        itemsData.push({
          text: item,
          taggedText: itemTaggedText
        });
      }
      pars.push({ match: taggedMatchText, items: itemsData });
    } else if (m.type === 'CZHTML') {
      htmls.push({ match: taggedMatchText, tag: m.data.tag, content: m.data.content });
    } else if (m.type === 'CZURL') {
      urls.push({ match: taggedMatchText, url: m.data[9] });
    } else if (m.type === 'CZDOI') {
      dois.push({ match: taggedMatchText, doi: m.data[10] });
    }
  }

  const placeholderSplitRegex = /(\[\[(?:CZNUM|CZFIG|CZNAR|CZPAR|CZHTML|CZURL|CZDOI|CZSUP)_\d+\]\])/g;
  const parts = translated.split(placeholderSplitRegex);
  const resultNodes: ReactNode[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;

    const placeholderMatch = part.match(/^\[\[(CZNUM|CZFIG|CZNAR|CZPAR|CZHTML|CZURL|CZDOI|CZSUP)_(\d+)\]\]$/);
    if (placeholderMatch) {
      const type = placeholderMatch[1];
      const idx = parseInt(placeholderMatch[2], 10);

      if (type === 'CZHTML') {
        const data = htmls[idx];
        if (data) {
          const Tag = data.tag.toLowerCase() as 'i' | 'sup' | 'sub';
          resultNodes.push(
            <Tag key={`placeholder-html-${idx}-${i}`}>
              {renderFormattedContent(data.content)}
            </Tag>
          );
        } else {
          resultNodes.push(part);
        }
      } else if (type === 'CZSUP') {
        const data = sups[idx];
        if (data) {
          const keys = parseCitationKeys(data.key);
          resultNodes.push(
            <sup key={`placeholder-sup-${i}`} className="select-none text-zinc-500 dark:text-zinc-400 font-sans">
              {keys.map((key, keyIdx) => (
                <span key={keyIdx}>
                  {keyIdx > 0 && ','}
                  {renderCitationKeySpan(key, !!bibliography[key], t)}
                </span>
              ))}
            </sup>
          );
        } else {
          resultNodes.push(part);
        }
      } else if (type === 'CZNUM') {
        const data = nums[idx];
        if (data) {
          const keys = parseCitationKeys(data.key);
          resultNodes.push(
            <span key={`placeholder-num-${i}`} className="select-none text-zinc-500 dark:text-zinc-400 font-sans">
              [
              {keys.map((key, keyIdx) => (
                <span key={keyIdx}>
                  {keyIdx > 0 && ','}
                  {renderCitationKeySpan(key, !!bibliography[key], t)}
                </span>
              ))}
              ]
            </span>
          );
        } else {
          resultNodes.push(part);
        }
      } else if (type === 'CZFIG') {
        const data = figs[idx];
        if (data) {
          resultNodes.push(
            <span 
              key={`placeholder-fig-${i}`}
              className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-sans font-bold px-0.5"
              onClick={(e) => {
                e.stopPropagation();
                window.getSelection()?.removeAllRanges();
                postMessage({
                  type: 'find-and-jump-to-caption',
                  query: data.query
                });
              }}
              title={t('renderer.jumpToFigure', { query: data.query })}
            >
              {renderFormattedContent(data.match)}
            </span>
          );
        } else {
          resultNodes.push(part);
        }
      } else if (type === 'CZNAR') {
        const data = nars[idx];
        if (data) {
          const key = `${data.author.toLowerCase()}-${data.year.toLowerCase()}`;
          const hasRef = bibliography[key];
          resultNodes.push(
            <span
              key={`placeholder-nar-${i}`}
              {...citationInteractionProps(key)}
              className={hasRef
                ? "text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-bold px-0.5"
                : "text-zinc-600 dark:text-zinc-400 px-0.5 cursor-pointer hover:underline"}
              title={t('renderer.citationPreview', { key })}
            >
              {renderFormattedContent(data.match)}
            </span>
          );
        } else {
          resultNodes.push(part);
        }
      } else if (type === 'CZPAR') {
        const data = pars[idx];
        if (data) {
          const renderedItems: ReactNode[] = [];
          for (let k = 0; k < data.items.length; k++) {
            const itemObj = data.items[k];
            const itemMatch = itemObj.text.match(/\b([A-Z][a-zA-Z\u00C0-\u017F-]+)(?:\s+et\s+al\.|\s+等|\s+and\s+[A-Z][a-zA-Z\u00C0-\u017F-]+)?(?:,\s*|，\s*)(\d{4})([a-z])?/i);
            
            if (k > 0) {
              renderedItems.push('; ');
            }
            
            if (itemMatch) {
              const author = itemMatch[1].toLowerCase();
              const year = (itemMatch[2] + (itemMatch[3] || '')).toLowerCase();
              const key = `${author}-${year}`;
              const hasRef = bibliography[key];
              
              renderedItems.push(
                <span
                  key={`parenthetical-item-${k}`}
                  {...citationInteractionProps(key)}
                  className={hasRef
                    ? "text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-bold px-0.5"
                    : "text-zinc-600 dark:text-zinc-400 px-0.5 cursor-pointer hover:underline"}
                  title={t('renderer.citationPreview', { key })}
                >
                  {renderFormattedContent(itemObj.taggedText.trim())}
                </span>
              );
            } else {
              renderedItems.push(renderFormattedContent(itemObj.taggedText));
            }
          }
          resultNodes.push(
            <span key={`placeholder-par-${i}`}>
              ({renderedItems})
            </span>
          );
        } else {
          resultNodes.push(part);
        }
      } else if (type === 'CZURL') {
        const data = urls[idx];
        if (data) {
          resultNodes.push(
            <a
              key={`placeholder-url-${i}`}
              href={data.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-sans"
              onClick={(e) => {
                e.stopPropagation();
                window.getSelection()?.removeAllRanges();
              }}
              title={data.url}
            >
              {data.match}
            </a>
          );
        } else {
          resultNodes.push(part);
        }
      } else if (type === 'CZDOI') {
        const data = dois[idx];
        if (data) {
          resultNodes.push(
            <a
              key={`placeholder-doi-${i}`}
              href={`https://doi.org/${data.doi}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-sans font-medium"
              onClick={(e) => {
                e.stopPropagation();
                window.getSelection()?.removeAllRanges();
              }}
              title={`https://doi.org/${data.doi}`}
            >
              {data.match}
            </a>
          );
        } else {
          resultNodes.push(part);
        }
      }
    } else {
      resultNodes.push(part);
    }
  }

  return resultNodes;
}
