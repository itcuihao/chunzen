// Validate before expanding. Only the viewer knows the authoritative page count.
export function parseExportRange(value: string, max = Number.MAX_SAFE_INTEGER) {
  const ranges: Array<[number, number]> = [];
  for (const part of value.split(/[,，]/)) {
    const match = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || !Number.isSafeInteger(end) || end > max) return null;
    ranges.push([start, end]);
  }
  return ranges;
}
