import type { TextItem } from './pdfRenderer';

type Entry = { key: string; text: string; pageNumber: number };
type Fragment = Pick<TextItem, 'str' | 'height' | 'transform'>;

const label = /^\[(\d{1,4}|[A-Z][a-z]{0,5}(?:-[A-Z][a-z]{0,5})?(?:\s+\d{1,2})?)\](?=\s|$)/;

// Without a heading, require an ordered series of reference lines, not inline citations.
export function startsNumberedList(items: Fragment[]): boolean {
  let expected = 1;
  for (const item of items) {
    const match = item.str.trim().match(/^\[(\d+)\](?:\s|$)/);
    if (!match) continue;
    if (Number(match[1]) === expected) expected++;
    else expected = match[1] === '1' ? 2 : 1;
    if (expected === 5) return true;
  }
  return false;
}

// Read explicit labels before layout can discard URL lines or merge the two columns.
export function bracketEntries(items: Fragment[], pageNumber: number, nextNumber?: number): Entry[] {
  const entries: Entry[] = [];
  let last: Fragment | undefined;
  for (const item of items) {
    const text = item.str.trim();
    if (!text) continue;
    const key = text.match(label)?.[1];
    if (key && (nextNumber === undefined ? /^[A-Z]/.test(key) : Number(key) === nextNumber)) {
      entries.push({ key: key.replace(/\s+/g, ' '), text, pageNumber });
      if (nextNumber !== undefined) nextNumber++;
    } else {
      if (!last) continue;
      if (Math.abs(item.transform[5] - last.transform[5]) > 2.5 * Math.max(item.height, last.height)) {
        last = undefined;
        continue;
      }
      const entry = entries[entries.length - 1];
      const join = /^[,.;:]/.test(text) || /[-‑]$/.test(entry.text) ||
        (/https?:\/\/\S+$/i.test(entry.text) && !/[.,]$/.test(entry.text));
      entry.text += (join ? '' : ' ') + text;
    }
    last = item;
  }
  return entries;
}

export function authorDateEntries(text: string, pageNumber: number): Entry[] {
  // Journal style with undotted initials. Several references can share one layout paragraph.
  const starts = [...text.matchAll(/(?:^|(?<=\.\s))(?:(\p{Lu}[\p{L}’'-]+)(?: Jr)? [A-Z]{1,4}|([A-Z] Core Team))(?:, [^()]{1,350})? \(((?:18|19|20)\d{2}[a-z]?)\)\./gu)];
  if (starts[0]?.index === 0) {
    return starts.map((m, i) => ({
      key: (m[1] || m[2]).toLowerCase() + '-' + m[3],
      text: text.slice(m.index, starts[i + 1]?.index).trim(), pageNumber
    }));
  }
  // Full given names, e.g. "Samuel R. Bowman, … . 2015. Title."
  const author = text.match(/^\p{Lu}[\p{L}’'-]+ (?:\p{Lu}\. )?(\p{Lu}[\p{L}’'-]+(?: \p{Lu}[\p{L}’'-]+)?)(?=,| and |\. )/u);
  const year = author && text.match(/\.\s+((?:18|19|20)\d{2}[a-z]?)\./);
  return author && year ? [{ key: author[1].toLowerCase() + '-' + year[1], text, pageNumber }] : [];
}
