import { captionPatterns, findTriageCaption, scrollToLocalCaption } from '../../captionLinks';
import { FunctionComponent, useState, useEffect, useMemo, useRef } from 'react';
import { scrollToReadingAnchor } from '../../readingScroll';
import { useStore } from '../store';
import { 
  Languages, Loader2, FileCheck, RefreshCw, Compass, Plus, Copy,
  Highlighter, MessageSquareText, Sparkles, Trash2, X,
  Maximize2, Minimize2, MoreHorizontal, Zap, MousePointerClick
} from 'lucide-react';
import { onMessage, postMessage } from '../vscode';
import { useInlineCloudTask } from './useInlineCloudTask';
import { PagePreviewModal, usePagePreview } from './PagePreviewModal';
import { SelectionHighlight } from '../../../types/models';
import { TARGET_LANGUAGES, getTargetLanguageDefinition } from '../../../services/engines/targetLanguages';
import { requestTargetLanguageSwitch } from '../languageSwitch';
import { useI18n } from '../i18n';
// @ts-ignore
import { marked } from 'marked';
import {
  protectMathAndCitations,
  restoreMathAndCitationsFallback,
  protectTextWithPlaceholders,
  splitTableCells,
  classifyParagraphs
} from '../textProcessing';
import {
  AnnotatedPara,
  LayoutBlock,
  isCollapsibleNoiseSkip,
  previousSemanticParagraph,
  getParagraphColumnIndex,
  groupParagraphsIntoBlocks,
  alignSentences,
  splitTranslatedSentences,
  mapSentenceIndexAcrossLanguages,
  translationUnits,
  paraClass,
  findMissingTranslatableParagraphs
} from '../paragraphLayout';
import { renderMathInText, applyHighlightsToMineruText, applyJumpLinksToMineruText } from '../mineruText';
import { renderTextWithHighlightsAndCitations, renderTextWithPlaceholders } from './TextRenderers';
import { dispatchCitationPopoverOpen } from './CitationPanel';
import { PageOverlayView } from './PageOverlayView';

interface MineruPara {
  id: string;
  text: string;
  role: 'title' | 'heading' | 'body' | 'small' | 'table';
  originalText: string;
}

// ── Component ──

function isGlossaryCandidate(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 60) return false;
  if (/[\r\n.!?。！？;；]/.test(trimmed)) return false;
  return trimmed.split(/\s+/).length <= 6;
}

function PaperFollowUp({ explanation, openPreview, onClose }: {
  explanation: { text: string; paragraphId?: string };
  openPreview: ReturnType<typeof usePagePreview>['openPreview'];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [question, setQuestion] = useState('');
  const { run, busy, response, upsell, notice } = useInlineCloudTask(explanation, onClose);
  const result = response?.type === 'cloudPaperQAResult' ? response.result : undefined;
  useEffect(() => setQuestion(''), [explanation]);

  function ask(value: string) {
    if (!value.trim() || busy) return;
    setQuestion(value.trim());
    const page = useStore.getState().currentPageText;
    const paragraphs = page?.paragraphs ?? [];
    let index = paragraphs.findIndex(p => p.id === explanation.paragraphId);
    if (index < 0) index = paragraphs.findIndex(p => p.text.includes(explanation.text.trim()));
    const surroundingParagraphs = index < 0 ? [explanation.text] :
      paragraphs.slice(Math.max(0, index - 2), index + 3).map(p => p.text);
    run({ type: 'cloudPaperQA', question: value.trim(), localContext: {
      selectedText: explanation.text, surroundingParagraphs, pageNumber: page?.pageNumber
    } });
  }

  const pill = 'rounded-full border border-zinc-700 px-2 py-1 text-zinc-200 hover:bg-zinc-800 disabled:opacity-50';
  return (
    <section className="mt-3 space-y-2 border-t border-zinc-800 pt-2 text-xs font-sans break-words">
      <h3 className="font-semibold">{t('cloud.followUp')}</h3>
      <div className="flex flex-wrap gap-1">
        {[t('cloud.earlier'), t('cloud.evidenceQuestion')].map(prompt => (
          <button type="button" key={prompt} disabled={busy} className={pill}
            onClick={() => ask(prompt)}>{prompt}</button>
        ))}
      </div>
      <form className="flex gap-2" onSubmit={event => { event.preventDefault(); ask(question); }}>
        <input type="text" maxLength={1000} aria-label={t('cloud.followUp')} placeholder={t('cloud.followUpPlaceholder')}
          className="min-w-0 flex-1 rounded-md border border-zinc-700 !bg-zinc-950 px-2 py-1 !text-zinc-100 [color-scheme:dark]"
          value={question} onChange={event => setQuestion(event.target.value)} />
        <button type="submit" disabled={busy || !question.trim()}
          className="rounded-md bg-zinc-800 px-3 hover:bg-zinc-700 disabled:opacity-50">{t('cloud.ask')}</button>
      </form>
      {upsell}
      {notice}
      {result && response && (
        <div className="space-y-2 leading-relaxed" aria-live="polite">
          <p className="whitespace-pre-wrap">{result.answer}</p>
          {result.insufficient_evidence && <p className="text-zinc-400">{t('cloud.insufficient')}</p>}
          <div className="flex flex-wrap gap-1">
            {result.evidence.map(({ id, page, snippet }) => {
              const query = t('translation.figurePreview.page', { page });
              return <button type="button" key={id} className={pill} title={snippet} onClick={() =>
                openPreview({ type: 'request-figure-preview', query, pageNumber: page, pdfUri: response.pdfUri }, snippet)
              }>{query}</button>;
            })}
          </div>
        </div>
      )}
    </section>
  );
}

export const TranslationTab: FunctionComponent = () => {
  const { t } = useI18n();
  const loading = useStore((state) => state.isTranslating);
  const error = useStore((state) => state.translationError);
  const currentPageText = useStore((state) => state.currentPageText);
  const targetLanguage = useStore((state) => state.targetLanguage);
  const pendingTargetLanguage = useStore((state) => state.pendingTargetLanguage);
  const pendingLanguageRequestId = useStore((state) => state.pendingLanguageRequestId);
  const targetLanguageNotice = useStore((state) => state.targetLanguageNotice);
  const languageResetToken = useStore((state) => state.languageResetToken);
  const suppressAutoTranslate = useStore((state) => state.suppressAutoTranslate);
  const activeParagraphId = useStore((state) => state.activeParagraphId);
  const activeSentence = useStore((state) => state.activeSentence);
  const paragraphScrollRequest = useStore((state) => state.paragraphScrollRequest);
  const bibliography = useStore((state) => state.bibliography);
  const translationTrigger = useStore((state) => state.translationTrigger);
  const setTranslationTrigger = useStore((state) => state.setTranslationTrigger);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [pendingClickParaIds, setPendingClickParaIds] = useState<string[]>([]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-more-actions-menu="true"]')) return;
      setMoreMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreMenuOpen]);

  const layoutMode = useStore((state) => state.layoutMode);
  const setLayoutMode = useStore((state) => state.setLayoutMode);
  const layoutProfileState = useStore((state) => state.layoutProfileState);
  const pageStreaming = useStore((state) => state.pageTranslateStreaming);
  const hoverHighlightStyle = useStore((state) => state.layoutConfig?.hoverHighlightStyle ?? 'overlay');
  const experimentalOverlay = useStore((state) => Boolean(state.layoutConfig?.experimentalOverlay));

  useEffect(() => {
    if (!experimentalOverlay && layoutMode === 'overlay') {
      setLayoutMode('translation');
    } else if (layoutMode === 'original') {
      setLayoutMode('translation');
    }
  }, [experimentalOverlay, layoutMode, setLayoutMode]);

  const highlights = useStore((state) => state.highlights);
  const activePdfUri = useStore((state) => state.activePdfUri);
  const aiExplainResult = useStore((state) => state.aiExplainResult);

  useEffect(() => {
    setPendingClickParaIds([]);
    return onMessage((msg) => {
      if (msg.type !== 'sync-page-translation' || !msg.single) return;
      const state = useStore.getState();
      if (msg.single.pdfUri !== state.activePdfUri || msg.pageNumber !== state.currentPageText?.pageNumber ||
          msg.languageEpoch !== state.languageEpoch || msg.targetLanguage !== state.targetLanguage) return;
      const { paragraphId } = msg.single;
      setPendingClickParaIds((prev) => prev.filter(id => id !== paragraphId));
    });
  }, [activePdfUri, currentPageText?.pageNumber, languageResetToken]);

  const previousParagraphs = useRef(currentPageText?.paragraphs);
  useEffect(() => {
    const previous = previousParagraphs.current;
    previousParagraphs.current = currentPageText?.paragraphs;
    if (!pendingClickParaIds.length) return;
    const sources = new Map(previous?.map(p => [p.id, p.text]));
    setPendingClickParaIds(prev => prev.filter(id => !currentPageText?.translations?.[id] &&
      currentPageText?.paragraphs.some(p => p.id === id && sources.get(id) === p.text)));
  }, [currentPageText?.paragraphs, currentPageText?.translations, pendingClickParaIds.length]);

  const mineruConfig = useStore((state) => state.mineruConfig);
  const mineruStatus = useStore((state) => state.mineruStatus);
  // MinerU 入口当前停用（见 CLAUDE.md），以下状态随被注释的 UI 保留
  const _mineruProgress = useStore((state) => state.mineruProgress);
  const mineruMarkdown = useStore((state) => state.mineruMarkdown);
  const _mineruError = useStore((state) => state.mineruError);

  const [mineruViewActive, setMineruViewActive] = useState(true);

  useEffect(() => {
    if (mineruStatus === 'done' && mineruMarkdown) {
      setMineruViewActive(true);
    }
  }, [mineruStatus, !!mineruMarkdown]);

  const mineruPages = useMemo(() => {
    if (!mineruMarkdown) return [];
    // Split by horizontal rules, page break comments, or page markers
    return mineruMarkdown.split(/\n\s*(?:---|---|---|---|---|---|---|---|---|\*\*\*|<!--\s*page\s*(?:=\s*)?\d+\s*-->)\s*\n/i);
  }, [mineruMarkdown]);

  const mineruParas = useMemo(() => {
    if (!currentPageText || mineruPages.length === 0) return [];
    const pageMd = mineruPages[currentPageText.pageNumber - 1] || '';
    if (!pageMd.trim()) return [];

    const rawParas = pageMd.split(/\n\s*\n+/);
    const parsed: MineruPara[] = [];
    let paraIndex = 0;

    for (const rawText of rawParas) {
      const trimmed = rawText.trim();
      if (!trimmed) continue;

      let role: MineruPara['role'] = 'body';
      if (trimmed.startsWith('#')) {
        role = 'heading';
      } else if (trimmed.startsWith('|')) {
        role = 'table';
      }

      parsed.push({
        id: `mineru-para-${currentPageText.pageNumber}-${paraIndex++}`,
        text: trimmed,
        role,
        originalText: trimmed
      });
    }
    return parsed;
  }, [mineruPages, currentPageText?.pageNumber]);

  const [addingGlossaryParaId, setAddingGlossaryParaId] = useState<string | null>(null);
  const [aiGlossaryOpen, setAiGlossaryOpen] = useState(false);
  const [aiGlossarySaved, setAiGlossarySaved] = useState(false);
  const [glossarySource, setGlossarySource] = useState('');
  const [glossaryTarget, setGlossaryTarget] = useState('');
  const [glossaryCategory, setGlossaryCategory] = useState('通用学术');

  // Local state for highlights, notes, and AI explanation
  const [aiExplanation, setAiExplanation] = useState<{
    text: string;
    paragraphId?: string;
    translation?: string;
    result?: string;
    notice?: string;
    noticeCode?: 'no-llm' | 'llm-failed';
    noticeDetail?: string;
    error?: string;
    errorCode?: 'no-llm-and-mt';
    errorDetail?: string;
    loading: boolean;
  } | null>(null);
  const [activeHighlightAction, setActiveHighlightAction] = useState<{ highlight: SelectionHighlight; rect: { x: number; y: number; width: number; height: number }; mode: 'highlight' | 'note' } | null>(null);
  const [noteEditingTarget, setNoteEditingTarget] = useState<{
    id: string;
    pdfUri: string;
    pageNumber: number;
    paragraphId: string;
    text: string;
    color: SelectionHighlight['color'];
  } | null>(null);
  const [noteText, setNoteText] = useState('');
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const handleToggleFullscreen = () => {
    setIsFullscreen(!isFullscreen);
    postMessage({ type: 'toggle-panel-fullscreen' });
  };

  // Sync AI explanation result from global store
  useEffect(() => {
    if (aiExplainResult) {
      if (aiExplanation && aiExplanation.text === aiExplainResult.text) {
        setAiExplanation((prev) => ({
          text: aiExplainResult.text,
          paragraphId: prev?.paragraphId,
          translation: aiExplainResult.translation,
          result: aiExplainResult.explanation,
          noticeCode: aiExplainResult.noticeCode,
          noticeDetail: aiExplainResult.noticeDetail,
          notice: aiExplainResult.notice,
          errorCode: aiExplainResult.errorCode,
          errorDetail: aiExplainResult.errorDetail,
          error: aiExplainResult.error,
          loading: false
        }));
      }
    }
  }, [aiExplainResult]);

  const handleAddHighlight = (color: 'yellow' | 'green' | 'blue' | 'purple') => {
    if (!selectedText || !selectedParaId || !currentPageText) return;
    const normSel = selectedText.replace(/\s+/g, ' ').trim();
    // 同段落同文本若已有纯划线或仅想法记录，复用原 id 更新颜色并保留想法，避免重复叠加
    const existingSame = highlights.find(
      (h) =>
        h.paragraphId === selectedParaId &&
        (!(h.note && h.note.trim()) || h.color === 'none') &&
        h.text.replace(/\s+/g, ' ').trim() === normSel
    );
    postMessage({
      type: 'add-highlight',
      ...(existingSame ? { id: existingSame.id } : {}),
      pdfUri: activePdfUri || '',
      pageNumber: currentPageText.pageNumber,
      paragraphId: selectedParaId,
      text: selectedText,
      color,
      note: existingSame?.note || ''
    });
    setBubbleCoords(null);
    window.getSelection()?.removeAllRanges();
  };

  const handleAddNoteFromBubble = () => {
    if (!selectedText || !selectedParaId || !currentPageText) return;
    const normSel = selectedText.replace(/\s+/g, ' ').trim();
    // 复用同段落同文本已有记录的 id/color/note，避免重复叠加导致新想法被旧记录遮挡
    const existingSame = highlights.find(
      (h) =>
        h.paragraphId === selectedParaId &&
        h.text.replace(/\s+/g, ' ').trim() === normSel
    );
    const targetId = existingSame ? existingSame.id : Math.random().toString(36).substring(2, 9);
    // 直接打开本地草稿态（0ms 渲染输入框，保存时再真正落盘，取消不残留空划线）；新建仅想法默认 color: 'none'
    setNoteEditingTarget({
      id: targetId,
      pdfUri: existingSame?.pdfUri || activePdfUri || '',
      pageNumber: existingSame?.pageNumber ?? currentPageText.pageNumber,
      paragraphId: selectedParaId,
      text: existingSame?.text || selectedText,
      color: existingSame?.color ?? 'none'
    });
    setNoteText(existingSame?.note || '');
    setActiveHighlightAction(null);
    setAddingGlossaryParaId(null);
    setBubbleCoords(null);
    window.getSelection()?.removeAllRanges();
  };

  // 翻页或切换 PDF 时重置局部浮窗与草稿态，防止上一页浮窗悬空误操作
  useEffect(() => {
    setActiveHighlightAction(null);
    setNoteEditingTarget(null);
    setNoteText('');
    setAddingGlossaryParaId(null);
    setBubbleCoords(null);
  }, [activePdfUri, currentPageText?.pageNumber]);

  // 点击外部或按 Esc 关闭高亮/想法操作浮窗
  useEffect(() => {
    if (!activeHighlightAction) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-highlight-action-popover="true"]')) return;
      setActiveHighlightAction(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveHighlightAction(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeHighlightAction]);

  useEffect(() => {
    if (!noteEditingTarget) return;
    const timer = setTimeout(() => {
      noteTextareaRef.current?.focus();
      noteTextareaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 30);
    return () => clearTimeout(timer);
  }, [noteEditingTarget?.id]);

  const handleAiExplainFromBubble = () => {
    if (!selectedText) return;
    setAiGlossaryOpen(false);
    setAiGlossarySaved(false);
    setAiExplanation({
      text: selectedText,
      paragraphId: selectedParaId ?? undefined,
      loading: true
    });
    postMessage({
      type: 'ai-explain',
      text: selectedText
    });
    setBubbleCoords(null);
    window.getSelection()?.removeAllRanges();
  };

  // AI 学术释义面板打开期间，在正文对应段落临时高亮当前划词（关闭即自动消失，不落盘）
  const displayHighlights = useMemo<SelectionHighlight[]>(() => {
    if (!aiExplanation?.text || !aiExplanation.paragraphId) return highlights;
    const tempHighlight: SelectionHighlight = {
      id: '__ai_explain_active__',
      pdfUri: activePdfUri || '',
      pageNumber: currentPageText?.pageNumber || 1,
      paragraphId: aiExplanation.paragraphId,
      text: aiExplanation.text,
      color: 'yellow',
      note: '',
      createdAt: 0
    };
    return [...highlights, tempHighlight];
  }, [highlights, aiExplanation?.text, aiExplanation?.paragraphId, activePdfUri, currentPageText?.pageNumber]);

  const handleDeleteHighlight = (hl: SelectionHighlight) => {
    if (hl.note && hl.note.trim()) {
      // 有想法时取消划线仅去掉颜色，降级为仅想法（下划虚线 + [注]）
      postMessage({
        type: 'add-highlight',
        id: hl.id,
        pdfUri: hl.pdfUri,
        pageNumber: hl.pageNumber,
        paragraphId: hl.paragraphId,
        text: hl.text,
        color: 'none',
        note: hl.note
      });
      setActiveHighlightAction(null);
      return;
    }
    const idsToDelete = new Set<string>([hl.id]);
    const normText = hl.text.replace(/\s+/g, ' ').trim();
    // 若历史操作在同一段落对同一词条产生了重复纯划线，取消划线时一并清理干净
    for (const h of highlights) {
      if (
        h.paragraphId === hl.paragraphId &&
        !(h.note && h.note.trim()) &&
        h.text.replace(/\s+/g, ' ').trim() === normText
      ) {
        idsToDelete.add(h.id);
      }
    }
    for (const delId of idsToDelete) {
      postMessage({
        type: 'delete-highlight',
        id: delId
      });
    }
    setActiveHighlightAction(null);
  };

  const handleChangeHighlightColor = (id: string, color: SelectionHighlight['color']) => {
    const hl = highlights.find(h => h.id === id);
    if (!hl) return;
    postMessage({
      type: 'add-highlight',
      id: hl.id,
      pdfUri: hl.pdfUri,
      pageNumber: hl.pageNumber,
      paragraphId: hl.paragraphId,
      text: hl.text,
      color,
      note: hl.note
    });
    setActiveHighlightAction(null);
  };

  const handleDeleteNote = (hl: SelectionHighlight) => {
    if (hl.color === 'none') {
      // 仅想法记录取消想法后既无划线也无想法，直接删除整条记录
      postMessage({
        type: 'delete-highlight',
        id: hl.id
      });
    } else {
      postMessage({
        type: 'add-highlight',
        id: hl.id,
        pdfUri: hl.pdfUri,
        pageNumber: hl.pageNumber,
        paragraphId: hl.paragraphId,
        text: hl.text,
        color: hl.color,
        note: ''
      });
    }
    setActiveHighlightAction(null);
  };

  const handleHighlightClick = (hl: SelectionHighlight, rect: DOMRect, mode: 'highlight' | 'note' = 'highlight') => {
    const container = document.querySelector('article');
    if (!container) return;
    const containerRect = container.getBoundingClientRect();
    setActiveHighlightAction({
      highlight: hl,
      rect: {
        x: rect.left - containerRect.left + rect.width / 2,
        y: rect.top - containerRect.top,
        width: rect.width,
        height: rect.height
      },
      mode
    });
  };

  const renderInlineGlossaryForm = (para: AnnotatedPara) => {
    if (addingGlossaryParaId !== para.id) return null;

    const handleSave = () => {
      if (!glossarySource.trim() || !glossaryTarget.trim()) {
        return;
      }
      postMessage({
        type: 'add-term',
        source: glossarySource.trim(),
        target: glossaryTarget.trim(),
        category: glossaryCategory.trim(),
        targetLang: targetLanguage
      });
      setAddingGlossaryParaId(null);
      setGlossarySource('');
      setGlossaryTarget('');
    };

    return (
      <div 
        className="mt-3 p-3 rounded-lg border border-primary/20 bg-primary/5 text-left select-text animate-in slide-in-from-top-2 duration-200 cursor-default"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-[10px] font-bold text-primary mb-2 flex items-center gap-1">
          <span>{t('inlineGlossary.title')}</span>
          <span className="text-secondary-foreground/50 font-normal">{t('inlineGlossary.hint')}</span>
        </div>
        <div className="grid grid-cols-2 gap-2 mb-2">
          <div>
            <label className="block text-[8px] font-semibold text-secondary-foreground mb-0.5">{t('inlineGlossary.source')}</label>
            <input
              type="text"
              value={glossarySource}
              onChange={(e) => setGlossarySource(e.target.value)}
              placeholder={t('inlineGlossary.sourcePlaceholder')}
              className="w-full px-2 py-1 text-xs rounded border border-border bg-editor-bg text-foreground focus:outline-none focus:border-primary select-text"
            />
          </div>
          <div>
            <label className="block text-[8px] font-semibold text-secondary-foreground mb-0.5">{t('inlineGlossary.target')}</label>
            <input
              type="text"
              value={glossaryTarget}
              onChange={(e) => setGlossaryTarget(e.target.value)}
              placeholder={t('inlineGlossary.targetPlaceholder')}
              className="w-full px-2 py-1 text-xs rounded border border-border bg-editor-bg text-foreground focus:outline-none focus:border-primary select-text"
            />
          </div>
        </div>
        <div className="flex gap-2 items-center justify-between mt-1">
          <div className="flex-1 max-w-[120px]">
            <input
              type="text"
              value={glossaryCategory}
              onChange={(e) => setGlossaryCategory(e.target.value)}
              placeholder={t('inlineGlossary.categoryPlaceholder')}
              className="w-full px-2 py-1 text-[10px] rounded border border-border bg-editor-bg text-foreground focus:outline-none focus:border-primary select-text"
            />
          </div>
          <div className="flex gap-1.5">
            <button
              onClick={() => setAddingGlossaryParaId(null)}
              className="px-2.5 py-1 text-[10px] font-semibold rounded border border-border hover:bg-secondary/40 active:scale-95 transition-all duration-150 cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleSave}
              className="px-2.5 py-1 text-[10px] font-bold rounded bg-primary text-primary-foreground hover:bg-primary/95 active:scale-95 transition-all duration-150 cursor-pointer"
            >
              {t('common.confirm')}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderInlineNoteForm = (paraId: string) => {
    if (!noteEditingTarget || noteEditingTarget.paragraphId !== paraId) return null;
    const hlBeingEdited = noteEditingTarget;

    const handleSaveNote = () => {
      const trimmed = noteText.trim();
      if (trimmed === '' && hlBeingEdited.color === 'none') {
        postMessage({
          type: 'delete-highlight',
          id: hlBeingEdited.id
        });
        setNoteEditingTarget(null);
        setNoteText('');
        return;
      }
      postMessage({
        type: 'add-highlight',
        id: hlBeingEdited.id,
        pdfUri: hlBeingEdited.pdfUri,
        pageNumber: hlBeingEdited.pageNumber,
        paragraphId: hlBeingEdited.paragraphId,
        text: hlBeingEdited.text,
        color: hlBeingEdited.color,
        note: trimmed
      });
      setNoteEditingTarget(null);
      setNoteText('');
    };

    const previewTarget =
      hlBeingEdited.text.length > 48
        ? `${hlBeingEdited.text.slice(0, 48)}…`
        : hlBeingEdited.text;

    return (
      <div 
        className="mt-3 p-3 rounded-lg border border-primary/25 bg-primary/5 text-left select-text animate-in slide-in-from-top-2 duration-200 cursor-default"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-[10px] font-bold text-primary mb-1.5 flex items-center justify-between gap-2">
          <span className="truncate">{t('inlineNote.title')} · “{previewTarget}”</span>
          <button 
            type="button"
            onClick={() => {
              setNoteEditingTarget(null);
              setNoteText('');
            }}
            className="text-[10px] text-zinc-400 hover:text-zinc-600 bg-transparent border-0 cursor-pointer shrink-0"
          >
            {t('inlineNote.close')}
          </button>
        </div>
        <textarea
          ref={noteTextareaRef}
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          placeholder={t('inlineNote.placeholder')}
          rows={3}
          className="w-full p-2 text-xs rounded border border-border bg-editor-bg text-foreground focus:outline-none focus:border-primary select-text mb-2 resize-none"
        />
        <div className="flex gap-1.5 justify-end">
          <button
            type="button"
            onClick={() => {
              setNoteEditingTarget(null);
              setNoteText('');
            }}
            className="px-2.5 py-1 text-[10px] font-semibold rounded border border-border hover:bg-secondary/40 active:scale-95 transition-all duration-150 cursor-pointer"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={handleSaveNote}
            className="px-2.5 py-1 text-[10px] font-bold rounded bg-primary text-primary-foreground hover:bg-primary/95 active:scale-95 transition-all duration-150 cursor-pointer"
          >
            {t('inlineNote.save')}
          </button>
        </div>
      </div>
    );
  };

  const isMineruActiveView = false;

  const hasMineruTranslations = useMemo(() => {
    if (mineruParas.length === 0) return false;
    return mineruParas.some(p => !!currentPageText?.translations?.[p.id]);
  }, [mineruParas, currentPageText?.translations]);

  // 空字符串是"空段落"占位，不算已有译文
  const hasTranslations = !!(currentPageText?.translations && Object.values(currentPageText.translations).some(t => !!t));
  const pageHasTranslations = isMineruActiveView ? hasMineruTranslations : hasTranslations;
  const isStreamingThisPage = !!(pageStreaming && currentPageText && pageStreaming.pageNumber === currentPageText.pageNumber);
  const missingParagraphs = useMemo(
    () => (currentPageText ? findMissingTranslatableParagraphs(currentPageText.paragraphs, currentPageText.translations) : []),
    [currentPageText?.paragraphs, currentPageText?.translations]
  );

  // Auto-translate / auto-resume on page turn if remembered mode is translation, bilingual, or overlay.
  // 记录同一文档/页码/语言下已自动触发过的 key，避免失败时无限重试；350ms 防抖避免快速滚轮连续误触发。
  const lastAutoTranslateKeyRef = useRef<string | null>(null);
  const lastAutoResumeKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (layoutMode === 'original' || translationTrigger === 'click') {
      lastAutoTranslateKeyRef.current = null;
      lastAutoResumeKeyRef.current = null;
      return;
    }
    if (!currentPageText) return;
    if (suppressAutoTranslate || error || loading || isStreamingThisPage) return;
    if (layoutMode !== 'translation' && layoutMode !== 'bilingual' && layoutMode !== 'overlay') return;

    const attemptKey = JSON.stringify([activePdfUri, currentPageText.pageNumber, targetLanguage,
      languageResetToken, currentPageText.paragraphs.map(p => [p.id, p.text])]);

    if (!pageHasTranslations) {
      if (lastAutoTranslateKeyRef.current === attemptKey) return;
      const timer = setTimeout(() => {
        if (lastAutoTranslateKeyRef.current === attemptKey) return;
        lastAutoTranslateKeyRef.current = attemptKey;
        handleTranslatePage();
      }, 350);
      return () => clearTimeout(timer);
    }

    // 回到因快速翻页被中断、仅部分翻译完成的页面时，自动补译剩余段落（每页仅自动续译一次）
    if (missingParagraphs.length > 0 && lastAutoResumeKeyRef.current !== attemptKey) {
      const timer = setTimeout(() => {
        if (lastAutoResumeKeyRef.current === attemptKey) return;
        lastAutoResumeKeyRef.current = attemptKey;
        handleTranslateMissing();
      }, 350);
      return () => clearTimeout(timer);
    }
  }, [activePdfUri, currentPageText?.pageNumber, currentPageText?.paragraphs, layoutMode, translationTrigger, pageHasTranslations, missingParagraphs.length, isStreamingThisPage, loading, suppressAutoTranslate, error, targetLanguage, languageResetToken]);

  const handleTranslateSingleParagraph = (para: { id: string; text: string }) => {
    if (!activePdfUri || !currentPageText || !para.text.trim() || pendingClickParaIds.includes(para.id)) return;
    setPendingClickParaIds((prev) => (prev.includes(para.id) ? prev : [...prev, para.id]));
    useStore.setState({ suppressAutoTranslate: false, translationError: '' });
    postMessage({
      type: 'translate-paragraph',
      pageNumber: currentPageText.pageNumber,
      paragraph: { id: para.id, text: protectTextWithPlaceholders(para.text) },
      pdfUri: activePdfUri
    });
  };

  // 「点击翻译」模式下，点击左侧任意未翻译段落时按需翻译该单段
  useEffect(() => {
    if (translationTrigger !== 'click' || !paragraphScrollRequest || !currentPageText) return;
    const targetPara = currentPageText.paragraphs.find((p) => p.id === paragraphScrollRequest.id);
    if (!targetPara || targetPara.skipped || !targetPara.text.trim()) return;
    if (currentPageText.translations?.[targetPara.id]) return;
    handleTranslateSingleParagraph(targetPara);
  }, [paragraphScrollRequest?.token]);

  // ── 字符级打字机流式 ──
  // 后端按块/段翻译；前端把流式期间到达的译文按字符逐步放出（占位符整体放出）。
  // 只有 streaming 标记为 true 时收到的段落进入放出队列；
  // 缓存回放/翻页恢复（无 streaming）直接全文显示，不重播动画。
  const [revealCounts, setRevealCounts] = useState<Record<string, number>>({});
  const translationsRecord = currentPageText?.translations;
  const revealPageNumber = currentPageText?.pageNumber;
  const streamingFlag = isStreamingThisPage;

  // 各段放出单元总数（字符 + 占位符 token），文本到达时算一次
  const unitTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    if (translationsRecord) {
      for (const [id, text] of Object.entries(translationsRecord)) {
        if (text) totals[id] = translationUnits(text).length;
      }
    }
    return totals;
  }, [translationsRecord]);

  // 翻页时清空放出计数
  useEffect(() => {
    setRevealCounts({});
  }, [revealPageNumber]);

  // 流式期间新到达的段落：登记为 0 单元，进入放出队列
  useEffect(() => {
    if (!streamingFlag || !translationsRecord) return;
    setRevealCounts(prev => {
      let changed = false;
      const next = { ...prev };
      for (const [id, text] of Object.entries(translationsRecord)) {
        if (text && next[id] === undefined) {
          next[id] = 0;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [translationsRecord, streamingFlag]);

  // 是否还有段落未放完（作为定时器开关，避免每 tick 重建 interval 造成节奏抖动）
  const hasPendingReveal = Object.entries(revealCounts).some(
    ([id, shown]) => (unitTotals[id] ?? 0) > shown
  );

  // 放出定时器：每 30ms 一批。步长自适应：目标 ~2 秒放完一段，
  // 短段每批 2 字符（细腻），长段自动加大步长，不拖节奏。
  useEffect(() => {
    if (!hasPendingReveal) return;
    const TICK_MS = 30;
    const TARGET_TICKS = 66; // ~2s
    const timer = setInterval(() => {
      setRevealCounts(prev => {
        const next = { ...prev };
        let changed = false;
        for (const [id, shown] of Object.entries(prev)) {
          const total = unitTotals[id] ?? 0;
          if (shown < total) {
            const step = Math.max(2, Math.ceil(total / TARGET_TICKS));
            next[id] = Math.min(total, shown + step);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [hasPendingReveal, unitTotals]);

  // 单元切分缓存：打字机每 30ms 重渲染，避免对全文重复切分
  const unitsCacheRef = useRef<{ record: unknown; map: Map<string, string[]> }>({ record: null, map: new Map() });

  // 目标语言切换（含待确认阶段）：清空释义抽屉、打字机与选择状态
  useEffect(() => {
    setRevealCounts({});
    unitsCacheRef.current = { record: null, map: new Map() };
    setAiExplanation(null);
    setAiGlossaryOpen(false);
    setAiGlossarySaved(false);
    setActiveHighlightAction(null);
    setNoteEditingTarget(null);
    setAddingGlossaryParaId(null);
    setBubbleCoords(null);
  }, [languageResetToken]);

  const unitsFor = (paraId: string, full: string): string[] => {
    if (unitsCacheRef.current.record !== translationsRecord) {
      unitsCacheRef.current = { record: translationsRecord, map: new Map() };
    }
    let units = unitsCacheRef.current.map.get(paraId);
    if (!units) {
      units = translationUnits(full);
      unitsCacheRef.current.map.set(paraId, units);
    }
    return units;
  };

  /** 渲染用译文：队列中的段落只给前 N 个单元；未登记（缓存回放等）直接全文 */
  const revealedTranslationFast = (paraId: string, full: string): string => {
    if (!full) return '';
    const shown = revealCounts[paraId];
    if (shown === undefined) return full;
    const units = unitsFor(paraId, full);
    if (shown >= units.length) return full;
    return units.slice(0, shown).join('');
  };

  const annotatedParagraphs: AnnotatedPara[] = useMemo(() => {
    if (!currentPageText?.paragraphs) return [];
    const roles = classifyParagraphs(currentPageText.paragraphs);
    return currentPageText.paragraphs.map((p, i) => ({
      ...p,
      role: roles[i],
    }));
  }, [currentPageText?.paragraphs]);


  const [bubbleCoords, setBubbleCoords] = useState<{ x: number; y: number } | null>(null);
  const [selectedText, setSelectedText] = useState('');
  const [selectedParaId, setSelectedParaId] = useState<string | null>(null);

  const handleAddFromBubble = () => {
    if (!selectedText || !selectedParaId) return;
    const isChinese = /[\u4e00-\u9fa5]/.test(selectedText);
    if (isChinese) {
      setGlossaryTarget(selectedText);
      setGlossarySource('');
    } else {
      setGlossarySource(selectedText);
      setGlossaryTarget('');
    }
    setAddingGlossaryParaId(selectedParaId);
    setBubbleCoords(null);
    window.getSelection()?.removeAllRanges();
  };

  useEffect(() => {
    const checkSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setBubbleCoords(null);
        setSelectedText('');
        return;
      }

      // Check if selecting inside input/textarea
      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
        setBubbleCoords(null);
        return;
      }

      // Find the anchor node's parent paragraph to know which paragraph is selected
      let node: Node | null = sel.anchorNode;
      let paraId: string | null = null;
      while (node) {
        if (node instanceof HTMLElement && node.dataset.paragraphId) {
          paraId = node.dataset.paragraphId;
          break;
        }
        node = node.parentNode;
      }

      const text = sel.toString().trim();
      if (!text) {
        setBubbleCoords(null);
        return;
      }

      try {
        const range = sel.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        const articleEl = document.querySelector('article');
        if (articleEl && paraId) {
          const articleRect = articleEl.getBoundingClientRect();
          const relativeX = rect.left - articleRect.left + rect.width / 2;
          const clampedX = Math.max(50, Math.min(articleRect.width - 50, relativeX));
          
          setBubbleCoords({
            x: clampedX,
            y: rect.top - articleRect.top - 36
          });
          setSelectedText(text);
          setSelectedParaId(paraId);
        } else {
          setBubbleCoords(null);
        }
      } catch (err) {
        setBubbleCoords(null);
      }
    };

    document.addEventListener('mouseup', checkSelection);
    document.addEventListener('keyup', checkSelection);
    return () => {
      document.removeEventListener('mouseup', checkSelection);
      document.removeEventListener('keyup', checkSelection);
    };
  }, [annotatedParagraphs]);

  // 仅当带滚动请求时才滚动到对应段落（悬停仅高亮，不抢滚动条）
  useEffect(() => {
    if (!paragraphScrollRequest) return;
    const { id, sentenceIndex } = paragraphScrollRequest;
    const paragraph = document.querySelector(`[data-paragraph-id="${CSS.escape(id)}"]`);
    if (!paragraph) return;
    const sentence = sentenceIndex === undefined ? null
      : paragraph.querySelector('[data-scroll-anchor]') ??
        paragraph.querySelector(`[data-source-index="${sentenceIndex}"]`);
    scrollToReadingAnchor(sentence ?? paragraph, paragraph.closest('.tab-content'), paragraphScrollRequest.anchorY);
  }, [paragraphScrollRequest?.token]);

  const handleParagraphHover = (id: string | null, sentenceIndex?: number) => {
    useStore.setState({
      activeParagraphId: id,
      activeSentence: id && sentenceIndex !== undefined ? { paragraphId: id, index: sentenceIndex } : null
    });
    postMessage({
      type: 'panel-hover',
      id: id || undefined,
      ...(sentenceIndex !== undefined ? { sentenceIndex } : {})
    });
  };

  const handleParagraphClick = (e: React.MouseEvent, paraId: string) => {
    // 选中文本时不触发段落高亮或按需翻译
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    // 高亮/引用/图表跳转与内联表单、按钮等交互元素不触发段落高亮
    if (target.closest('[data-highlight-id], [data-jump-citation], [data-jump-caption]')) return;
    if (target.closest('button, input, textarea, select, a, label, [data-no-paragraph-click]')) return;
    // 点击翻译模式下，点击尚未翻译的段落直接按需翻译本段
    if (translationTrigger === 'click' && currentPageText && !currentPageText.translations?.[paraId]) {
      const targetPara = annotatedParagraphs.find((p) => p.id === paraId);
      if (targetPara && !targetPara.skipped && targetPara.text.trim()) {
        handleTranslateSingleParagraph(targetPara);
      }
    }
    const sourceIndex = Number(target.closest<HTMLElement>('[data-source-index]')?.dataset.sourceIndex);
    handleParagraphHover(paraId, Number.isInteger(sourceIndex) ? sourceIndex : undefined);
  };

  const renderEnglishParagraph = (para: AnnotatedPara) => {
    const sentences =
      para.sentences && para.sentences.length > 0
        ? para.sentences
        : [{ id: `${para.id}-s0`, text: para.text }];
    return sentences.map((sent, idx) => {
      const isSentenceSynced =
        activeSentence?.paragraphId === para.id && activeSentence.index === idx;
      return (
        <span
          key={sent.id}
          data-sentence-id={sent.id}
          data-sentence-index={idx}
          data-source-index={idx}
          onMouseEnter={(e) => {
            if (e.buttons === 1) return;
            handleParagraphHover(para.id, idx);
          }}
          className={`translation-tab-sentence transition-colors duration-100 ${
            isSentenceSynced
              ? 'bg-amber-500/15 underline decoration-wavy decoration-amber-500/80 underline-offset-4 rounded-sm'
              : ''
          }`}
        >
          {renderTextWithHighlightsAndCitations(sent.text, para.id, bibliography, displayHighlights, handleHighlightClick, t)}
          {idx < sentences.length - 1 ? ' ' : ''}
        </span>
      );
    });
  };

  const renderChineseParagraph = (
    para: AnnotatedPara,
    translation: string
  ) => {
    if (!translation) return '';

    const sourceSentences = (para.sentences && para.sentences.length > 0)
      ? para.sentences.map((s) => s.text)
      : [para.text];
    const targetSentences = splitTranslatedSentences(translation, targetLanguage);

    const renderSentenceText = (sentText: string) => {
      const hasPlaceholders = /\[\[(?:CZNUM|CZFIG|CZNAR|CZPAR|CZHTML|CZURL|CZDOI|CZSUP)_\d+\]\]/.test(sentText);
      return hasPlaceholders
        ? renderTextWithPlaceholders(sentText, para, bibliography, t)
        : renderTextWithHighlightsAndCitations(sentText, para.id, bibliography, displayHighlights, handleHighlightClick, t);
    };

    if (targetSentences.length > 0) {
      const activeTargetIndices =
        activeSentence && activeSentence.paragraphId === para.id
          ? new Set(mapSentenceIndexAcrossLanguages(activeSentence.index, sourceSentences, targetSentences))
          : null;

      const scrollIndex = paragraphScrollRequest?.id === para.id && paragraphScrollRequest.sentenceIndex !== undefined
        ? mapSentenceIndexAcrossLanguages(paragraphScrollRequest.sentenceIndex, sourceSentences, targetSentences)[0]
        : undefined;

      return targetSentences.map((sentText, idx) => {
        const isSynced = Boolean(activeTargetIndices?.has(idx));
        const mappedSourceIdx = mapSentenceIndexAcrossLanguages(idx, targetSentences, sourceSentences)[0] ?? 0;
        const sentId = para.sentences?.[mappedSourceIdx]?.id;
        return (
          <span
            key={`${para.id}-zh-${idx}`}
            data-sentence-id={sentId || undefined}
            data-sentence-index={idx}
            data-source-index={mappedSourceIdx}
            data-scroll-anchor={idx === scrollIndex ? true : undefined}
            onMouseEnter={(e) => {
              if (e.buttons === 1) return;
              handleParagraphHover(para.id, mappedSourceIdx);
            }}
            className={`translation-tab-sentence transition-colors duration-100 ${
              isSynced
                ? 'bg-amber-500/15 underline decoration-wavy decoration-amber-500/80 underline-offset-4 rounded-sm'
                : ''
            }`}
          >
            {renderSentenceText(sentText)}
          </span>
        );
      });
    }

    const aligned = alignSentences(para.sentences, translation, targetLanguage);
    if (aligned.length > 0) {
      return aligned.map((sent) => (
        <span
          key={sent.id || para.id}
          data-sentence-id={sent.id || undefined}
          className="translation-tab-sentence"
        >
          {renderSentenceText(sent.text)}
        </span>
      ));
    }
    return renderSentenceText(translation);
  };

  const handleSelectLayoutMode = (mode: typeof layoutMode) => {
    if (mode === 'overlay' && !pendingLanguageRequestId && !pendingTargetLanguage) {
      useStore.getState().setSuppressAutoTranslate(false);
    }
    setLayoutMode(mode);
  };

  const handleTranslatePage = () => {
    if (!currentPageText) return;

    const isMineruActive = mineruConfig.enable && mineruStatus === 'done' && mineruMarkdown && mineruViewActive && mineruParas.length > 0;

    const translatableParagraphs = isMineruActive
      ? mineruParas.map(para => {
          const { protectedText } = protectMathAndCitations(para.text);
          return { id: para.id, text: protectedText };
        })
      : currentPageText.paragraphs
          .filter(para => !para.skipped && para.lineMarker !== 'horizontal-rule' && !!para.text.trim())
          .map(para => {
            const protectedText = protectTextWithPlaceholders(para.text);
            return { id: para.id, text: protectedText };
          });

    if (translatableParagraphs.length === 0) return;

    // 用户主动触发翻译：解除语言切换后的自动翻译抑制
    useStore.setState({ isTranslating: true, suppressAutoTranslate: false, translationError: '' });

    postMessage({
      type: 'translate-page',
      pageNumber: currentPageText.pageNumber,
      paragraphs: translatableParagraphs,
      pdfUri: activePdfUri ?? undefined
    });
  };

  const handleTranslateMissing = () => {
    if (!currentPageText) return;
    const missing = findMissingTranslatableParagraphs(currentPageText.paragraphs, currentPageText.translations);
    if (missing.length === 0) return;
    useStore.setState({ isTranslating: true, suppressAutoTranslate: false });
    postMessage({
      type: 'translate-page',
      pageNumber: currentPageText.pageNumber,
      paragraphs: missing.map(para => ({
        id: para.id,
        text: protectTextWithPlaceholders(para.text)
      })),
      pdfUri: activePdfUri ?? undefined
    });
  };

  const handleRefreshText = () => {
    postMessage({
      type: 'refresh-page-text'
    });
  };

  const _handleMineruToggle = () => {
    if (mineruStatus === 'parsing') {
      return;
    }
    if (mineruStatus === 'done') {
      setMineruViewActive(!mineruViewActive);
    } else {
      if (activePdfUri) {
        postMessage({
          type: 'trigger-mineru-parse',
          pdfUri: activePdfUri
        });
        useStore.setState({ mineruStatus: 'parsing', mineruProgress: 0 });
      }
    }
  };

  const renderTableRow = (id: string, text: string, className: string) => {
    const cells = splitTableCells(text);
    const paraId = id.split('-')[0];
    if (cells.length <= 1) {
      return (
        <p key={id} className={className}>
          {renderTextWithHighlightsAndCitations(text, paraId, bibliography, highlights, handleHighlightClick, t)}
        </p>
      );
    }

    return (
      <div
        key={id}
        className={`${className} grid gap-x-4 gap-y-1 font-mono`}
        style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}
      >
        {cells.map((cell, idx) => (
          <span key={`${id}-${idx}`} className="block whitespace-pre-wrap break-words">
            {renderTextWithHighlightsAndCitations(cell, paraId, bibliography, highlights, handleHighlightClick, t)}
          </span>
        ))}
      </div>
    );
  };

  const wrapHoverableParagraph = (para: AnnotatedPara, child: JSX.Element) => {
    return (
      <div
        key={para.id}
        data-paragraph-id={para.id}
        onMouseEnter={(e) => {
          if (e.buttons === 1) return; // Do not hover while selecting/dragging
          handleParagraphHover(para.id);
        }}
        onMouseLeave={(e) => {
          if (e.buttons === 1) return; // Do not hover while selecting/dragging
          handleParagraphHover(null);
        }}
        onClick={(e) => handleParagraphClick(e, para.id)}
        className={`translation-tab-paragraph relative ${activeParagraphId === para.id ? 'active' : ''}`}
      >
        {child}
        {/* Inline glossary addition form */}
        {renderInlineGlossaryForm(para)}
        {/* Inline note/thought form */}
        {renderInlineNoteForm(para.id)}
      </div>
    );
  };

  const renderSnapshotFigure = (para: AnnotatedPara, fallbackAlt: string) => {
    if (para.lineMarker === 'formula-image') {
      return (
        <figure key={para.id} className="my-3 flex justify-center">
          <img
            src={para.imageDataUrl}
            alt={para.imageAlt || fallbackAlt}
            className="max-w-full h-auto rounded bg-white/95 px-2 py-1 border border-border/30 block"
          />
        </figure>
      );
    }
    return (
      <figure key={para.id} className="mb-4">
        <div className="relative">
          <img
            src={para.imageDataUrl}
            alt={para.imageAlt || fallbackAlt}
            className="w-full rounded border border-border/40 shadow-sm block"
          />
          {para.citationHotspots?.map((h, idx) => (
            <button
              key={`${para.id}-hotspot-${idx}-${h.key}`}
              type="button"
              data-jump-citation={h.key}
              aria-label={h.label}
              title={h.label}
              style={{
                left: `${h.x * 100}%`,
                top: `${h.y * 100}%`,
                width: `${h.width * 100}%`,
                height: `${h.height * 100}%`,
              }}
              className="absolute bg-transparent border-0 p-0 rounded-sm cursor-pointer hover:bg-primary/15 hover:ring-1 hover:ring-primary/50 transition-colors"
            />
          ))}
        </div>
      </figure>
    );
  };

  const renderOriginalParagraphNode = (para: AnnotatedPara, prevPara?: AnnotatedPara) => {
    if (para.blockType === 'authors' && para.text.trim()) {
      return (
        <p key={para.id} className="font-serif text-[11px] text-center leading-[1.5] text-secondary-foreground/80 mb-3">
          {renderEnglishParagraph(para)}
        </p>
      );
    }
    if (para.skipped && isCollapsibleNoiseSkip(para)) return null;
    if (para.blockType === 'formula' && para.text.trim()) {
      return (
        <p key={para.id} className="font-serif text-[13px] text-center leading-[1.6] text-foreground/90 py-1.5 px-3 my-2 rounded bg-muted/35 select-text">
          {renderEnglishParagraph(para)}
        </p>
      );
    }
    if (para.lineMarker === 'horizontal-rule') {
      return <hr key={para.id} className="border-0 border-t border-border/45 my-4" />;
    }
    if (para.imageDataUrl) {
      return renderSnapshotFigure(para, t('translation.tableImageAlt'));
    }
    if (para.skipped) {
      const h = Math.max(4, Math.min(220, para.height || para.fontSize || 12));
      return <div key={para.id} className="opacity-0 pointer-events-none" style={{ height: `${h}px` }} aria-hidden />;
    }
    const className = paraClass(para, 'en', prevPara);
    if (para.blockType === 'table') {
      return wrapHoverableParagraph(para, renderTableRow(`${para.id}-en`, para.text, className));
    }
    return wrapHoverableParagraph(para, <p className={className}>{renderEnglishParagraph(para)}</p>);
  };

  const renderPendingClickParagraph = (para: AnnotatedPara, sourceClass: string) => wrapHoverableParagraph(
    para,
    <div className="border-l-2 border-amber-500/75 pl-2.5 -ml-2.5 bg-amber-500/5 rounded-r-sm">
      <span
        role="status"
        aria-live="polite"
        className="inline-flex items-center gap-1.5 mb-1 rounded-full border border-amber-500/40 bg-amber-500/[0.12] px-2 py-0.5 font-sans text-[10px] leading-4 font-medium text-amber-700 dark:text-amber-300"
      >
        <Loader2 aria-hidden className="w-3 h-3 animate-spin" />
        {t('translation.translatingPara')}
      </span>
      <div className="opacity-60">
        {para.blockType === 'table'
          ? renderTableRow(`${para.id}-en`, para.text, sourceClass)
          : <p className={sourceClass}>{renderEnglishParagraph(para)}</p>}
      </div>
    </div>
  );

  const clickHint = (
    <span
      aria-hidden
      className="pointer-events-none absolute top-0.5 right-0.5 inline-flex items-center justify-center w-5 h-5 rounded bg-editor-bg/90 border border-border/60 text-primary shadow-xs transition-opacity duration-150 opacity-0 group-hover/clickpara:opacity-100"
    >
      <Languages className="w-3 h-3" />
    </span>
  );

  const renderTranslatedParagraphNode = (para: AnnotatedPara, prevPara?: AnnotatedPara) => {
    if (para.blockType === 'authors' && para.text.trim()) {
      return (
        <p key={para.id} className="font-serif text-[11px] text-center leading-[1.5] text-secondary-foreground/80 mb-3">
          {renderEnglishParagraph(para)}
        </p>
      );
    }
    if (para.skipped && isCollapsibleNoiseSkip(para)) return null;
    if (para.blockType === 'formula' && para.text.trim()) {
      return (
        <p key={para.id} className="font-serif text-[13px] text-center leading-[1.6] text-foreground/90 py-1.5 px-3 my-2 rounded bg-muted/35 select-text">
          {renderEnglishParagraph(para)}
        </p>
      );
    }
    if (para.lineMarker === 'horizontal-rule') {
      return <hr key={para.id} className="border-0 border-t border-border/45 my-4" />;
    }
    if (para.imageDataUrl) {
      return renderSnapshotFigure(para, t('translation.tableImageAlt'));
    }
    if (para.skipped) {
      const h = Math.max(4, Math.min(220, para.height || para.fontSize || 12));
      return <div key={para.id} className="opacity-0 pointer-events-none" style={{ height: `${h}px` }} aria-hidden />;
    }
    const className = paraClass(para, 'zh', prevPara);
    const translatedFull = currentPageText!.translations?.[para.id] || '';
    const isPendingClick = !translatedFull && translationTrigger === 'click' && pendingClickParaIds.includes(para.id);
    if (isPendingClick) return renderPendingClickParagraph(para, paraClass(para, 'en', prevPara));
    if (para.blockType === 'table') {
      return wrapHoverableParagraph(para, renderTableRow(`${para.id}-zh`, translatedFull || para.text, className));
    }
    // 流式进行中：尚未译出的段落显示淡色原文占位，译到后逐句浮现
    if (!translatedFull && isStreamingThisPage) {
      return wrapHoverableParagraph(
        para,
        <p className={`${className} opacity-40 animate-pulse`}>{renderEnglishParagraph(para)}</p>
      );
    }
    // 「点击翻译」模式下未翻译的段落：半透明排版原文安静占位（与左侧 1:1 对齐，悬停浮现轻图标，点击即译）
    if (!translatedFull && translationTrigger === 'click') {
      const enClassName = paraClass(para, 'en', prevPara);
      return wrapHoverableParagraph(
        para,
        <div
          className="group/clickpara relative rounded-sm transition-opacity duration-150 cursor-pointer opacity-45 hover:opacity-80"
          title={t('translation.clickToTranslatePara')}
        >
          <p className={enClassName}>{renderEnglishParagraph(para)}</p>
          {clickHint}
        </div>
      );
    }
    const translated = revealedTranslationFast(para.id, translatedFull);
    // 译文已到达但尚未放出第一句：骨架占位，避免空白闪烁
    if (translatedFull && !translated) {
      return wrapHoverableParagraph(
        para,
        <div className="flex flex-col gap-1.5 animate-pulse opacity-50 py-1" aria-hidden>
          <div className="h-2.5 bg-secondary/60 rounded w-11/12"></div>
          <div className="h-2.5 bg-secondary/60 rounded w-3/5"></div>
        </div>
      );
    }

    // 跨栏高亮/想法同步标记：左侧原文有划线/想法时，右侧纯译文边缘以 2px 暖琥珀竖条 + 可点「注」胶囊呼应
    const paraHighlights = highlights.filter(
      (h) => h.paragraphId === para.id && h.pageNumber === currentPageText?.pageNumber
    );
    const hasSyncedHighlight = paraHighlights.length > 0;
    const syncedNoteHl = paraHighlights.find((h) => h.note && h.note.trim());

    return wrapHoverableParagraph(
      para,
      <div className={hasSyncedHighlight ? 'border-l-2 border-amber-500/75 pl-2.5 -ml-2.5 transition-colors' : ''}>
        <p className={translated ? `${className} cz-para-appear` : className}>
          {renderChineseParagraph(para, translated)}
          {syncedNoteHl && (
            <button
              type="button"
              data-no-paragraph-click="true"
              title={syncedNoteHl.note || t('translation.syncedNoteHint')}
              onClick={(e) => {
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                handleHighlightClick(syncedNoteHl, rect, 'note');
              }}
              className="inline-flex items-center ml-1.5 px-1.5 py-0.5 text-[10px] font-sans font-medium leading-none rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/45 text-amber-700 dark:text-amber-300 cursor-pointer align-middle"
            >
              {t('renderer.noteBadge')}
            </button>
          )}
        </p>
      </div>
    );
  };

  const renderBilingualParagraphNode = (para: AnnotatedPara, prevPara?: AnnotatedPara) => {
    if (para.blockType === 'authors' && para.text.trim()) {
      return (
        <p key={para.id} className="font-serif text-[11px] text-left leading-[1.5] text-secondary-foreground/80 mb-2">
          {renderEnglishParagraph(para)}
        </p>
      );
    }
    if (para.skipped && isCollapsibleNoiseSkip(para)) return null;
    if (para.blockType === 'formula' && para.text.trim()) {
      return (
        <p key={para.id} className="font-serif text-[13px] text-center leading-[1.6] text-foreground/90 py-1.5 px-3 my-2 rounded bg-muted/35 select-text">
          {renderEnglishParagraph(para)}
        </p>
      );
    }
    if (para.lineMarker === 'horizontal-rule') {
      return <hr key={para.id} className="border-0 border-t border-border/45 my-4" />;
    }
    if (para.imageDataUrl) {
      return renderSnapshotFigure(para, t('translation.tableImageAlt'));
    }
    if (para.skipped) {
      const h = Math.max(4, Math.min(220, para.height || para.fontSize || 12));
      return <div key={para.id} className="opacity-0 pointer-events-none" style={{ height: `${h}px` }} aria-hidden />;
    }
    const translationFull = currentPageText!.translations?.[para.id];
    const translation = translationFull ? revealedTranslationFast(para.id, translationFull) : translationFull;
    const isPendingClick = !translationFull && translationTrigger === 'click' && pendingClickParaIds.includes(para.id);
    if (isPendingClick) return renderPendingClickParagraph(para, paraClass(para, 'bi-en', prevPara));
    const isClickIdle = !translationFull && translationTrigger === 'click' && !isStreamingThisPage;
    return wrapHoverableParagraph(
      para,
      <div
        className={`group/clickpara relative mb-2.5 pb-2 border-b border-border/20 last:border-0 transition-opacity duration-150 ${
          isClickIdle ? 'opacity-55 hover:opacity-85 cursor-pointer' : ''
        }`}
        title={isClickIdle ? t('translation.clickToTranslatePara') : undefined}
      >
        {para.blockType === 'table'
          ? renderTableRow(`${para.id}-en`, para.text, `${paraClass(para, 'bi-en', prevPara)} mb-1`)
          : (
            <p className={paraClass(para, 'bi-en', prevPara)}>
              {renderEnglishParagraph(para)}
            </p>
          )}
        {isClickIdle && clickHint}
        {translation ? (
          para.blockType === 'table'
            ? renderTableRow(`${para.id}-zh`, translation, `${paraClass(para, 'bi-zh', prevPara)} mt-0.5`)
            : (
              <p className={`${paraClass(para, 'bi-zh', prevPara)} mt-0.5 cz-para-appear`}>
                {renderChineseParagraph(para, translation)}
              </p>
            )
        ) : (isStreamingThisPage || (translationFull && !translation)) ? (
          <div className="mt-0.5 flex flex-col gap-1.5 animate-pulse opacity-50" aria-hidden>
            <div className="h-2.5 bg-secondary/60 rounded w-11/12"></div>
            <div className="h-2.5 bg-secondary/60 rounded w-3/5"></div>
          </div>
        ) : null}
      </div>
    );
  };

  const renderColumnBlock = (
    block: LayoutBlock,
    columnsCount: number,
    renderPara: (para: AnnotatedPara, prevPara?: AnnotatedPara) => JSX.Element | null
  ) => {
    const perColumn: AnnotatedPara[][] = Array.from({ length: columnsCount }, () => []);
    for (const para of block.paragraphs) {
      const col = getParagraphColumnIndex(para, columnsCount);
      if (col >= 0 && col < columnsCount) {
        perColumn[col].push(para);
      }
    }

    return (
      <div className="grid gap-5 w-full" style={{ gridTemplateColumns: `repeat(${columnsCount}, minmax(0, 1fr))` }}>
        {perColumn.map((colParas, colIdx) => (
          <div
            key={`col-${colIdx}`}
            className={colIdx > 0 ? 'flex flex-col border-l border-dashed border-border/40 pl-5' : 'flex flex-col'}
          >
            {colParas.map((para, idx) => renderPara(para, previousSemanticParagraph(colParas, idx)))}
          </div>
        ))}
      </div>
    );
  };

  // ── Render helpers for each mode ──

  const renderOriginalBlockLayout = () => {
    const hasColumnHints = annotatedParagraphs.some(
      p => (p.columnIndex !== undefined && p.columnIndex >= 0) || p.section === 'left' || p.section === 'right'
    );
    if (currentPageText!.columnsCount > 1 && hasColumnHints) {
      const blocks = groupParagraphsIntoBlocks(annotatedParagraphs, currentPageText!.columnsCount);
      return (
        <div className="select-text selection:bg-accent/30 break-words text-foreground animate-in fade-in duration-300 flex flex-col gap-3">
          {blocks.map((block, idx) => {
            if (block.type === 'single') {
              return (
                <div key={idx} className="w-full">
                  {block.paragraphs.map((para, i) => renderOriginalParagraphNode(para, previousSemanticParagraph(block.paragraphs, i)))}
                </div>
              );
            }
            return <div key={idx}>{renderColumnBlock(block, currentPageText!.columnsCount, renderOriginalParagraphNode)}</div>;
          })}
        </div>
      );
    }

    return (
      <div
        className="select-text selection:bg-accent/30 break-words text-foreground animate-in fade-in duration-300"
        style={{
          columnCount: currentPageText!.columnsCount > 1 ? currentPageText!.columnsCount : undefined,
          columnGap: '20px',
          columnRule: currentPageText!.columnsCount > 1 ? '1px dashed var(--border)' : undefined,
        }}
        >
        {annotatedParagraphs.map((para, i) => renderOriginalParagraphNode(para, previousSemanticParagraph(annotatedParagraphs, i)))}
      </div>
    );
  };

  const renderTranslationBlockLayout = () => {
    const hasColumnHints = annotatedParagraphs.some(
      p => (p.columnIndex !== undefined && p.columnIndex >= 0) || p.section === 'left' || p.section === 'right'
    );
    if (currentPageText!.columnsCount > 1 && hasColumnHints) {
      const blocks = groupParagraphsIntoBlocks(annotatedParagraphs, currentPageText!.columnsCount);
      return (
        <div className="select-text selection:bg-accent/30 break-words animate-in fade-in duration-300 flex flex-col gap-4">
          {blocks.map((block, idx) => {
            if (block.type === 'single') {
              return (
                <div key={idx} className="w-full">
                  {block.paragraphs.map((para, i) => renderTranslatedParagraphNode(para, previousSemanticParagraph(block.paragraphs, i)))}
                </div>
              );
            }
            return <div key={idx}>{renderColumnBlock(block, currentPageText!.columnsCount, renderTranslatedParagraphNode)}</div>;
          })}
        </div>
      );
    }

    return (
      <div
        className="select-text selection:bg-accent/30 break-words animate-in fade-in duration-300"
        style={{
          columnCount: currentPageText!.columnsCount > 1 ? currentPageText!.columnsCount : undefined,
          columnGap: '20px',
          columnRule: currentPageText!.columnsCount > 1 ? '1px dashed var(--border)' : undefined,
        }}
        >
        {annotatedParagraphs.map((para, i) => renderTranslatedParagraphNode(para, previousSemanticParagraph(annotatedParagraphs, i)))}
      </div>
    );
  };

  const renderBilingualBlockLayout = () => {
    const hasColumnHints = annotatedParagraphs.some(
      p => (p.columnIndex !== undefined && p.columnIndex >= 0) || p.section === 'left' || p.section === 'right'
    );
    if (currentPageText!.columnsCount > 1 && hasColumnHints) {
      const blocks = groupParagraphsIntoBlocks(annotatedParagraphs, currentPageText!.columnsCount);
      return (
        <div className="select-text selection:bg-accent/30 break-words animate-in fade-in duration-300 flex flex-col gap-4">
          {blocks.map((block, idx) => {
            if (block.type === 'single') {
              return (
                <div key={idx} className="w-full">
                  {block.paragraphs.map((para, i) => renderBilingualParagraphNode(para, previousSemanticParagraph(block.paragraphs, i)))}
                </div>
              );
            }
            return <div key={idx}>{renderColumnBlock(block, currentPageText!.columnsCount, renderBilingualParagraphNode)}</div>;
          })}
        </div>
      );
    }

    return (
      <div className="select-text selection:bg-accent/30 break-words animate-in fade-in duration-300">
        {annotatedParagraphs.map((para, i) => renderBilingualParagraphNode(para, previousSemanticParagraph(annotatedParagraphs, i)))}
      </div>
    );
  };
  const { openPreview, preview } = usePagePreview();
  const previewCaption = useStore(state => preview ? findTriageCaption(state.triageCaptions, preview.title) : undefined);
  const previewTranslation = useStore(state => previewCaption && state.triageCaptionTranslations[previewCaption.id]?.text);

  const handleArticleClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    
    // Handle highlight clicks
    const hlSpan = target.closest('[data-highlight-id]');
    if (hlSpan) {
      const hlId = hlSpan.getAttribute('data-highlight-id');
      const hl = highlights.find(h => h.id === hlId);
      if (hl) {
        e.stopPropagation();
        const rect = hlSpan.getBoundingClientRect();
        handleHighlightClick(hl, rect, target.closest('[data-note-badge]') ? 'note' : 'highlight');
        return;
      }
    }
    
    // Handle citation clicks: only open/pin the preview popover, never jump directly to a PDF page
    const citationSpan = target.closest('[data-jump-citation]');
    if (citationSpan) {
      const key = citationSpan.getAttribute('data-jump-citation')!;
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      const rect = citationSpan.getBoundingClientRect();
      dispatchCitationPopoverOpen({
        key,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
        pinned: true
      });
      return;
    }
    
    // Keep figure navigation inside the translation pane.
    const captionSpan = target.closest('[data-jump-caption]');
    if (captionSpan) {
      const query = captionSpan.getAttribute('data-jump-caption')!;
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      if (scrollToLocalCaption(e.currentTarget, captionSpan, query)) return;
      const caption = findTriageCaption(useStore.getState().triageCaptions, query);
      openPreview({
        type: 'request-figure-preview', query,
        pageNumber: caption?.pageNumber, pdfUri: activePdfUri ?? undefined
      });
      return;
    }
  };

  const renderMineruContent = (text: string, paraId: string) => {
    let processed = applyHighlightsToMineruText(text, paraId, highlights);
    processed = applyJumpLinksToMineruText(processed, bibliography);
    processed = renderMathInText(processed);
    const html = marked.parse(processed, { async: false }) as string;
    return (
      <div 
        dangerouslySetInnerHTML={{ __html: html }} 
        className="mineru-markdown-content text-left"
      />
    );
  };

  const renderOriginalMineruNode = (para: MineruPara) => {
    return wrapHoverableParagraph(
      { id: para.id, text: para.originalText, role: para.role === 'table' ? 'small' : para.role } as any,
      renderMineruContent(para.originalText, para.id)
    );
  };

  const renderTranslatedMineruNode = (para: MineruPara) => {
    const translationRaw = currentPageText!.translations?.[para.id] || '';
    const textToRender = translationRaw
      ? restoreMathAndCitationsFallback(translationRaw, para.originalText)
      : para.originalText;
    return wrapHoverableParagraph(
      { id: para.id, text: para.originalText, role: para.role === 'table' ? 'small' : para.role } as any,
      renderMineruContent(textToRender, para.id)
    );
  };

  const renderBilingualMineruNode = (para: MineruPara) => {
    const translationRaw = currentPageText!.translations?.[para.id] || '';
    const textToRender = translationRaw
      ? restoreMathAndCitationsFallback(translationRaw, para.originalText)
      : '';

    return wrapHoverableParagraph(
      { id: para.id, text: para.originalText, role: para.role === 'table' ? 'small' : para.role } as any,
      <div className="mb-2.5 pb-2 border-b border-border/20 last:border-0 text-left">
        <div className="mb-1 italic text-secondary-foreground/80 font-serif text-left">
          {renderMineruContent(para.originalText, para.id)}
        </div>
        {textToRender && (
          <div className="mt-0.5 text-foreground font-sans text-left">
            {renderMineruContent(textToRender, para.id)}
          </div>
        )}
      </div>
    );
  };

  const renderMineruLayout = () => {
    return (
      <div className="select-text selection:bg-accent/30 break-words text-foreground animate-in fade-in duration-300 flex flex-col gap-3 text-left">
        {mineruParas.map((para) => {
          if (layoutMode === 'original') return renderOriginalMineruNode(para);
          if (layoutMode === 'translation') return renderTranslatedMineruNode(para);
          return renderBilingualMineruNode(para);
        })}
      </div>
    );
  };
  return (
    <div className="flex flex-col gap-2.5 animate-in fade-in duration-200">
      {preview && <PagePreviewModal {...preview} text={previewCaption?.text || preview.text} translation={previewTranslation}
        figureContext={previewCaption || captionPatterns(preview.title).length ? {
          caption: previewCaption?.text || preview.text || preview.title,
          label: previewCaption?.label || preview.title,
          pageNumber: previewCaption?.pageNumber ?? preview.pageNumber
        } : undefined} />}
      {targetLanguageNotice && (
        <div className="flex items-start justify-between gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-relaxed text-amber-700">
          <span className="break-all">
            {targetLanguageNotice.kind === 'raw'
              ? targetLanguageNotice.message
              : targetLanguageNotice.kind === 'save-failed'
                ? t('settings.targetLanguage.notice.saveFailed', { language: getTargetLanguageDefinition(targetLanguageNotice.language).label })
                : t('settings.targetLanguage.notice.overridden', { language: getTargetLanguageDefinition(targetLanguageNotice.language).label })}
          </span>
          <button
            type="button"
            onClick={() => useStore.getState().clearTargetLanguageNotice()}
            className="text-amber-700/70 hover:text-amber-700 bg-transparent border-0 cursor-pointer p-0.5 flex-shrink-0"
            title={t('translation.dismiss')}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}
      {/* Minimalist Sub-bar (aligned with Stitch v2.1.5): [⚡|🖱] 简体中文 ▾ ... [双语] [···] [⤢] */}
      <div className="flex items-center justify-between gap-2 flex-nowrap">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className="inline-flex items-center bg-secondary/30 p-0.5 rounded-lg border border-border/50 shrink-0"
            role="group"
            aria-label={t('translation.trigger.auto')}
          >
            <button
              type="button"
              aria-label={t('translation.trigger.click')}
              aria-pressed={translationTrigger === 'click'}
              onClick={() => setTranslationTrigger('click')}
              className={`relative group/tip inline-flex items-center justify-center w-7 h-6 rounded-md cursor-pointer transition-all duration-150 ${
                translationTrigger === 'click'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-secondary-foreground hover:text-foreground'
              }`}
            >
              <MousePointerClick className="w-3.5 h-3.5" aria-hidden />
              <span
                aria-hidden
                className="absolute top-full left-0 mt-1.5 pointer-events-none whitespace-nowrap z-50 px-2 py-0.5 rounded bg-foreground text-background text-[11px] font-medium shadow-md opacity-0 group-hover/tip:opacity-100 group-focus-visible/tip:opacity-100 transition-opacity duration-75"
              >
                {t('translation.trigger.click')}
              </span>
            </button>
            <button
              type="button"
              aria-label={t('translation.trigger.auto')}
              aria-pressed={translationTrigger === 'auto'}
              onClick={() => setTranslationTrigger('auto')}
              className={`relative group/tip inline-flex items-center justify-center w-7 h-6 rounded-md cursor-pointer transition-all duration-150 ${
                translationTrigger === 'auto'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-secondary-foreground hover:text-foreground'
              }`}
            >
              <Zap className="w-3.5 h-3.5" aria-hidden />
              <span
                aria-hidden
                className="absolute top-full left-1/2 -translate-x-1/2 mt-1.5 pointer-events-none whitespace-nowrap z-50 px-2 py-0.5 rounded bg-foreground text-background text-[11px] font-medium shadow-md opacity-0 group-hover/tip:opacity-100 group-focus-visible/tip:opacity-100 transition-opacity duration-75"
              >
                {t('translation.trigger.auto')}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1 flex-shrink-0" title={t('translation.targetLanguage')}>
            <Languages className="w-3.5 h-3.5 text-secondary-foreground/70 flex-shrink-0" aria-hidden />
            <select
              id="translation-target-language"
              aria-label={t('translation.targetLanguageAria')}
              value={pendingTargetLanguage ?? targetLanguage}
              disabled={!!pendingLanguageRequestId}
              onChange={(e) => requestTargetLanguageSwitch(e.target.value)}
              className="h-7 px-2 text-[11px] font-semibold rounded-md border border-border/60 bg-secondary/30 text-editor-fg outline-none focus:border-primary disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {TARGET_LANGUAGES.map((def) => (
                <option key={def.code} value={def.code}>{def.label}</option>
              ))}
            </select>
          </div>
          {pendingLanguageRequestId && (
            <RefreshCw className="w-3 h-3 text-primary animate-spin flex-shrink-0" aria-label={t('translation.switching')} />
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            aria-pressed={layoutMode === 'bilingual'}
            title={t('translation.mode.bilingual')}
            onClick={() => handleSelectLayoutMode(layoutMode === 'bilingual' ? 'translation' : 'bilingual')}
            className={`h-7 px-2.5 rounded-md border text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors ${
              layoutMode === 'bilingual'
                ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                : 'border-border/50 bg-secondary/25 text-secondary-foreground hover:text-foreground hover:bg-secondary/45'
            }`}
          >
            {t('translation.bilingualShort')}
          </button>

          <div className="relative" data-more-actions-menu="true">
            <button
              type="button"
              aria-expanded={moreMenuOpen}
              aria-label={t('translation.moreActions')}
              title={t('translation.moreActions')}
              onClick={() => setMoreMenuOpen((v) => !v)}
              className={`h-7 w-7 rounded-md border flex items-center justify-center cursor-pointer transition-colors ${
                moreMenuOpen
                  ? 'border-primary/60 bg-secondary/60 text-foreground'
                  : 'border-border/50 bg-secondary/25 text-secondary-foreground hover:text-foreground hover:bg-secondary/45'
              }`}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
            {moreMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 z-50 w-56 rounded-lg border border-border bg-card shadow-xl p-2.5 flex flex-col gap-2 text-[11px] animate-in fade-in duration-100">
                <div className="flex flex-col gap-1">
                  <label htmlFor="translation-layout-profile" className="text-[11px] font-semibold text-secondary-foreground">
                    {t('translation.layoutProfile')}
                  </label>
                  <select
                    id="translation-layout-profile"
                    aria-label={t('translation.layoutProfile')}
                    value={layoutProfileState.selection}
                    onChange={(e) => {
                      postMessage({
                        type: 'set-layout-profile',
                        profile: e.target.value as typeof layoutProfileState.selection
                      });
                      setMoreMenuOpen(false);
                    }}
                    className="h-7 px-2 text-[11px] font-medium rounded-md border border-border bg-background text-foreground outline-none focus:border-primary cursor-pointer"
                  >
                    <option value="auto">
                      {t('translation.layoutProfile.autoWithDetected', {
                        label: t(`translation.layoutProfile.${layoutProfileState.resolved}` as const)
                      })}
                    </option>
                    <option value="biomed-2col">{t('translation.layoutProfile.biomed-2col')}</option>
                    <option value="cs-2col">{t('translation.layoutProfile.cs-2col')}</option>
                    <option value="preprint-1col">{t('translation.layoutProfile.preprint-1col')}</option>
                    <option value="dense-compact">{t('translation.layoutProfile.dense-compact')}</option>
                  </select>
                </div>
                <div className="h-px bg-border/50" />
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleTranslatePage();
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-foreground hover:bg-secondary/50 cursor-pointer border-0 bg-transparent transition-colors"
                >
                  <Languages className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span>{t('translation.retranslatePage')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleRefreshText();
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-foreground hover:bg-secondary/50 cursor-pointer border-0 bg-transparent transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-secondary-foreground shrink-0" />
                  <span>{t('translation.refreshTitle')}</span>
                </button>
                {experimentalOverlay && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleSelectLayoutMode(layoutMode === 'overlay' ? 'translation' : 'overlay');
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-foreground hover:bg-secondary/50 cursor-pointer border-0 bg-transparent transition-colors"
                  >
                    <span>{t('translation.mode.overlay')}</span>
                    {layoutMode === 'overlay' && <span className="text-[10px] text-primary font-bold">✓</span>}
                  </button>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            title={t('translation.fullscreenTitle')}
            className="h-7 w-7 rounded-md border border-border/50 bg-secondary/25 text-secondary-foreground hover:text-foreground hover:bg-secondary/45 active:scale-95 transition-all duration-150 cursor-pointer flex items-center justify-center flex-shrink-0"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
      {/* MinerU Parsing Progress Bar */}
      {/* {mineruStatus === 'parsing' && (
        <div className="bg-primary/5 border border-primary/20 rounded-lg p-2.5 flex flex-col gap-1.5 animate-in slide-in-from-top duration-200">
          <div className="flex justify-between items-center text-[10px] font-bold text-primary">
            <span className="flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-primary animate-pulse" />
              AI 正在重新排版公式与表格...
            </span>
            <span>{mineruProgress}%</span>
          </div>
          <div className="w-full bg-secondary h-1 rounded-full overflow-hidden">
            <div 
              className="bg-primary h-full transition-all duration-300 rounded-full" 
              style={{ width: `${mineruProgress}%` }}
            />
          </div>
        </div>
      )} */}

      {/* MinerU Parsing Failure Warning */}
      {/* {mineruStatus === 'failed' && (
        <div className="bg-error/5 border border-error/20 rounded-lg p-2.5 flex flex-col gap-1.5 text-[10px] text-error font-semibold animate-in slide-in-from-top duration-200">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1">
              AI 排版重构失败，已自动使用标准排版
            </span>
            <div className="flex items-center gap-2">
              <button 
                onClick={_handleMineruToggle}
                className="text-[9px] underline hover:text-error-hover bg-transparent border-0 cursor-pointer font-bold"
              >
                重试
              </button>
              <button 
                onClick={() => useStore.setState({ mineruStatus: 'idle', mineruError: null })}
                className="text-[9px] underline hover:text-error-hover bg-transparent border-0 cursor-pointer"
              >
                忽略
              </button>
            </div>
          </div>
          {mineruError && (
            <div className="text-[9px] opacity-90 font-mono break-all border-t border-error/15 pt-1.5 leading-relaxed">
              <strong>错误原由:</strong> {mineruError}
            </div>
          )}
        </div>
      )} */}

      {/* Partial failure banner: some paragraphs translated, some failed */}
      {error && (pageHasTranslations || isStreamingThisPage) && (
        <div className="bg-error/5 border border-error/20 rounded-lg p-2.5 flex items-start justify-between gap-2 text-[10px] text-error font-semibold animate-in slide-in-from-top duration-200">
          <span className="break-all leading-relaxed">{error}</span>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {missingParagraphs.length > 0 && (
              <button
                onClick={handleTranslateMissing}
                disabled={isStreamingThisPage}
                className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 bg-secondary/30 border border-border/50 text-secondary-foreground hover:text-foreground hover:bg-secondary/50 rounded cursor-pointer transition-colors duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t('translation.retryMissing', { count: missingParagraphs.length })}
              </button>
            )}
            <button
              onClick={() => useStore.setState({ translationError: '' })}
              title={t('translation.dismissError')}
              className="bg-transparent border-0 cursor-pointer text-error/70 hover:text-error flex-shrink-0 p-0.5"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* The Academic PDF Paper Sheet */}
      <article
        onClick={handleArticleClick}
        className={`relative bg-editor-bg border border-border/80 shadow-md rounded-md p-4 min-h-[300px] flex flex-col justify-between transition-all duration-300 ${
          hoverHighlightStyle === 'bar' ? 'hover-highlight-bar' : 'hover-highlight-overlay'
        }`}
      >

        {/* Compact Page Header：仅保留页码与状态徽章/补译按钮，去掉装饰英文页眉 */}
        <div className="flex justify-between items-center gap-2 mb-2">
          <span className="text-[8px] font-mono tracking-wide text-secondary-foreground/50">
            {currentPageText && t('translation.header.page', { page: currentPageText.pageNumber })}
          </span>
          <div className="flex items-center gap-2">
            {isStreamingThisPage && layoutMode !== 'original' && layoutMode !== 'overlay' && pageStreaming ? (
              <span className="inline-flex items-center gap-1 text-[8px] font-bold px-1.5 py-0.5 bg-primary/10 border border-primary/20 text-primary rounded">
                <RefreshCw className="w-2 h-2 animate-spin" />
                {t('translation.status.translating', { current: pageStreaming.current, total: pageStreaming.total })}
              </span>
            ) : pageHasTranslations &&
              layoutMode !== 'original' &&
              layoutMode !== 'overlay' &&
              (translationTrigger !== 'click' || missingParagraphs.length === 0) ? (
              <span className="inline-flex items-center gap-1 text-[8px] font-bold px-1.5 py-0.5 bg-primary/10 border border-primary/20 text-primary rounded">
                {t('translation.status.translated')}
              </span>
            ) : null}
            {pageHasTranslations &&
              !isStreamingThisPage &&
              translationTrigger !== 'click' &&
              layoutMode !== 'original' &&
              layoutMode !== 'overlay' &&
              missingParagraphs.length > 0 && (
              <button
                onClick={handleTranslateMissing}
                className="inline-flex items-center gap-1 text-[8px] font-bold px-1.5 py-0.5 bg-secondary/30 border border-border/50 text-secondary-foreground hover:text-foreground hover:bg-secondary/50 rounded cursor-pointer transition-colors duration-150"
              >
                {t('translation.retryMissing', { count: missingParagraphs.length })}
              </button>
            )}
          </div>
        </div>

        {/* Main Document Content */}
        <div className="flex-1 flex flex-col justify-start">
          {currentPageText && layoutMode === 'overlay' ? (
            <PageOverlayView
              pageNumber={currentPageText.pageNumber}
              pageImageDataUrl={currentPageText.pageImageDataUrl}
              pageWidth={currentPageText.pageWidth}
              pageHeight={currentPageText.pageHeight}
              paragraphs={annotatedParagraphs}
              translations={currentPageText.translations}
              activeParagraphId={activeParagraphId}
              loading={loading}
              streaming={isStreamingThisPage}
              streamingProgress={isStreamingThisPage ? pageStreaming : null}
              error={error}
              pageHasTranslations={pageHasTranslations}
              missingCount={missingParagraphs.length}
              onHover={handleParagraphHover}
              onParagraphClick={handleParagraphClick}
              onTranslatePage={handleTranslatePage}
              onTranslateMissing={handleTranslateMissing}
              onRefreshText={handleRefreshText}
              onFallbackToStreaming={() => setLayoutMode('translation')}
              renderTranslation={(para, translation) => renderChineseParagraph(para, translation)}
            />
          ) : loading && !isStreamingThisPage && !pageHasTranslations ? (
            <div className="flex-grow flex flex-col items-center justify-center py-16 text-center animate-in fade-in duration-300">
              <div className="relative mb-6">
                {/* Spinning Outer Ring */}
                <div className="w-12 h-12 rounded-full border-2 border-primary/20 border-t-primary animate-spin"></div>
                {/* Center Icon */}
                <Compass className="w-5 h-5 text-primary absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 opacity-80" />
              </div>
              <h3 className="font-zhSerif text-sm font-bold text-foreground mb-1 animate-pulse">
                {t('translation.loading.title', { page: currentPageText?.pageNumber || 1 })}
              </h3>
              <p className="text-[11px] text-secondary-foreground/60 max-w-[220px] leading-relaxed mb-6">
                {t('translation.loading.desc')}
              </p>
              {/* Skeleton placeholder underneath */}
              <div className="flex flex-col gap-3.5 py-2 animate-pulse w-full max-w-xs opacity-40">
                <div className="h-3 bg-secondary/50 rounded w-11/12"></div>
                <div className="h-3 bg-secondary/50 rounded w-full"></div>
                <div className="h-3 bg-secondary/50 rounded w-4/5"></div>
              </div>
            </div>
          ) : error && !isStreamingThisPage && !pageHasTranslations ? (
            // 只有整页一无所获时才用错误页占满；部分失败时保留已译内容，错误提示见下方横幅
            <div className="p-3.5 rounded bg-error/10 border border-error/20 text-error text-xs leading-relaxed font-mono">
              {error}
            </div>
          ) : currentPageText ? (
            isMineruActiveView ? (
              layoutMode === 'original' ? (
                renderMineruLayout()
              ) : !pageHasTranslations && !isStreamingThisPage && translationTrigger !== 'click' ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4 animate-in fade-in duration-300">
                  <Languages className="w-12 h-12 mb-4 text-primary/70 stroke-[1.2]" />
                  <h3 className="font-zhSerif text-base font-bold text-foreground mb-2">{t('translation.mineru.title')}</h3>
                  <p className="text-xs text-secondary-foreground/70 max-w-[240px] leading-relaxed mb-6">
                    {t('translation.mineru.desc', { page: currentPageText.pageNumber })}
                  </p>
                  <button
                    onClick={handleTranslatePage}
                    className="px-5 py-2 text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/95 active:scale-[0.98] rounded-lg shadow-md cursor-pointer transition-all duration-150 inline-flex items-center gap-2"
                  >
                    <Languages className="w-3.5 h-3.5" />
                    {t('translation.cta.translate')}
                  </button>
                </div>
              ) : (
                renderMineruLayout()
              )
            ) : (
              layoutMode === 'original' ? (
                annotatedParagraphs.length > 0 ? (
                  renderOriginalBlockLayout()
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center text-center py-10 opacity-70">
                    <FileCheck className="w-12 h-12 mb-3 text-secondary-foreground/40 stroke-[1.2]" />
                    <h3 className="font-zhSerif text-sm font-bold text-foreground mb-1">{t('translation.noText.title')}</h3>
                    <p className="text-[11px] text-secondary-foreground/60 max-w-[200px] leading-relaxed">
                      {t('translation.noText.desc')}
                    </p>
                  </div>
                )
              ) : !pageHasTranslations && !isStreamingThisPage && translationTrigger !== 'click' ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4 animate-in fade-in duration-300">
                  <Languages className="w-12 h-12 mb-4 text-primary/70 stroke-[1.2]" />
                  <h3 className="font-zhSerif text-base font-bold text-foreground mb-2">{t('translation.cta.title')}</h3>
                  <p className="text-xs text-secondary-foreground/70 max-w-[240px] leading-relaxed mb-6">
                    {t('translation.cta.desc', { page: currentPageText.pageNumber })}
                  </p>
                  <button
                    onClick={handleTranslatePage}
                    className="px-5 py-2 text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/95 active:scale-[0.98] rounded-lg shadow-md cursor-pointer transition-all duration-150 inline-flex items-center gap-2"
                  >
                    <Languages className="w-3.5 h-3.5" />
                    {t('translation.cta.translate')}
                  </button>
                </div>
              ) : layoutMode === 'translation' ? (
                renderTranslationBlockLayout()
              ) : (
                renderBilingualBlockLayout()
              )
            )
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 opacity-70">
              <FileCheck className="w-12 h-12 mb-3 text-secondary-foreground/40 stroke-[1.2]" />
              <h3 className="font-zhSerif text-sm font-bold text-foreground mb-1">{t('translation.welcome.title')}</h3>
              <p className="text-[11px] text-secondary-foreground/60 max-w-[200px] leading-relaxed">
                {t('translation.welcome.desc')}
              </p>
            </div>
          )}
        </div>

        {/* Page Footer */}
        <div className="flex justify-between items-center border-t border-border/30 pt-2 mt-3 text-[8px] font-mono text-secondary-foreground/40">
          <span>{t('translation.footer.service')}</span>
          <span>{t('translation.footer.page', { page: currentPageText?.pageNumber || 1 })}</span>
        </div>

        {/* Selection Bubble (WeChat Read Capsule Menu) */}
        {bubbleCoords && (
          <div
            className="absolute z-[1000] flex items-center whitespace-nowrap bg-zinc-950 text-zinc-100 rounded-full shadow-xl text-[11px] font-semibold cursor-pointer transition-all duration-150 transform -translate-x-1/2 scale-100 hover:scale-[1.02] select-none border border-zinc-800 divide-x divide-zinc-800/80 p-0.5"
            style={{
              left: `${bubbleCoords.x}px`,
              top: `${bubbleCoords.y}px`
            }}
            onMouseDown={(e) => e.preventDefault()}
            onMouseUp={(e) => e.stopPropagation()}
          >
            {/* Action 1: Highlight */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleAddHighlight('yellow');
              }}
              title={t('selection.highlightTitle')}
              className="px-2.5 py-1 flex items-center gap-1 whitespace-nowrap shrink-0 text-zinc-200 hover:text-primary active:scale-95 transition-all duration-150 cursor-pointer border-0 bg-transparent font-sans"
            >
              <Highlighter className="w-3.5 h-3.5 shrink-0" />
              <span>{t('selection.highlight')}</span>
            </button>

            {/* Action 2: Add Note */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleAddNoteFromBubble();
              }}
              title={t('selection.noteTitle')}
              className="px-2.5 py-1 flex items-center gap-1 whitespace-nowrap shrink-0 text-zinc-200 hover:text-primary active:scale-95 transition-all duration-150 cursor-pointer border-0 bg-transparent font-sans"
            >
              <MessageSquareText className="w-3.5 h-3.5 shrink-0" />
              <span>{t('selection.note')}</span>
            </button>

            {/* Action 3: AI Explain */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleAiExplainFromBubble();
              }}
              title={t('selection.explainTitle')}
              className="px-2.5 py-1 flex items-center gap-1 whitespace-nowrap shrink-0 text-zinc-200 hover:text-primary active:scale-95 transition-all duration-150 cursor-pointer border-0 bg-transparent font-sans"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{t('selection.explain')}</span>
            </button>

            {/* Action 5: Save Glossary */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleAddFromBubble();
              }}
              title={t('selection.glossaryTitle')}
              className="px-2.5 py-1 flex items-center gap-1 whitespace-nowrap shrink-0 text-zinc-200 hover:text-primary active:scale-95 transition-all duration-150 cursor-pointer border-0 bg-transparent font-sans"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span>{t('selection.glossary')}</span>
            </button>

            {/* Action 6: Copy Text */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const textToCopy = selectedText;
                if (navigator.clipboard?.writeText) {
                  navigator.clipboard.writeText(textToCopy).catch(() => {
                    const ta = document.createElement('textarea');
                    ta.value = textToCopy;
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    try { document.execCommand('copy'); } catch { /* ignore */ }
                    document.body.removeChild(ta);
                  });
                }
                setBubbleCoords(null);
                window.getSelection()?.removeAllRanges();
              }}
              title={t('selection.copyTitle')}
              className="px-2.5 py-1 flex items-center gap-1 whitespace-nowrap shrink-0 text-zinc-200 hover:text-primary active:scale-95 transition-all duration-150 cursor-pointer border-0 bg-transparent font-sans"
            >
              <Copy className="w-3.5 h-3.5 shrink-0" />
              <span>{t('selection.copy')}</span>
            </button>
          </div>
        )}

        {/* Highlight / Note Action Picker */}
        {activeHighlightAction && (() => {
          const liveHighlight = highlights.find((h) => h.id === activeHighlightAction.highlight.id);
          if (!liveHighlight) return null;
          const openBelow = activeHighlightAction.rect.y < 120;
          const isNoteMode = activeHighlightAction.mode === 'note';
          return (
            <div
              data-highlight-action-popover="true"
              className="absolute z-[1010] flex flex-col bg-zinc-950 text-zinc-100 rounded-lg shadow-xl text-[10px] font-bold p-2.5 border border-zinc-800 select-none animate-in fade-in duration-100 font-sans max-w-[280px]"
              style={{
                left: `${activeHighlightAction.rect.x}px`,
                top: openBelow
                  ? `${activeHighlightAction.rect.y + activeHighlightAction.rect.height + 8}px`
                  : `${activeHighlightAction.rect.y}px`,
                transform: openBelow ? 'translateX(-50%)' : 'translate(-50%, -100%)',
                marginTop: openBelow ? '0px' : '-10px'
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {isNoteMode && liveHighlight.note && (
                <div className="mb-2 pb-2 border-b border-zinc-800/80 max-h-28 overflow-y-auto subtle-scrollbar text-[11px] font-normal text-zinc-100 leading-relaxed whitespace-pre-wrap break-words select-text">
                  {liveHighlight.note}
                </div>
              )}
              {!isNoteMode && (
                <div className="flex gap-2 justify-center mb-1.5 pb-1.5 border-b border-zinc-800/80">
                  {(['yellow', 'green', 'blue', 'purple'] as const).map(color => (
                    <button
                      key={color}
                      onClick={() => handleChangeHighlightColor(liveHighlight.id, color)}
                      className={`w-3.5 h-3.5 rounded-full border transition-all cursor-pointer ${
                        color === 'yellow' ? 'bg-amber-400 border-amber-500' :
                        color === 'green' ? 'bg-emerald-400 border-emerald-500' :
                        color === 'blue' ? 'bg-sky-400 border-sky-500' :
                        'bg-purple-400 border-purple-500'
                      } ${liveHighlight.color === color ? 'scale-125 ring-2 ring-zinc-100' : 'hover:scale-110'}`}
                    />
                  ))}
                </div>
              )}
              <div className="flex gap-1.5 items-center justify-center whitespace-nowrap">
                <button
                  onClick={() => {
                    setNoteEditingTarget({
                      id: liveHighlight.id,
                      pdfUri: liveHighlight.pdfUri,
                      pageNumber: liveHighlight.pageNumber,
                      paragraphId: liveHighlight.paragraphId,
                      text: liveHighlight.text,
                      color: liveHighlight.color
                    });
                    setNoteText(liveHighlight.note || '');
                    setActiveHighlightAction(null);
                  }}
                  className="px-2 py-1 bg-zinc-800 hover:bg-zinc-700 rounded text-zinc-200 cursor-pointer flex items-center gap-1 border-0 whitespace-nowrap"
                >
                  <MessageSquareText className="w-2.5 h-2.5 shrink-0" />
                  <span>{t(isNoteMode || liveHighlight.note ? 'highlightPicker.editNote' : 'highlightPicker.note')}</span>
                </button>
                {(isNoteMode || liveHighlight.color !== 'none') && (
                  <button
                    onClick={() => isNoteMode
                      ? handleDeleteNote(liveHighlight)
                      : handleDeleteHighlight(liveHighlight)
                    }
                    className="px-2 py-1 bg-red-950/80 hover:bg-red-900 border border-red-800/40 rounded text-red-200 cursor-pointer flex items-center gap-1 whitespace-nowrap"
                  >
                    <Trash2 className="w-2.5 h-2.5 shrink-0" />
                    <span>{t(isNoteMode ? 'highlightPicker.removeNote' : 'highlightPicker.remove')}</span>
                  </button>
                )}
                <button
                  onClick={() => setActiveHighlightAction(null)}
                  className="px-1.5 py-1 bg-zinc-900 hover:bg-zinc-800 rounded text-zinc-400 cursor-pointer border-0 flex items-center justify-center"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            </div>
          );
        })()}

        {/* Overlay 模式下的想法 / 术语浮动表单（流式模式挂载在段落内部，覆层模式挂载于此） */}
        {layoutMode === 'overlay' && (noteEditingTarget || addingGlossaryParaId) && (() => {
          const glossaryPara = addingGlossaryParaId
            ? annotatedParagraphs.find((p) => p.id === addingGlossaryParaId)
            : undefined;
          return (
            <div className="fixed bottom-3 left-3 right-3 z-[1025] max-w-[540px] mx-auto shadow-2xl">
              {noteEditingTarget && renderInlineNoteForm(noteEditingTarget.paragraphId)}
              {glossaryPara && renderInlineGlossaryForm(glossaryPara)}
            </div>
          );
        })()}



        {/* AI Explanation Slide-up Drawer */}
        {aiExplanation && (
          <div className="fixed bottom-0 left-0 right-0 z-[1030] bg-zinc-950 text-zinc-100 border-t border-zinc-800 shadow-2xl p-4 animate-in slide-in-from-bottom duration-300 rounded-t-xl select-text">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2 mb-2">
              <span className="text-xs font-bold text-primary flex items-center gap-1.5 font-sans">
                <Sparkles className="w-3.5 h-3.5 text-primary animate-pulse" /> {t('ai.title')}
              </span>
              <button
                onClick={() => setAiExplanation(null)}
                className="text-zinc-400 hover:text-zinc-100 bg-transparent border-0 cursor-pointer p-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            
            <div className="max-h-[55vh] overflow-y-auto overscroll-contain mb-3">
              <p className="text-[10px] text-zinc-400 italic mb-2 font-serif border-l-2 border-zinc-800 pl-2">
                {t('ai.original', { text: aiExplanation.text })}
              </p>
              {aiExplanation.loading ? (
                <div className="flex items-center gap-2 py-4 justify-center">
                  <div className="w-4 h-4 rounded-full border border-primary/20 border-t-primary animate-spin"></div>
                  <span className="text-xs text-zinc-400 font-sans animate-pulse">{t('ai.loading')}</span>
                </div>
              ) : aiExplanation.error ? (
                <div className="text-red-400 text-xs py-2 font-mono">
                  {aiExplanation.errorCode === 'no-llm-and-mt'
                    ? t('ai.error.noLlmAndMt', { detail: aiExplanation.errorDetail ?? '' })
                    : aiExplanation.error}
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {(aiExplanation.noticeCode || aiExplanation.notice) && (
                    <div className="text-[10.5px] leading-relaxed text-amber-400/90 font-sans border border-amber-500/30 bg-amber-500/10 rounded px-2 py-1.5">
                      {aiExplanation.noticeCode === 'no-llm'
                        ? t('ai.notice.noLlm')
                        : aiExplanation.noticeCode === 'llm-failed'
                          ? t('ai.notice.llmFailed', { detail: aiExplanation.noticeDetail ?? '' })
                          : aiExplanation.notice}
                    </div>
                  )}
                  {aiExplanation.translation && (
                    <div>
                      <div className="text-[10px] text-zinc-500 font-sans mb-0.5">{t('ai.translation')}</div>
                      <div className="text-[12px] leading-relaxed font-zhSerif whitespace-pre-wrap">
                        {aiExplanation.translation}
                      </div>
                    </div>
                  )}
                  {aiExplanation.result && (
                    <div>
                      <div className="text-[10px] text-zinc-500 font-sans mb-0.5">{t('ai.explanation')}</div>
                      <div className="text-[11.5px] leading-relaxed font-serif whitespace-pre-wrap">
                        {aiExplanation.result}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {!aiExplanation.loading && (
                <PaperFollowUp explanation={aiExplanation} openPreview={openPreview} onClose={() => setAiExplanation(null)} />
              )}
            </div>

            {!aiExplanation.loading && !aiExplanation.error && (() => {
              const canSaveGlossary = isGlossaryCandidate(aiExplanation.text);
              return (
                <>
                  {canSaveGlossary && aiGlossaryOpen && (
                  <div className="mb-2.5 p-2.5 rounded-lg border border-zinc-800 bg-zinc-900/90 flex flex-col gap-2">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[9px] text-zinc-400 mb-0.5 font-sans">{t('ai.sourceLabel')}</label>
                        <input
                          type="text"
                          value={glossarySource}
                          onChange={(e) => setGlossarySource(e.target.value)}
                          className="w-full px-2 py-1 text-[11px] rounded bg-zinc-950 border border-zinc-700 text-zinc-100 outline-none focus:border-primary"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] text-zinc-400 mb-0.5 font-sans">{t('ai.targetLabel')}</label>
                        <input
                          type="text"
                          value={glossaryTarget}
                          onChange={(e) => setGlossaryTarget(e.target.value)}
                          className="w-full px-2 py-1 text-[11px] rounded bg-zinc-950 border border-zinc-700 text-zinc-100 outline-none focus:border-primary"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={glossaryCategory}
                        onChange={(e) => setGlossaryCategory(e.target.value)}
                        placeholder={t('ai.categoryPlaceholder')}
                        className="flex-1 px-2 py-1 text-[10px] rounded bg-zinc-950 border border-zinc-700 text-zinc-200 outline-none focus:border-primary"
                      />
                      <button
                        type="button"
                        onClick={() => setAiGlossaryOpen(false)}
                        className="px-2 py-1 text-[10px] bg-zinc-800 hover:bg-zinc-700 rounded text-zinc-300 cursor-pointer border-0 font-sans"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        disabled={!glossarySource.trim() || !glossaryTarget.trim()}
                        onClick={() => {
                          if (!glossarySource.trim() || !glossaryTarget.trim()) return;
                          postMessage({
                            type: 'add-term',
                            source: glossarySource.trim(),
                            target: glossaryTarget.trim(),
                            category: glossaryCategory.trim(),
                            targetLang: targetLanguage
                          });
                          setAiGlossaryOpen(false);
                          setAiGlossarySaved(true);
                        }}
                        className="px-2.5 py-1 text-[10px] bg-primary text-primary-foreground hover:bg-primary/95 rounded cursor-pointer font-bold border-0 font-sans disabled:opacity-40"
                      >
                        {t('ai.saveGlossary')}
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex gap-2 justify-end border-t border-zinc-900 pt-2">
                  <button
                    onClick={() => {
                      const copyText = [aiExplanation.translation, aiExplanation.result].filter(Boolean).join('\n\n');
                      navigator.clipboard.writeText(copyText);
                    }}
                    className="px-2.5 py-1 text-[10px] bg-zinc-800 hover:bg-zinc-700 rounded text-zinc-300 cursor-pointer border-0 font-sans"
                  >
                    {t('ai.copy')}
                  </button>
                  {canSaveGlossary && (
                    <button
                      onClick={() => {
                        if (aiGlossaryOpen) {
                          setAiGlossaryOpen(false);
                          return;
                        }
                        const text = aiExplanation.text;
                        const target = aiExplanation.translation || aiExplanation.result || '';
                        setGlossarySource(text);
                        setGlossaryTarget(target.slice(0, 80));
                        setAiGlossaryOpen(true);
                        setAiGlossarySaved(false);
                      }}
                      className="px-2.5 py-1 text-[10px] bg-primary text-primary-foreground hover:bg-primary/95 rounded cursor-pointer font-bold border-0 font-sans"
                    >
                      {aiGlossarySaved ? t('ai.saved') : aiGlossaryOpen ? t('ai.collapse') : t('ai.term')}
                    </button>
                  )}
                </div>
              </>
              );
            })()}
          </div>
        )}
      </article>
    </div>
  );
};
