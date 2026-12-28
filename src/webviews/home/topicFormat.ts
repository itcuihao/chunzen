function shorten(text: string, limit: number): string {
  const chars = Array.from(text);
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : text;
}

export function formatWatchDisplay(watch: { query: string; label?: string; keywords?: string[] }) {
  const label = watch.label?.trim();
  const keywords = watch.keywords ?? [];
  if (keywords.length >= (label ? 1 : 2)) {
    const start = label ? 0 : 1;
    return {
      shortTitle: label || shorten(keywords[0], 32),
      chips: keywords.slice(start, start + 2).map(word => shorten(word, 16)),
      overflow: Math.max(0, keywords.length - start - 2),
      isLong: true,
      hasLabel: !!label,
    };
  }

  const display = formatTopicDisplay(watch.query);
  return { ...display, shortTitle: label || display.shortTitle, hasLabel: !!label };
}

export function formatTopicDisplay(query: string): {
  shortTitle: string;
  chips: string[];
  overflow: number;
  isLong: boolean;
} {
  const title = query.trim().replace(/\s+/g, ' ');
  if (Array.from(title).length <= 36) {
    return { shortTitle: title, chips: [], overflow: 0, isLong: false };
  }

  // Keep the first two words in the heading and preview the next two without repeating them.
  const words = title.split(' ');
  const heading = words.slice(0, 2).join(' ');
  const chips = words.slice(2, 4).map(word => shorten(word, 16));
  return {
    shortTitle: shorten(heading, 32),
    chips,
    overflow: Math.max(0, words.length - 4),
    isLong: true,
  };
}
