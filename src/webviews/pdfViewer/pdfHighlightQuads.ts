import type { SelectionHighlight } from '../../types/models';

type TextItem = { str: string; transform: number[]; width: number; height: number; dir?: string };
type Target = Pick<SelectionHighlight, 'id' | 'pageNumber' | 'text'>;
type Span = { left: number; right: number; baseline: number; height: number };

function normalize(text: string) {
  return text.normalize('NFKC').replace(/[\u00ad\u200b]/gu, '');
}

function lineQuads(spans: Span[]) {
  const lines: Span[] = [];
  for (const span of spans) {
    const line = lines.at(-1);
    if (!line || Math.abs(line.baseline - span.baseline) > 2) {
      lines.push({ ...span });
      continue;
    }
    // 同一基线上的另一栏或逆序文本不能合并成一条横跨整页的高亮。
    if (span.left < line.left - 2 || span.left - line.right > 2 * Math.max(span.height, line.height)) return [];
    line.right = Math.max(line.right, span.right);
    line.height = Math.max(line.height, span.height);
  }
  return lines.map(({ left, right, baseline, height }) => {
    const bottom = baseline - height * 0.2;
    const top = bottom + height;
    return [left, top, right, top, left, bottom, right, bottom];
  });
}

export function resolvePageHighlightQuads(items: readonly (TextItem | { type: string })[], highlights: readonly Target[]) {
  let text = '';
  const spans: Span[] = [];
  const spaces = new Set<number>();
  for (const item of items) {
    if (!('str' in item)) continue;
    if (!normalize(item.str).trim()) {
      if (/\s/u.test(item.str)) spaces.add(text.length);
      continue;
    }
    const [a, b, c, d, x, y] = item.transform;
    const { width, height } = item;
    if (![a, b, c, d, x, y, width, height].every(Number.isFinite) || a <= 0 || d <= 0 ||
        Math.abs(b) > a * 0.01 || Math.abs(c) > d * 0.01 || width <= 0 || height <= 0 ||
        item.dir === 'rtl' || item.dir === 'ttb') {
      // 保留分隔符，避免跨过无法定位的文字拼出假匹配。
      text += '\0';
      spans.length++;
      continue;
    }
    // PDF.js 只提供整段宽度。按原字符估算局部宽度，连字展开后仍共用同一字符框。
    const glyphs = Array.from(item.str.replace(/[\u00ad\u200b]/gu, ''));
    const advance = width / glyphs.length;
    glyphs.forEach((glyph, i) => {
      const key = normalize(glyph).trim();
      if (!key) {
        spaces.add(text.length);
        return;
      }
      text += key;
      const span = { left: x + i * advance, right: x + (i + 1) * advance, baseline: y, height };
      for (let j = 0; j < key.length; j++) spans.push(span);
    });
  }

  const results: Array<{ id: string; pageNumber: number; quads: number[][] }> = [];
  for (const { id, pageNumber, text: quote } of highlights) {
    const words = normalize(quote).trim().split(/\s+/u);
    const key = words.join('');
    if (!key || key.includes('\0')) continue;
    const start = text.indexOf(key);
    if (start < 0 || text.indexOf(key, start + 1) >= 0) continue;
    // 不能把相邻英文单词的首尾拼成另一个词，例如从 “car town” 中匹配 “art”。
    let offset = start;
    const joinedWords = words.some(word => {
      for (let i = 1; i < word.length; i++) {
        if (spaces.has(offset + i) && /[a-z0-9]/i.test(word[i - 1]) && /[a-z0-9]/i.test(word[i])) return true;
      }
      offset += word.length;
      return false;
    });
    if (joinedWords) continue;
    const quads = lineQuads(spans.slice(start, start + key.length));
    if (quads.length) results.push({ id, pageNumber, quads });
  }
  return results;
}
