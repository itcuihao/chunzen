import { captionReference } from '../captionLinks';
import { MAX_CITATION_KEYS, parseAuthorYearCitations } from '../../utils/academicHelper';

export interface CitationRange {
  start: number;
  end: number;
  key: string;
  caption?: boolean;
}

/** Half-open UTF-16 offsets into the original text, in reading order. */
export function findCitationRanges(fullText: string, letterKeys?: ReadonlySet<string>): CitationRange[] {
  const ranges: CitationRange[] = [];
  const tokens = /\[\s*\d+(?:\s*[-–—,]\s*\d+)*\s*\]|\b([A-Z][a-zA-Z\u00C0-\u017F-]+?)(?:\s*et\s*al\.|\s+等|\s+(?:and|&)\s+[A-Z][a-zA-Z\u00C0-\u017F-]+)?\s*\(((?:18|19|20)\d{2}[a-z]?)\)|\(([^()]*)\)/g;
  for (const match of fullText.matchAll(tokens)) {
    const start = match.index!;
    if (match[0].startsWith('[')) {
      // Only printed numbers have a hit area, including both endpoints of [1–3].
      let count = 0;
      for (const number of match[0].matchAll(/\d+/g)) {
        if (++count > MAX_CITATION_KEYS) break;
        const value = Number(number[0]);
        if (!Number.isSafeInteger(value)) continue;
        const offset = start + number.index!;
        ranges.push({ start: offset, end: offset + number[0].length, key: String(value) });
      }
    } else if (match[1]) {
      ranges.push({ start, end: start + match[0].length, key: `${match[1].toLowerCase()}-${match[2]}` });
    } else {
      for (const item of match[3].matchAll(/[^;；]+/g)) {
        const raw = item[0].trim();
        if (!/(?:18|19|20)\d{2}/.test(raw)) continue;
        // Repair missing PDF whitespace only in the parser input, never in the offsets.
        const normalized = raw.replace(/\u00ad\s*/g, '').replace(/([a-zA-Z\u00C0-\u017F])et\s*al\./g, '$1 et al.');
        const citations = parseAuthorYearCitations(normalized);
        const offset = start + 1 + item.index! + item[0].indexOf(raw);
        if (citations.length === 1) {
          ranges.push({ start: offset, end: offset + raw.length, key: citations[0].key });
        } else {
          let cursor = 0;
          for (const { rawText, key } of citations) {
            const pos = raw.indexOf(rawText, cursor);
            if (pos < 0) continue;
            cursor = pos + rawText.length;
            ranges.push({ start: offset + pos, end: offset + cursor, key });
          }
        }
      }
    }
  }
  // [A] can be a matrix. Activate letter labels only if this PDF actually defines them.
  if (letterKeys?.size) {
    for (const group of fullText.matchAll(/\[([A-Z][^[\]\n]{0,80})\]/g)) {
      let prefix = '';
      for (const part of group[1].matchAll(/[^,;]+/g)) {
        const raw = part[0].trim();
        if (!raw || raw.startsWith('§')) break;
        const key = /^\d+$/.test(raw) ? prefix + raw : raw.replace(/\s+/g, ' ');
        if (!letterKeys.has(key)) break;
        const start = group.index + 1 + part.index + part[0].indexOf(raw);
        const end = start + raw.length;
        if (!ranges.some(r => r.start < end && r.end > start)) ranges.push({ start, end, key });
        prefix = key.match(/^(.+ )\d+$/)?.[1] ?? '';
      }
    }
    ranges.sort((a, b) => a.start - b.start);
  }
  return ranges;
}

/** Project paragraph matches onto the original, individually positioned PDF text runs. */
export function findCitationSlices(parts: string[], paragraphText?: string, letterKeys?: ReadonlySet<string>): CitationRange[][] {
  // PDF.js 的独立字形项不带行末空格。只补回排版已确认的词间距，保留词内断点。
  const plain = paragraphText?.replace(/<\/?(?:i|b|sub|sup)>/gi, '');
  const starts: number[] = [];
  let cursor = 0;
  let text = '';
  for (const part of parts) {
    if (plain && part) {
      const index = plain.indexOf(part, cursor);
      if (index >= 0) {
        if (index > 0 && /\s/.test(plain[index - 1]) && !/\s$/.test(text) && !/^\s/.test(part)) text += ' ';
        cursor = index + part.length;
      }
    }
    starts.push(text.length);
    text += part;
  }
  const ranges = findCitationRanges(text, letterKeys);
  for (const match of text.matchAll(captionReference)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (!ranges.some(r => r.start < end && r.end > start)) {
      ranges.push({ start, end, key: match[0], caption: true });
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  let first = 0;
  return parts.map((part, index) => {
    const start = starts[index];
    const end = start + part.length;
    const slices: CitationRange[] = [];
    while (first < ranges.length && ranges[first].end <= start) first++;
    for (let i = first; i < ranges.length && ranges[i].start < end; i++) {
      const range = ranges[i];
      if (part.length) {
        slices.push({
          ...range,
          start: Math.max(start, range.start) - start,
          end: Math.min(end, range.end) - start
        });
      }
    }
    return slices;
  });
}
