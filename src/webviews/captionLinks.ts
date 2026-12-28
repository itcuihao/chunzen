import type { TriageCaption } from '../types/models';

export const captionReference = /\b(?:Figure|Fig\.?|Table)\s*S?\d+(?:\s*[a-z]\b)?|[图圖表]\s*(?:S?\d+(?:\s*[a-z]\b)?|[一二三四五六七八九十百]+)/gi;

/** Prefer a specific panel (Fig. 2b), then its parent caption (Figure 2). */
export function captionPatterns(query: string): RegExp[] {
  const match = /^(fig(?:ure)?\.?|插?[图圖]|table|表格?)\s*(s?\d+|[一二三四五六七八九十百]+)\s*([a-z]?)$/i.exec(query.trim());
  if (!match) return [];
  const [, kind, number, panel] = match;
  const label = /^(table|表)/i.test(kind) ? '(?:table|表格?)' : '(?:fig(?:ure)?\\.?|插?[图圖])';
  const prefix = `^\\s*(?:\\d+(?:\\.\\d+)*\\s+)?${label}\\s*${number}`;
  const base = new RegExp(prefix + '(?![a-z0-9一二三四五六七八九十百])', 'i');
  return panel ? [new RegExp(prefix + '\\s*' + panel + '\\b', 'i'), base] : [base];
}

function normalizeScannedLabel(text: string): string {
  return text.trim().replace(/^(?:(?:supplementary|supplemental|supporting|extended data)\s+)+/i, '')
    .replace(/^tab\.?\s*(?=s?\d)/i, 'Table ');
}

export function findTriageCaption(captions: readonly TriageCaption[], query: string): TriageCaption | undefined {
  for (const pattern of captionPatterns(query)) {
    const match = captions.find(({ label, text }) => {
      const clean = normalizeScannedLabel(label);
      if (pattern.exec(clean)?.[0] !== clean) return false;
      // Layout classification can mark a body sentence as a figure block.
      const line = normalizeScannedLabel(text || '');
      return !pattern.test(line) || matchesCaption(line, pattern);
    });
    if (match) return match;
  }
  return undefined;
}

// Preserve case after the label so "Figure 2 Results" differs from "Fig. 2 shows ...".
export function matchesCaption(text: string, pattern: RegExp): boolean {
  const clean = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const label = pattern.exec(clean);
  if (!label) return false;
  const tail = clean.slice(label[0].length);
  if (/^\s*(?:shows?|reveals?|illustrates?|demonstrates?|summari[sz]es?|presents?)\b/i.test(tail)) return false;
  return !tail || /^(?:\s*[.:：。、|—–-]|\s+[A-Z0-9(]|\s*[\u3400-\u9fff])/.test(tail);
}

export function scrollToLocalCaption(article: Element, source: Element, query: string): boolean {
  const candidates = Array.from(article.querySelectorAll<HTMLElement>('[data-paragraph-id], p, figcaption'))
    .filter(node => !node.contains(source));
  for (const pattern of captionPatterns(query)) {
    const caption = candidates.find(node => matchesCaption(node.textContent ?? '', pattern));
    if (!caption) continue;
    caption.scrollIntoView({ behavior: 'smooth', block: 'start' });
    caption.animate([{ backgroundColor: 'rgba(217, 150, 60, 0.35)' }, { backgroundColor: 'transparent' }], 1500);
    return true;
  }
  return false;
}
