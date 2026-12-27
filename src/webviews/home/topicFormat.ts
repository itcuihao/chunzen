function shorten(text: string, limit: number): string {
  const chars = Array.from(text);
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : text;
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
