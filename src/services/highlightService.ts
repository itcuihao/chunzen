import type * as vscode from 'vscode';
import { mergeHighlights } from './sidecarService';
import type { SelectionHighlight } from '../types/models';
import {
  backfillFingerprint,
  deleteHighlight,
  filterOutHighlightsForPdf,
  matchHighlights,
  updateHighlightColor,
  updateHighlightNote,
  upsertHighlight,
} from './highlightMatcher';

const HIGHLIGHTS_KEY = 'chunzen.highlights';

/**
 * 高亮与批注服务 — 持久化到 extension globalState 之中
 */
export class HighlightService {
  private cache: SelectionHighlight[] | null = null;
  private saveQueue: Promise<void> = Promise.resolve();

  private readonly context: vscode.ExtensionContext;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
  }

  private ensureLoaded(): SelectionHighlight[] {
    if (this.cache === null) {
      const stored = this.context.globalState.get<SelectionHighlight[]>(HIGHLIGHTS_KEY, []);
      this.cache = [...stored];
    }
    return this.cache;
  }

  getAll(): SelectionHighlight[] {
    return [...this.ensureLoaded()];
  }

  getForPdf(pdfUri: string, pdfFingerprint?: string): SelectionHighlight[] {
    const all = this.ensureLoaded();
    const fp = pdfFingerprint?.trim();
    if (fp) {
      const { items, changed } = backfillFingerprint(all, fp, pdfUri);
      if (changed) {
        this.save(items);
        return matchHighlights(items, fp, pdfUri);
      }
    }
    return matchHighlights(all, fp, pdfUri);
  }

  add(highlight: Omit<SelectionHighlight, 'id' | 'createdAt'> & { id?: string }): SelectionHighlight | undefined {
    const newHighlight: SelectionHighlight = {
      ...highlight,
      pdfFingerprint: highlight.pdfFingerprint?.trim() || undefined,
      id: highlight.id || Math.random().toString(36).substring(2, 9),
      createdAt: Date.now()
    };
    const result = upsertHighlight(this.ensureLoaded(), newHighlight);
    if (!result.changed) return undefined;
    this.save(result.items);
    return result.saved;
  }

  async importForPdf(pdfUri: string, pdfFingerprint: string | undefined, incoming: SelectionHighlight[]) {
    const all = this.ensureLoaded();
    const others = filterOutHighlightsForPdf(all, pdfFingerprint, pdfUri);
    if (others.length === all.length && matchHighlights(all, pdfFingerprint, pdfUri).length) {
      throw new Error('Ambiguous PDF identity');
    }
    const merged = mergeHighlights(matchHighlights(all, pdfFingerprint, pdfUri), incoming)
      .map(h => ({ ...h, pdfUri, pdfFingerprint: pdfFingerprint ?? h.pdfFingerprint }));
    await this.save([...others, ...merged]);
  }

  updateNote(id: string, note: string, pdfUri?: string, pdfFingerprint?: string): void {
    const { items, changed } = updateHighlightNote(this.ensureLoaded(), id, note, pdfUri, pdfFingerprint, Date.now());
    if (!changed) return;
    this.save(items);
  }

  updateColor(id: string, color: SelectionHighlight['color'], pdfUri?: string, pdfFingerprint?: string): void {
    const { items, changed } = updateHighlightColor(this.ensureLoaded(), id, color, pdfUri, pdfFingerprint, Date.now());
    if (!changed) return;
    this.save(items);
  }

  delete(id: string, pdfUri?: string, pdfFingerprint?: string): void {
    const { items, changed } = deleteHighlight(this.ensureLoaded(), id, pdfUri, pdfFingerprint);
    if (!changed) return;
    this.save(items);
  }

  clearForPdf(pdfUri: string, pdfFingerprint?: string): void {
    const all = this.ensureLoaded();
    const filtered = filterOutHighlightsForPdf(all, pdfFingerprint, pdfUri);
    if (filtered.length === all.length) return;
    this.save(filtered);
  }

  private save(highlights: SelectionHighlight[]): Promise<void> {
    const snapshot = [...highlights];
    this.cache = snapshot;
    const saved = this.saveQueue.then(() => this.context.globalState.update(HIGHLIGHTS_KEY, snapshot));
    this.saveQueue = saved.catch(err => {
      if (this.cache === snapshot) this.cache = null;
      console.warn('[ChunZen] 保存高亮失败:', err);
    });
    return saved;
  }
}
