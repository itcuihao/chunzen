// Pure module: fingerprint-first highlight matching and legacy URI backfill (no vscode dependency)

import type { SelectionHighlight } from '../types/models';

function normalizeFingerprint(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function matchHighlights(
  all: readonly SelectionHighlight[],
  pdfFingerprint: string | undefined,
  pdfUri: string
): SelectionHighlight[] {
  const fp = normalizeFingerprint(pdfFingerprint);

  if (!fp) {
    const seen = new Set<string>();
    const result: SelectionHighlight[] = [];
    for (const item of all) {
      if (item.pdfUri !== pdfUri) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
    return result;
  }

  const exactMatches: SelectionHighlight[] = [];
  const legacyMatches: SelectionHighlight[] = [];

  for (const item of all) {
    const itemFp = normalizeFingerprint(item.pdfFingerprint);
    if (itemFp) {
      if (itemFp === fp) {
        exactMatches.push(item);
      }
      // Conflicting fingerprint is always excluded, even if pdfUri matches
      continue;
    }
    if (item.pdfUri === pdfUri) {
      legacyMatches.push(item);
    }
  }

  const seen = new Set<string>();
  const result: SelectionHighlight[] = [];
  for (const item of exactMatches) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  for (const item of legacyMatches) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

export function isHighlightForPdf(
  item: SelectionHighlight,
  pdfFingerprint: string | undefined,
  pdfUri: string
): boolean {
  const fp = normalizeFingerprint(pdfFingerprint);
  const itemFp = normalizeFingerprint(item.pdfFingerprint);
  if (!fp) {
    return item.pdfUri === pdfUri;
  }
  if (itemFp) {
    return itemFp === fp;
  }
  return item.pdfUri === pdfUri;
}

export function filterOutHighlightsForPdf(
  all: readonly SelectionHighlight[],
  pdfFingerprint: string | undefined,
  pdfUri: string
): SelectionHighlight[] {
  const fp = normalizeFingerprint(pdfFingerprint);
  if (!fp) {
    const fps = new Set<string>();
    let hasLegacy = false;
    for (const item of all) {
      if (item.pdfUri !== pdfUri) continue;
      const itemFp = normalizeFingerprint(item.pdfFingerprint);
      if (itemFp) fps.add(itemFp);
      else hasLegacy = true;
      if (fps.size > 1 || (fps.size >= 1 && hasLegacy)) return [...all];
    }
  }
  return all.filter(item => !isHighlightForPdf(item, fp, pdfUri));
}

export function backfillFingerprint(
  all: readonly SelectionHighlight[],
  pdfFingerprint: string,
  pdfUri: string
): { items: SelectionHighlight[]; changed: boolean } {
  const fp = normalizeFingerprint(pdfFingerprint);
  if (!fp) {
    return { items: [...all], changed: false };
  }

  const exactIds = new Set<string>();
  for (const item of all) {
    if (normalizeFingerprint(item.pdfFingerprint) === fp) {
      exactIds.add(item.id);
    }
  }

  let changed = false;
  const items = all.map(item => {
    const itemFp = normalizeFingerprint(item.pdfFingerprint);
    if (!itemFp && item.pdfUri === pdfUri && !exactIds.has(item.id)) {
      changed = true;
      return { ...item, pdfFingerprint: fp };
    }
    return item;
  });

  return { items, changed };
}

export function upsertHighlight(
  all: readonly SelectionHighlight[],
  incoming: SelectionHighlight
): { items: readonly SelectionHighlight[]; changed: false }
  | { items: SelectionHighlight[]; changed: true; saved: SelectionHighlight } {
  const incomingFp = normalizeFingerprint(incoming.pdfFingerprint);
  const normalized: SelectionHighlight = {
    ...incoming,
    pdfFingerprint: incomingFp,
  };
  let existingIdx = -1;
  if (incomingFp) {
    existingIdx = all.findIndex(
      item =>
        item.id === normalized.id &&
        normalizeFingerprint(item.pdfFingerprint) === incomingFp
    );
    if (existingIdx < 0) {
      existingIdx = all.findIndex(
        item =>
          item.id === normalized.id &&
          !normalizeFingerprint(item.pdfFingerprint) &&
          item.pdfUri === normalized.pdfUri
      );
    }
  } else {
    if (hasAmbiguousTarget(all, incoming.id, incoming.pdfUri)) {
      return { items: all, changed: false };
    }
    existingIdx = all.findIndex(
      item => item.id === normalized.id && item.pdfUri === normalized.pdfUri
    );
  }
  const items = [...all];
  if (existingIdx >= 0) {
    const existing = items[existingIdx];
    const merged: SelectionHighlight = {
      ...existing,
      ...normalized,
      // 已有指纹不得被空值覆盖
      pdfFingerprint: incomingFp || existing.pdfFingerprint,
    };
    items[existingIdx] = merged;
    return { items, changed: true, saved: merged };
  }
  items.push(normalized);
  return { items, changed: true, saved: normalized };
}

type HighlightWriteResult =
  | { items: readonly SelectionHighlight[]; changed: false }
  | { items: SelectionHighlight[]; changed: true };

function hasAmbiguousTarget(
  all: readonly SelectionHighlight[],
  id: string,
  pdfUri: string
): boolean {
  const candidates = all.filter(item => item.id === id && item.pdfUri === pdfUri);
  // 仅纯旧记录允许按 URI 批量处理。
  return candidates.length > 1 && candidates.some(item => normalizeFingerprint(item.pdfFingerprint));
}

function createTargetMatcher(
  all: readonly SelectionHighlight[],
  id: string,
  pdfUri?: string,
  pdfFingerprint?: string
): ((item: SelectionHighlight) => boolean) | undefined {
  if (pdfUri === undefined) return item => item.id === id;
  const fp = normalizeFingerprint(pdfFingerprint);
  if (!fp) {
    if (hasAmbiguousTarget(all, id, pdfUri)) return undefined;
    return item => item.id === id && item.pdfUri === pdfUri;
  }

  const exact = (item: SelectionHighlight) =>
    item.id === id && normalizeFingerprint(item.pdfFingerprint) === fp;
  if (all.some(exact)) return exact;
  return item => item.id === id && item.pdfUri === pdfUri && !normalizeFingerprint(item.pdfFingerprint);
}

export function updateHighlightNote(
  all: readonly SelectionHighlight[],
  id: string,
  note: string,
  pdfUri?: string,
  pdfFingerprint?: string,
  editedAt?: number
): HighlightWriteResult {
  const matches = createTargetMatcher(all, id, pdfUri, pdfFingerprint);
  if (!matches) {
    return { items: all, changed: false };
  }
  let changed = false;
  const items = all.map(item => {
    if (matches(item)) {
      changed = true;
      return { ...item, note, ...(editedAt !== undefined && item.note !== note
        ? { noteUpdatedAt: Math.max(editedAt, (item.noteUpdatedAt ?? item.createdAt) + 1) } : {}) };
    }
    return item;
  });
  return { items, changed };
}

export function updateHighlightColor(
  all: readonly SelectionHighlight[],
  id: string,
  color: SelectionHighlight['color'],
  pdfUri?: string,
  pdfFingerprint?: string,
  editedAt?: number
): HighlightWriteResult {
  const matches = createTargetMatcher(all, id, pdfUri, pdfFingerprint);
  if (!matches) {
    return { items: all, changed: false };
  }
  let changed = false;
  const items = all.map(item => {
    if (matches(item)) {
      changed = true;
      return { ...item, color, ...(editedAt !== undefined && item.color !== color
        ? { colorUpdatedAt: Math.max(editedAt, (item.colorUpdatedAt ?? item.createdAt) + 1) } : {}) };
    }
    return item;
  });
  return { items, changed };
}

export function deleteHighlight(
  all: readonly SelectionHighlight[],
  id: string,
  pdfUri?: string,
  pdfFingerprint?: string
): HighlightWriteResult {
  const matches = createTargetMatcher(all, id, pdfUri, pdfFingerprint);
  if (!matches) {
    return { items: all, changed: false };
  }
  const items = all.filter(item => !matches(item));
  return { items, changed: items.length !== all.length };
}
