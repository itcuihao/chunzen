import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type { FigurePreviewRequest, FigurePreviewResult } from '../../../types/messages';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { onMessage, postMessage } from '../vscode';

interface PagePreviewProps {
  title: string;
  pageNumber?: number;
  text?: string;
  translation?: string;
  dataUrl?: string;
  loading: boolean;
  errorReason?: string;
  onClose: () => void;
}

let nextRequestId = Date.now();

export function usePagePreview() {
  const pdfUri = useStore(state => state.activePdfUri);
  const pageNumber = useStore(state => state.currentPageText?.pageNumber);
  const activeTab = useStore(state => state.activeTab);
  const [preview, setPreview] = useState<{
    request: FigurePreviewRequest;
    result?: FigurePreviewResult;
    text?: string;
  } | null>(null);

  useLayoutEffect(() => { setPreview(null); }, [pdfUri, pageNumber, activeTab]);
  useEffect(() => onMessage(msg => {
    if (msg.type === 'pdf-hover' && msg.scroll) {
      setPreview(null);
    } else if (msg.type === 'figure-preview-result' || msg.type === 'dismiss-page-preview') {
      setPreview(current => {
        if (!current || current.request.requestId !== msg.requestId || current.request.pdfUri !== msg.pdfUri) return current;
        if (msg.type === 'dismiss-page-preview') return null;
        return current.result ? current : { ...current, result: msg };
      });
    }
  }), []);

  function openPreview(target: Omit<FigurePreviewRequest, 'requestId'>, text?: string) {
    const request = { ...target, requestId: ++nextRequestId };
    setPreview({ request, text });
    postMessage(request);
  }

  const onClose = useCallback(() => setPreview(null), []);
  const result = preview?.result;
  const props: PagePreviewProps | null = preview && {
    title: preview.request.query,
    pageNumber: result?.pageNumber ?? preview.request.pageNumber,
    text: preview.text || result?.text,
    dataUrl: result?.ok ? result.dataUrl : undefined,
    loading: !result,
    errorReason: result?.reason,
    onClose
  };
  return { openPreview, preview: props };
}

export function PagePreviewModal({ title, pageNumber, text, translation, dataUrl, loading, errorReason, onClose }: PagePreviewProps) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [phase, setPhase] = useState<'entering' | 'open' | 'closing'>('entering');
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const visible = phase === 'open';

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPhase(prev => prev === 'entering' ? 'open' : prev));
    });
    return () => {
      cancelAnimationFrame(frame);
      node.close();
    };
  }, []);

  useEffect(() => {
    if (phase !== 'closing') return;
    const timer = window.setTimeout(onClose, 140);
    return () => window.clearTimeout(timer);
  }, [phase, onClose]);

  function close() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) onClose();
    else setPhase('closing');
  }

  const duration = phase === 'closing' ? 'duration-[140ms]' : 'duration-200';
  return (
    <dialog ref={dialog} aria-label={title} onCancel={e => { e.preventDefault(); close(); }}
      onClick={e => { if (e.target === e.currentTarget) close(); }}
      className="fixed inset-0 m-0 h-full w-full max-h-none max-w-none border-0 bg-transparent backdrop:bg-transparent open:flex items-center justify-center p-3 text-editor-fg text-xs">
      <div aria-hidden="true" className={`pointer-events-none absolute inset-0 bg-[#24170f]/40 backdrop-blur-[2px] transition-opacity ease-out motion-reduce:transition-none ${duration} ${visible ? 'opacity-100' : 'opacity-0'}`} />
      <div className={`relative flex flex-col w-full max-w-3xl h-full rounded-xl border border-amber-600/30 bg-editor-bg shadow-2xl overflow-hidden transition-[opacity,transform] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:transform-none ${duration} ${visible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-2 scale-[0.98]'}`}>
        <header className="flex shrink-0 items-center gap-2 border-b border-amber-600/20 bg-amber-500/10 px-3 py-2">
          <h2 className="truncate font-semibold text-sm">{title}</h2>
          {pageNumber && <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-800 dark:text-amber-200">
            {t('translation.figurePreview.page', { page: pageNumber })}
          </span>}
          <button type="button" aria-label={t('translation.figurePreview.close')} onClick={close}
            className="ml-auto rounded-md p-1.5 hover:bg-amber-500/15"><X size={16} /></button>
        </header>
        <div className="cz-thin-scroll min-h-0 overflow-y-auto overscroll-contain p-3">
          {loading ? (
            <div role="status" className="flex justify-center items-center gap-2 py-8">
              <Loader2 size={16} className="motion-safe:animate-spin text-amber-600" />{t('translation.figurePreview.loading')}
            </div>
          ) : dataUrl && !failed ? (
            <img src={dataUrl} alt={title} onLoad={() => setLoaded(true)} onError={() => setFailed(true)}
              className={`mx-auto max-w-full rounded border border-border transition-opacity duration-200 motion-reduce:transition-none ${loaded ? 'opacity-100' : 'opacity-0'}`} />
          ) : (
            <p role="alert" className="text-center py-8">{errorReason === 'not-found'
              ? t('translation.figurePreview.notFound') : t('translation.figurePreview.error')}</p>
          )}
          {(!loading && (!dataUrl || loaded || failed)) && (text || translation) && (
            <div className="mt-3 space-y-1.5 leading-relaxed break-words">
              {text && <p>{text}</p>}
              {translation && <p className="border-l-2 border-amber-500/60 pl-2">{translation}</p>}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
