import { FunctionComponent, ReactNode, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Eye, Languages, RefreshCw } from 'lucide-react';
import type { AnnotatedPara } from '../paragraphLayout';
import { computeOverlayBoxStyle, isOverlayEligible, type OverlayBBox } from '../overlayLayout';
import { useI18n } from '../i18n';

export type OverlayAnnotatedPara = AnnotatedPara & {
  bbox?: OverlayBBox;
  fontSizeRatio?: number;
};

export interface PageOverlayViewProps {
  pageNumber: number;
  pageImageDataUrl?: string;
  pageWidth?: number;
  pageHeight?: number;
  paragraphs: OverlayAnnotatedPara[];
  translations?: Record<string, string>;
  activeParagraphId: string | null;
  loading: boolean;
  streaming: boolean;
  streamingProgress?: { current: number; total: number } | null;
  error: string;
  pageHasTranslations: boolean;
  missingCount: number;
  onHover: (id: string | null, scroll?: boolean) => void;
  onParagraphClick: (e: ReactMouseEvent, paraId: string) => void;
  onTranslatePage: () => void;
  onTranslateMissing: () => void;
  onRefreshText: () => void;
  onFallbackToStreaming: () => void;
  renderTranslation: (para: OverlayAnnotatedPara, translation: string) => ReactNode;
}

const isPositiveFinite = (value: number | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const PageOverlayView: FunctionComponent<PageOverlayViewProps> = ({
  pageNumber,
  pageImageDataUrl,
  pageWidth,
  pageHeight,
  paragraphs,
  translations,
  activeParagraphId,
  loading,
  streaming,
  streamingProgress,
  error,
  pageHasTranslations,
  missingCount,
  onHover,
  onParagraphClick,
  onTranslatePage,
  onTranslateMissing,
  onRefreshText,
  onFallbackToStreaming,
  renderTranslation,
}) => {
  const { t } = useI18n();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [peekLocked, setPeekLocked] = useState(false);
  const [peekHeld, setPeekHeld] = useState(false);
  const peekPressRef = useRef<{ startedAt: number } | null>(null);
  const lastPointerAtRef = useRef(0);

  useEffect(() => {
    setImageError(false);
  }, [pageImageDataUrl, pageNumber]);

  useEffect(() => {
    setExpandedId(null);
  }, [pageNumber]);

  const hasValidDimensions = isPositiveFinite(pageWidth) && isPositiveFinite(pageHeight);
  const hasImage = !!pageImageDataUrl && hasValidDimensions && !imageError;
  const isPeeking = peekLocked || peekHeld;
  const aspect = hasValidDimensions ? pageHeight / pageWidth : undefined;

  useEffect(() => {
    if (isPeeking) {
      setExpandedId(null);
    }
  }, [isPeeking]);

  const handlePeekPointerDown = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const now = Date.now();
    lastPointerAtRef.current = now;
    peekPressRef.current = { startedAt: now };
    setPeekHeld(true);
  };

  const handlePeekPointerUp = () => {
    const press = peekPressRef.current;
    peekPressRef.current = null;
    lastPointerAtRef.current = Date.now();
    setPeekHeld(false);
    if (press && Date.now() - press.startedAt < 350) {
      setPeekLocked((prev) => !prev);
    }
  };

  const handlePeekPointerLeave = () => {
    if (!peekPressRef.current) return;
    peekPressRef.current = null;
    lastPointerAtRef.current = Date.now();
    setPeekHeld(false);
  };

  const handlePeekPointerCancel = () => {
    peekPressRef.current = null;
    lastPointerAtRef.current = Date.now();
    setPeekHeld(false);
  };

  const handlePeekClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    // Keyboard activation (detail === 0) always toggles; pointer-driven clicks are
    // already handled by pointerdown/up so ignore the synthetic click.
    if (e.detail === 0) {
      setPeekLocked((prev) => !prev);
      return;
    }
    if (Date.now() - lastPointerAtRef.current < 500) return;
    setPeekLocked((prev) => !prev);
  };

  const statusText = (() => {
    if (streaming && streamingProgress) {
      return t('translation.overlay.status.translating', {
        current: streamingProgress.current,
        total: streamingProgress.total,
      });
    }
    if (loading && !pageHasTranslations) return t('translation.overlay.status.preparing');
    if (error && !pageHasTranslations) return t('translation.overlay.status.error');
    if (pageHasTranslations && missingCount > 0) return t('translation.overlay.status.partial');
    if (pageHasTranslations) return t('translation.overlay.status.done');
    return t('translation.overlay.status.idle');
  })();

  const isBusy = loading || streaming;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-[9px] leading-none">
        <div className="flex items-center gap-1.5 min-w-0 text-secondary-foreground">
          {isBusy ? (
            <RefreshCw className="w-3 h-3 text-primary animate-spin flex-shrink-0" aria-hidden />
          ) : (
            <Languages className="w-3 h-3 text-secondary-foreground/70 flex-shrink-0" aria-hidden />
          )}
          <span className="truncate font-semibold" title={error || undefined}>{statusText}</span>
          {error && pageHasTranslations && (
            <span className="truncate text-error/80" title={error}>{error}</span>
          )}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          {pageHasTranslations && !isBusy && missingCount > 0 && (
            <button
              type="button"
              onClick={onTranslateMissing}
              className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-1 bg-secondary/30 border border-border/50 text-secondary-foreground hover:text-foreground hover:bg-secondary/50 rounded cursor-pointer transition-colors duration-150 whitespace-nowrap"
            >
              {t('translation.overlay.retryMissing', { count: missingCount })}
            </button>
          )}
          {!pageHasTranslations && !isBusy && (
            <button
              type="button"
              onClick={onTranslatePage}
              className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-1 bg-primary text-primary-foreground hover:bg-primary/95 rounded cursor-pointer transition-colors duration-150 whitespace-nowrap"
            >
              <Languages className="w-3 h-3" aria-hidden />
              {t('translation.overlay.translate')}
            </button>
          )}
          {hasImage && (
            <button
              type="button"
              aria-pressed={peekLocked}
              title={t('translation.overlay.peekTitle')}
              onPointerDown={handlePeekPointerDown}
              onPointerUp={handlePeekPointerUp}
              onPointerLeave={handlePeekPointerLeave}
              onPointerCancel={handlePeekPointerCancel}
              onBlur={() => {
                if (peekPressRef.current) {
                  peekPressRef.current = null;
                  setPeekHeld(false);
                }
              }}
              onClick={handlePeekClick}
              className={`inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-1 border rounded cursor-pointer transition-colors duration-150 whitespace-nowrap select-none ${
                isPeeking
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-secondary/30 border-border/50 text-secondary-foreground hover:text-foreground hover:bg-secondary/50'
              }`}
            >
              <Eye className="w-3 h-3" aria-hidden />
              {isPeeking ? t('translation.overlay.peekOn') : t('translation.overlay.peek')}
            </button>
          )}
        </div>
      </div>

      {!hasImage ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border/60 bg-secondary/10 px-4 py-8 text-center">
          <p className="text-[11px] font-bold text-foreground">{t('translation.overlay.noImage.title')}</p>
          <p className="text-[10px] text-secondary-foreground/70 max-w-[220px] leading-relaxed">
            {t('translation.overlay.noImage.desc')}
          </p>
          <div className="flex items-center gap-1.5 mt-1">
            <button
              type="button"
              onClick={onRefreshText}
              className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 bg-secondary/30 border border-border/50 text-secondary-foreground hover:text-foreground hover:bg-secondary/50 rounded cursor-pointer transition-colors duration-150"
            >
              <RefreshCw className="w-3 h-3" aria-hidden />
              {t('translation.overlay.refresh')}
            </button>
            <button
              type="button"
              onClick={onFallbackToStreaming}
              className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 bg-primary text-primary-foreground hover:bg-primary/95 rounded cursor-pointer transition-colors duration-150"
            >
              {t('translation.overlay.fallback')}
            </button>
          </div>
        </div>
      ) : (
        <div
          className="relative w-full select-none rounded-sm"
          aria-label={t('translation.overlay.pageAria')}
          style={{
            position: 'relative',
            width: '100%',
            containerType: 'inline-size',
            aspectRatio: `${pageWidth} / ${pageHeight}`,
          } as React.CSSProperties}
        >
          <img
            src={pageImageDataUrl}
            alt={t('translation.overlay.imageAlt', { page: pageNumber })}
            draggable={false}
            onError={() => setImageError(true)}
            className="block w-full h-full select-none pointer-events-none rounded-sm"
          />
          <div
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              opacity: isPeeking ? 0.08 : 1,
              transition: 'opacity 120ms ease',
              zIndex: 1,
            }}
          >
            {paragraphs.map((para) => {
              if (!isOverlayEligible(para)) return null;
              const translation = translations?.[para.id];
              if (!translation || !translation.trim()) return null;
              const style = computeOverlayBoxStyle(
                para.bbox,
                para.fontSizeRatio,
                translation,
                para.text,
                aspect
              );
              const expanded = expandedId === para.id;
              const active = activeParagraphId === para.id;
              return (
                <div
                  key={para.id}
                  data-paragraph-id={para.id}
                  tabIndex={0}
                  role="group"
                  className="cz-para-appear absolute box-border cursor-default select-text rounded-[2px] [&_span[data-highlight-id]]:!text-gray-900"
                  style={{
                    left: style.left,
                    top: style.top,
                    width: style.width,
                    height: expanded ? 'auto' : style.height,
                    minHeight: style.height,
                    maxHeight: expanded ? 'none' : undefined,
                    overflow: expanded ? 'visible' : 'hidden',
                    zIndex: expanded ? 60 : active ? 50 : 10,
                    backgroundColor: '#ffffff',
                    color: '#111827',
                    fontSize: `${style.fontSizeCqw}cqw`,
                    lineHeight: style.lineHeight,
                    padding: '0.1cqw 0.25cqw',
                    boxShadow: expanded
                      ? '0 6px 18px rgba(0, 0, 0, 0.22)'
                      : active
                        ? '0 0 0 1.5px rgba(79, 142, 247, 0.85)'
                        : undefined,
                    pointerEvents: isPeeking ? 'none' : 'auto',
                    overflowWrap: 'anywhere',
                    wordBreak: 'break-word',
                  }}
                  onMouseEnter={(e) => {
                    if (e.buttons === 1) return;
                    setExpandedId(para.id);
                    onHover(para.id, false);
                  }}
                  onMouseLeave={(e) => {
                    if (e.buttons === 1) return;
                    setExpandedId((prev) => (prev === para.id ? null : prev));
                    onHover(null, false);
                  }}
                  onFocus={() => setExpandedId(para.id)}
                  onBlur={(e) => {
                    const next = e.relatedTarget as Node | null;
                    if (next && e.currentTarget.contains(next)) return;
                    setExpandedId((prev) => (prev === para.id ? null : prev));
                  }}
                  onClick={(e) => onParagraphClick(e, para.id)}
                >
                  <div className="m-0">{renderTranslation(para, translation)}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
