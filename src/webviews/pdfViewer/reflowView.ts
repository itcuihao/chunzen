/**
 * Reflowed English reading view ("精读原文") for the left PDF viewer pane.
 *
 * Reuses the sidePanel's pure paragraph classification & highlight layer
 * slicer so both panes share identical semantics and stay 100% in sync via
 * Extension Host HighlightService.
 */
import type { Paragraph } from './textLayer';
import type { SelectionHighlight } from '../../types/models';
import { classifyParagraphs, splitTextByHighlightLayers } from '../sidePanel/textProcessing';
import {
  getParagraphColumnIndex,
  groupParagraphsIntoBlocks,
  type AnnotatedPara
} from '../sidePanel/paragraphLayout';

export interface ReflowViewCallbacks {
  postMessage: (msg: unknown) => void;
  onParagraphHover: (paragraphId: string | null, scroll: boolean) => void;
  getTranslate: () => (key: any, params?: any) => string;
}

export interface ReflowAiResult {
  text: string;
  translation?: string;
  explanation?: string;
  notice?: string;
  errorCode?: string;
  errorDetail?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Allow only safe inline academic formatting tags (`<i>`, `<sup>`, `<sub>`). */
function sanitizeInlineAcademicHtml(raw: string): string {
  const escaped = escapeHtml(raw);
  return escaped
    .replace(/&lt;(\/?)(i|sup|sub)&gt;/gi, '<$1$2>')
    // 高亮正文中的学术引文与图表引用，视觉与右侧原版保持一致
    .replace(
      /(\b(?:Figure|Fig\.|Table)\s*(?:S\d+|\d+)(?:\s*[a-zA-Z])?\b|\[\d+(?:\s*[-–,]\s*\d+)*\])/gi,
      '<span class="reflow-cite-link">$1</span>'
    )
    .replace(
      /(\((?:[A-Z][a-zA-Z-]+(?:\s+(?:et\s+al\.?|and\s+[A-Z][a-zA-Z-]+))?,\s*\d{4}[a-z]?(?:;\s*)?)+\))/g,
      '<span class="reflow-cite-link">$1</span>'
    );
}

export class ReflowView {
  private container: HTMLElement;
  private cb: ReflowViewCallbacks;
  private pageNumber = 1;
  private paragraphs: Paragraph[] = [];
  private columnsCount = 1;
  private highlights: SelectionHighlight[] = [];
  private activeParagraphId: string | null = null;
  private fontScale = 1;

  private bubbleEl: HTMLDivElement | null = null;
  private popoverEl: HTMLDivElement | null = null;
  private noteDrawerEl: HTMLDivElement | null = null;
  private aiDrawerEl: HTMLDivElement | null = null;
  private selectionText = '';
  private selectionParaId = '';
  private activeHighlightId: string | null = null;
  private activePopoverMode: 'highlight' | 'note' = 'highlight';
  private editingTarget: {
    id: string;
    paragraphId: string;
    text: string;
    color: SelectionHighlight['color'];
    note: string;
  } | null = null;
  private aiState: { loading: boolean; text: string; result?: ReflowAiResult } | null = null;

  constructor(container: HTMLElement, cb: ReflowViewCallbacks) {
    this.container = container;
    this.cb = cb;
    this.bindGlobalEvents();
  }

  public setData(pageNumber: number, paragraphs: Paragraph[], columnsCount = 1): void {
    const pageChanged = this.pageNumber !== pageNumber;
    this.pageNumber = pageNumber;
    this.paragraphs = paragraphs;
    this.columnsCount = Math.max(1, columnsCount);
    if (pageChanged) {
      this.closeTransientUi();
    }
    this.render();
  }

  public setHighlights(highlights: SelectionHighlight[]): void {
    this.highlights = highlights;
    if (this.activeHighlightId && !highlights.some((h) => h.id === this.activeHighlightId)) {
      this.activeHighlightId = null;
      this.removePopover();
    }
    this.render();
  }

  public setActiveParagraph(paragraphId: string | null, scroll = false): void {
    if (this.activeParagraphId === paragraphId && !scroll) return;
    this.activeParagraphId = paragraphId;
    const prev = this.container.querySelectorAll('.reflow-para.active');
    prev.forEach((el) => el.classList.remove('active'));
    if (paragraphId) {
      const target = this.container.querySelector(
        `.reflow-para[data-paragraph-id="${this.escapeSelector(paragraphId)}"]`
      ) as HTMLElement | null;
      if (target) {
        target.classList.add('active');
        if (scroll) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
  }

  public setFontScale(scale: number): void {
    this.fontScale = Math.max(0.85, Math.min(1.45, scale));
    this.container.style.setProperty('--reflow-scale', String(this.fontScale));
  }

  public showAiExplainResult(result: ReflowAiResult): void {
    this.aiState = { loading: false, text: result.text, result };
    this.renderAiDrawer();
  }

  public render(): void {
    const visibleParas = this.paragraphs.filter((p) => {
      if (p.lineMarker) return false;
      // 保留所有带图片/表格截图的区块（即使图块本身无 caption 文本）
      if (p.imageDataUrl) return true;
      if (p.skipped) return false;
      if (p.blockType === 'header') return false;
      return Boolean(p.text && p.text.trim());
    });

    const roles = classifyParagraphs(
      visibleParas.map((p) => ({
        id: p.id,
        text: p.text,
        fontSize: p.fontSize,
        blockType: p.blockType
      }))
    );

    const pageHighlights = this.highlights.filter((h) => h.pageNumber === this.pageNumber);

    this.container.innerHTML = '';
    const sheet = document.createElement('article');
    sheet.className = 'reflow-sheet';

    const meta = document.createElement('div');
    meta.className = 'reflow-page-meta';
    meta.textContent = this.cb.getTranslate()('triage.caption.page', { page: this.pageNumber });
    sheet.appendChild(meta);

    if (visibleParas.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'reflow-empty';
      empty.textContent = this.cb.getTranslate()('translation.empty.desc');
      sheet.appendChild(empty);
      this.container.appendChild(sheet);
      return;
    }

    const annotated: AnnotatedPara[] = visibleParas.map((p, idx) => ({
      id: p.id,
      text: p.text,
      section: p.section,
      columnIndex: p.columnIndex,
      fontSize: p.fontSize,
      blockType: p.blockType,
      skipped: p.skipped,
      lineMarker: p.lineMarker,
      imageDataUrl: p.imageDataUrl,
      role: roles[idx] || 'body'
    }));

    const paraById = new Map(visibleParas.map((p) => [p.id, p]));
    const renderParaNode = (aPara: AnnotatedPara): HTMLElement => {
      const para = paraById.get(aPara.id)!;
      const role = aPara.role || 'body';
      const el = document.createElement('div');
      el.className = `reflow-para reflow-role-${role}`;
      el.dataset.paragraphId = para.id;
      if (para.id === this.activeParagraphId) {
        el.classList.add('active');
      }

      if (para.imageDataUrl) {
        const img = document.createElement('img');
        img.src = para.imageDataUrl;
        img.className = 'reflow-figure-img';
        img.alt = para.text || 'Figure';
        el.appendChild(img);
        if (para.text && para.text.trim()) {
          const cap = document.createElement('p');
          cap.className = 'reflow-figure-caption';
          cap.innerHTML = this.buildHighlightedHtml(para.text, para.id, pageHighlights);
          el.appendChild(cap);
        }
      } else {
        el.innerHTML = this.buildHighlightedHtml(para.text, para.id, pageHighlights);
      }

      el.addEventListener('mouseenter', () => {
        this.activeParagraphId = para.id;
        el.classList.add('hovered');
        this.cb.onParagraphHover(para.id, false);
      });
      el.addEventListener('mouseleave', () => {
        el.classList.remove('hovered');
        this.cb.onParagraphHover(null, false);
      });
      el.addEventListener('click', (e) => {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

        const target = e.target as HTMLElement | null;
        const noteBadge = target?.closest('[data-reflow-note-badge="true"]') as HTMLElement | null;
        if (noteBadge) {
          e.stopPropagation();
          const id = noteBadge.dataset.highlightId;
          const hl = id ? this.highlights.find((h) => h.id === id) : undefined;
          if (hl) {
            this.openPopover(hl, noteBadge.getBoundingClientRect(), 'note');
          }
          return;
        }
        const hlSpan = target?.closest('[data-reflow-hl-id]') as HTMLElement | null;
        if (hlSpan) {
          e.stopPropagation();
          const id = hlSpan.dataset.reflowHlId;
          const hl = id ? this.highlights.find((h) => h.id === id) : undefined;
          if (hl) {
            const hasNote = Boolean(hl.note && hl.note.trim());
            this.openPopover(hl, hlSpan.getBoundingClientRect(), hl.color === 'none' && hasNote ? 'note' : 'highlight');
          }
          return;
        }
        this.cb.onParagraphHover(para.id, true);
      });
      return el;
    };

    const hasColumnHints = annotated.some(
      (p) => (p.columnIndex !== undefined && p.columnIndex >= 0) || p.section === 'left' || p.section === 'right'
    );

    if (this.columnsCount > 1 && hasColumnHints) {
      const blocks = groupParagraphsIntoBlocks(annotated, this.columnsCount);
      for (const block of blocks) {
        if (block.type === 'single') {
          const singleWrap = document.createElement('div');
          singleWrap.className = 'reflow-block-single';
          for (const aPara of block.paragraphs) {
            singleWrap.appendChild(renderParaNode(aPara));
          }
          sheet.appendChild(singleWrap);
        } else {
          const grid = document.createElement('div');
          grid.className = 'reflow-grid';
          grid.style.gridTemplateColumns = `repeat(${this.columnsCount}, minmax(0, 1fr))`;
          const perColumn: AnnotatedPara[][] = Array.from({ length: this.columnsCount }, () => []);
          for (const aPara of block.paragraphs) {
            const col = getParagraphColumnIndex(aPara, this.columnsCount);
            if (col >= 0 && col < this.columnsCount) perColumn[col].push(aPara);
          }
          perColumn.forEach((colParas, colIdx) => {
            const colEl = document.createElement('div');
            colEl.className = colIdx > 0 ? 'reflow-col reflow-col-divider' : 'reflow-col';
            for (const aPara of colParas) {
              colEl.appendChild(renderParaNode(aPara));
            }
            grid.appendChild(colEl);
          });
          sheet.appendChild(grid);
        }
      }
    } else {
      for (const aPara of annotated) {
        sheet.appendChild(renderParaNode(aPara));
      }
    }

    this.container.appendChild(sheet);
    if (this.editingTarget) this.renderNoteDrawer();
    if (this.aiState) this.renderAiDrawer();
  }

  private buildHighlightedHtml(
    rawText: string,
    paragraphId: string,
    pageHighlights: SelectionHighlight[]
  ): string {
    const paraHls = pageHighlights.filter((h) => h.paragraphId === paragraphId);
    if (paraHls.length === 0) {
      return sanitizeInlineAcademicHtml(rawText);
    }

    const slices = splitTextByHighlightLayers(
      rawText,
      paraHls.map((h) => ({
        id: h.id,
        matchText: h.text,
        hasNote: Boolean(h.note && h.note.trim())
      }))
    );

    const hlById = new Map(paraHls.map((h) => [h.id, h]));
    return slices
      .map((slice) => {
        const content = sanitizeInlineAcademicHtml(slice.text);
        if (!slice.highlightId) return content;
        const hl = hlById.get(slice.highlightId);
        if (!hl) return content;
        const hasNote = Boolean(hl.note && hl.note.trim());
        const cls =
          hl.color === 'none'
            ? 'reflow-hl reflow-hl-none'
            : hasNote
              ? `reflow-hl reflow-hl-note reflow-hl-${hl.color}`
              : `reflow-hl reflow-hl-line reflow-hl-${hl.color}`;
        const titleAttr = hasNote ? escapeHtml(hl.note || '') : '';
        const badge =
          hasNote && slice.isLastOccurrenceOfId
            ? `<span class="reflow-note-badge" data-reflow-note-badge="true" data-highlight-id="${escapeHtml(hl.id)}" title="${titleAttr}">注</span>`
            : '';
        return `<span class="${cls}" data-reflow-hl-id="${escapeHtml(hl.id)}"${titleAttr ? ` title="${titleAttr}"` : ''}>${content}${badge}</span>`;
      })
      .join('');
  }

  private bindGlobalEvents(): void {
    this.container.addEventListener('mouseup', () => {
      window.requestAnimationFrame(() => this.handleSelectionChange());
    });
    document.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement | null;
      if (this.bubbleEl && !target?.closest('.reflow-selection-bar')) {
        this.removeBubble();
      }
      if (this.popoverEl && !target?.closest('.reflow-popover')) {
        this.removePopover();
        this.activeHighlightId = null;
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.removeBubble();
        this.removePopover();
        this.activeHighlightId = null;
      }
    });
  }

  private handleSelectionChange(): void {
    if (this.container.classList.contains('hidden')) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      this.removeBubble();
      return;
    }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) {
      this.removeBubble();
      return;
    }
    const range = sel.getRangeAt(0);
    const startEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement;
    const paraEl = startEl?.closest('.reflow-para') as HTMLElement | null;
    if (!paraEl || !this.container.contains(paraEl)) {
      this.removeBubble();
      return;
    }
    const paraId = paraEl.dataset.paragraphId || '';
    if (!paraId) return;

    this.selectionText = text;
    this.selectionParaId = paraId;
    this.showBubble(range.getBoundingClientRect());
  }

  private showBubble(rect: DOMRect): void {
    this.removeBubble();
    const t = this.cb.getTranslate();
    const el = document.createElement('div');
    el.className = 'reflow-selection-bar';

    const colors: Array<'yellow' | 'green' | 'blue' | 'purple'> = ['yellow', 'green', 'blue', 'purple'];
    const dotsWrap = document.createElement('div');
    dotsWrap.className = 'reflow-color-dots';
    for (const color of colors) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `reflow-color-dot reflow-dot-${color}`;
      btn.title = t('selection.highlight');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.addHighlight(color);
      });
      dotsWrap.appendChild(btn);
    }
    el.appendChild(dotsWrap);

    const makeBtn = (label: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'reflow-bar-btn';
      b.textContent = label;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      return b;
    };

    el.appendChild(
      makeBtn(t('selection.note'), () => {
        const norm = this.selectionText.replace(/\s+/g, ' ').trim();
        const existing = this.highlights.find(
          (h) => h.paragraphId === this.selectionParaId && h.text.replace(/\s+/g, ' ').trim() === norm
        );
        this.editingTarget = {
          id: existing?.id || Math.random().toString(36).substring(2, 9),
          paragraphId: this.selectionParaId,
          text: existing?.text || this.selectionText,
          color: existing?.color ?? 'none',
          note: existing?.note || ''
        };
        this.removeBubble();
        window.getSelection()?.removeAllRanges();
        this.renderNoteDrawer();
      })
    );
    el.appendChild(
      makeBtn(t('selection.aiExplain'), () => {
        const text = this.selectionText;
        this.removeBubble();
        window.getSelection()?.removeAllRanges();
        this.aiState = { loading: true, text };
        this.renderAiDrawer();
        this.cb.postMessage({ type: 'ai-explain', text });
      })
    );
    el.appendChild(
      makeBtn(t('selection.copy'), () => {
        this.cb.postMessage({ type: 'copy-text', text: this.selectionText });
        this.removeBubble();
        window.getSelection()?.removeAllRanges();
      })
    );

    const top = rect.top < 56 ? rect.bottom + 8 : rect.top - 42;
    const left = Math.max(120, Math.min(window.innerWidth - 120, rect.left + rect.width / 2));
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
    document.body.appendChild(el);
    this.bubbleEl = el;
  }

  private addHighlight(color: 'yellow' | 'green' | 'blue' | 'purple'): void {
    const norm = this.selectionText.replace(/\s+/g, ' ').trim();
    const existing = this.highlights.find(
      (h) =>
        h.paragraphId === this.selectionParaId &&
        (!(h.note && h.note.trim()) || h.color === 'none') &&
        h.text.replace(/\s+/g, ' ').trim() === norm
    );
    this.cb.postMessage({
      type: 'add-highlight',
      ...(existing ? { id: existing.id } : {}),
      pageNumber: this.pageNumber,
      paragraphId: this.selectionParaId,
      text: this.selectionText,
      color,
      note: existing?.note || ''
    });
    this.removeBubble();
    window.getSelection()?.removeAllRanges();
  }

  private openPopover(hl: SelectionHighlight, rect: DOMRect, mode: 'highlight' | 'note'): void {
    this.removePopover();
    this.activeHighlightId = hl.id;
    this.activePopoverMode = mode;
    const t = this.cb.getTranslate();

    const pop = document.createElement('div');
    pop.className = 'reflow-popover';

    if (mode === 'note' && hl.note) {
      const noteText = document.createElement('div');
      noteText.className = 'reflow-popover-note';
      noteText.textContent = hl.note;
      pop.appendChild(noteText);
    }

    if (mode === 'highlight') {
      const dots = document.createElement('div');
      dots.className = 'reflow-color-dots';
      for (const color of ['yellow', 'green', 'blue', 'purple'] as const) {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = `reflow-color-dot reflow-dot-${color}${hl.color === color ? ' active' : ''}`;
        dot.addEventListener('click', (e) => {
          e.stopPropagation();
          this.cb.postMessage({
            type: 'add-highlight',
            id: hl.id,
            pageNumber: hl.pageNumber,
            paragraphId: hl.paragraphId,
            text: hl.text,
            color,
            note: hl.note || ''
          });
          this.removePopover();
        });
        dots.appendChild(dot);
      }
      pop.appendChild(dots);
    }

    const actions = document.createElement('div');
    actions.className = 'reflow-popover-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'reflow-bar-btn';
    editBtn.textContent = t(mode === 'note' || hl.note ? 'highlightPicker.editNote' : 'highlightPicker.note');
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.editingTarget = {
        id: hl.id,
        paragraphId: hl.paragraphId,
        text: hl.text,
        color: hl.color,
        note: hl.note || ''
      };
      this.removePopover();
      this.renderNoteDrawer();
    });
    actions.appendChild(editBtn);

    if (mode === 'note' || hl.color !== 'none') {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'reflow-bar-btn danger';
      delBtn.textContent = t(mode === 'note' ? 'highlightPicker.removeNote' : 'highlightPicker.remove');
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.activePopoverMode === 'note') {
          if (hl.color === 'none') {
            this.cb.postMessage({ type: 'delete-highlight', id: hl.id });
          } else {
            this.cb.postMessage({ type: 'update-highlight-note', id: hl.id, note: '' });
          }
        } else {
          if (hl.note && hl.note.trim()) {
            this.cb.postMessage({
              type: 'add-highlight',
              id: hl.id,
              pageNumber: hl.pageNumber,
              paragraphId: hl.paragraphId,
              text: hl.text,
              color: 'none',
              note: hl.note
            });
          } else {
            this.cb.postMessage({ type: 'delete-highlight', id: hl.id });
          }
        }
        this.removePopover();
      });
      actions.appendChild(delBtn);
    }

    pop.appendChild(actions);

    const openBelow = rect.top < 110;
    pop.style.top = `${openBelow ? rect.bottom + 8 : rect.top - 8}px`;
    pop.style.left = `${Math.max(120, Math.min(window.innerWidth - 120, rect.left + rect.width / 2))}px`;
    pop.style.transform = openBelow ? 'translateX(-50%)' : 'translate(-50%, -100%)';
    document.body.appendChild(pop);
    this.popoverEl = pop;
  }

  private renderNoteDrawer(): void {
    this.removeNoteDrawer();
    if (!this.editingTarget) return;
    const t = this.cb.getTranslate();
    const target = this.editingTarget;

    const drawer = document.createElement('div');
    drawer.className = 'reflow-drawer';

    const quote = document.createElement('div');
    quote.className = 'reflow-drawer-quote';
    quote.textContent = target.text;
    drawer.appendChild(quote);

    const textarea = document.createElement('textarea');
    textarea.className = 'reflow-drawer-input';
    textarea.rows = 3;
    textarea.value = target.note;
    textarea.placeholder = t('note.placeholder');
    drawer.appendChild(textarea);

    const footer = document.createElement('div');
    footer.className = 'reflow-drawer-footer';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'reflow-bar-btn';
    cancelBtn.textContent = t('common.cancel');
    cancelBtn.addEventListener('click', () => {
      this.editingTarget = null;
      this.removeNoteDrawer();
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'reflow-bar-btn primary';
    saveBtn.textContent = t('common.save');
    saveBtn.addEventListener('click', () => {
      const trimmed = textarea.value.trim();
      if (!trimmed && target.color === 'none') {
        this.cb.postMessage({ type: 'delete-highlight', id: target.id });
      } else {
        this.cb.postMessage({
          type: 'add-highlight',
          id: target.id,
          pageNumber: this.pageNumber,
          paragraphId: target.paragraphId,
          text: target.text,
          color: target.color,
          note: trimmed
        });
      }
      this.editingTarget = null;
      this.removeNoteDrawer();
    });

    footer.appendChild(cancelBtn);
    footer.appendChild(saveBtn);
    drawer.appendChild(footer);
    document.body.appendChild(drawer);
    this.noteDrawerEl = drawer;
    setTimeout(() => textarea.focus(), 20);
  }

  private renderAiDrawer(): void {
    this.removeAiDrawer();
    if (!this.aiState) return;
    const t = this.cb.getTranslate();

    const drawer = document.createElement('div');
    drawer.className = 'reflow-drawer';

    const header = document.createElement('div');
    header.className = 'reflow-drawer-header';
    const title = document.createElement('span');
    title.textContent = t('ai.title');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'reflow-bar-btn';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      this.aiState = null;
      this.removeAiDrawer();
    });
    header.appendChild(title);
    header.appendChild(closeBtn);
    drawer.appendChild(header);

    const body = document.createElement('div');
    body.className = 'reflow-drawer-body';
    if (this.aiState.loading) {
      body.textContent = t('ai.loading');
    } else if (this.aiState.result) {
      const r = this.aiState.result;
      if (r.translation) {
        const p = document.createElement('p');
        p.className = 'reflow-ai-translation';
        p.textContent = r.translation;
        body.appendChild(p);
      }
      if (r.explanation) {
        const p = document.createElement('p');
        p.className = 'reflow-ai-explanation';
        p.textContent = r.explanation;
        body.appendChild(p);
      }
      if (!r.translation && !r.explanation && (r.notice || r.errorDetail)) {
        const p = document.createElement('p');
        p.className = 'reflow-ai-error';
        p.textContent = r.notice || r.errorDetail || '';
        body.appendChild(p);
      }
    }
    drawer.appendChild(body);
    document.body.appendChild(drawer);
    this.aiDrawerEl = drawer;
  }

  private removeBubble(): void {
    this.bubbleEl?.remove();
    this.bubbleEl = null;
  }

  private removePopover(): void {
    this.popoverEl?.remove();
    this.popoverEl = null;
  }

  private removeNoteDrawer(): void {
    this.noteDrawerEl?.remove();
    this.noteDrawerEl = null;
  }

  private removeAiDrawer(): void {
    this.aiDrawerEl?.remove();
    this.aiDrawerEl = null;
  }

  private closeTransientUi(): void {
    this.removeBubble();
    this.removePopover();
    this.activeHighlightId = null;
    this.editingTarget = null;
    this.removeNoteDrawer();
  }

  private escapeSelector(value: string): string {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(value);
    }
    return value.replace(/["\\]/g, '\\$&');
  }
}
