import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Images, ChevronRight, ExternalLink, Library, MessageCircle, RefreshCw, Search, type LucideIcon } from 'lucide-react';
import type { CloudTaskRequest, CloudTaskResult } from '../../../types/messages';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { onMessage, postMessage } from '../vscode';
import { PagePreviewModal, usePagePreview } from './PagePreviewModal';
import { useFigureTask } from './useInlineCloudTask';

function Entry({ title, icon: Icon, children, allowOffline }: {
  title: string; icon: LucideIcon; children: ReactNode; allowOffline?: boolean;
}) {
  const { t } = useI18n();
  const { enabled, hasKey } = useStore(s => s.cloud);
  return <details>
    <summary className="cloud-row font-semibold">
      <Icon size={15} className="text-accent" />{title}<ChevronRight className="ml-auto" size={14} />
    </summary>
    <div className="cloud-body">
      {allowOffline || (enabled && hasKey) ? children : <div className="cloud-row">
        <span className="flex-1">{t('cloud.enable')}</span>
        <button onClick={event => {
          event.currentTarget.closest('.tab-content')?.scrollTo(0, 0);
          useStore.getState().setActiveTab('settings');
        }}>{t('cloud.settings')}</button>
      </div>}
    </div>
  </details>;
}

type TaskInput<T = CloudTaskRequest> = T extends CloudTaskRequest ? Omit<T, 'requestId' | 'pdfUri'> : never;

function useTask() {
  const pdfUri = useStore(s => s.activePdfUri);
  const request = useRef('');
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<CloudTaskResult>();
  useEffect(() => onMessage(msg => {
    if (msg.type !== 'cloudPaperQAResult' && msg.type !== 'cloudRelatedRecommendResult') return;
    if (msg.pdfUri !== pdfUri || msg.requestId !== request.current) return;
    request.current = '';
    setBusy(false);
    setResponse(msg);
  }), [pdfUri]);
  const run = (input: TaskInput) => {
    if (!pdfUri || request.current) return;
    const requestId = crypto.randomUUID();
    request.current = requestId;
    setBusy(true);
    setResponse(undefined);
    postMessage({ ...input, requestId, pdfUri });
  };
  const { t } = useI18n();
  const notice = busy ? <p role="status">{t('cloud.loading')}</p> :
    response?.error && <p role="alert" className="text-error">{response.error}</p>;
  return { run, busy, response, notice };
}

function Field({ label, value }: { label: string; value?: string | null }) {
  return value ? <p><strong>{label}</strong> {value}</p> : null;
}

function FigureTool() {
  const { t } = useI18n();
  const captions = useStore(s => s.triageCaptions);
  const [id, select] = useState('');
  const caption = captions.find(c => c.id === id) ?? captions[0];
  const { run, busy, response, notice, upsell } = useFigureTask(caption?.text, caption?.pageNumber);
  const result = response?.type === 'cloudFigureAnalyzeResult' && response.result;
  if (!caption) return <p>{t('cloud.noFigure')}</p>;
  const runFigure = (forceRefresh?: boolean) => {
    const page = useStore.getState().currentPageText;
    const refs = page?.pageNumber === caption.pageNumber
      ? page.paragraphs.filter(p => p.text.includes(caption.label) && p.text !== caption.text).map(p => p.text).slice(0, 6)
      : [];
    run({ type: 'cloudFigureAnalyze', caption: caption.text, page: caption.pageNumber, refs, forceRefresh });
  };
  return <>
    <div className="cloud-row">
      <select aria-label={t('cloud.choose')} value={caption.id} disabled={busy}
        onChange={e => select(e.target.value)}>
        {captions.map(c => <option key={c.id} value={c.id}>{c.label} · {t('triage.caption.page', { page: c.pageNumber })}</option>)}
      </select>
      <button disabled={busy} onClick={() => runFigure(Boolean(result))}>
        {result && <RefreshCw size={12} />} {t(result ? 'cloud.reanalyze' : 'cloud.analyze')}
      </button>
    </div>
    <p className="text-secondary-foreground">{t('cloud.source')}</p>
    {upsell}
    {notice}
    {result && <>
      <p>{result.summary}</p>
      <Field label={t('cloud.x')} value={result.x_axis} />
      <Field label={t('cloud.y')} value={result.y_axis} />
      <Field label={t('cloud.findings')} value={result.findings.join('\n')} />
      <Field label={t('cloud.conclusion')} value={result.conclusion} />
      <Field label={t('cloud.limits')} value={result.limitations.join('\n')} />
    </>}
  </>;
}

function QuestionTool() {
  const { t } = useI18n();
  const [question, setQuestion] = useState('');
  const { run, busy, response, notice } = useTask();
  const result = response?.type === 'cloudPaperQAResult' && response.result;
  const { preview, openPreview } = usePagePreview();
  return <>
    <form className="cloud-row" onSubmit={e => {
      e.preventDefault();
      if (question.trim()) run({ type: 'cloudPaperQA', question: question.trim() });
    }}>
      <input value={question} maxLength={1000} aria-label={t('cloud.qa')} placeholder={t('cloud.question')}
        onChange={e => setQuestion(e.target.value)} />
      <button disabled={busy || !question.trim()}>{t('cloud.ask')}</button>
    </form>
    {notice}
    {result && <>
      <p>{result.answer}</p>
      {result.insufficient_evidence && <p className="text-secondary-foreground">{t('cloud.insufficient')}</p>}
      <div className="cloud-row flex-wrap">
        {result.evidence.map(({ id, page, snippet }) => {
          const query = t('triage.caption.page', { page });
          return <button className="cloud-pill" key={id} title={snippet} onClick={() => openPreview({
            type: 'request-figure-preview', query, pageNumber: page, pdfUri: response.pdfUri
          }, snippet)}>{query}</button>;
        })}
      </div>
    </>}
    {preview && <PagePreviewModal {...preview} />}
  </>;
}

function RelatedTool() {
  const { t, resolvedUiLanguage } = useI18n();
  const { run, busy, response, notice } = useTask();
  const papers = response?.type === 'cloudRelatedRecommendResult' ? response.result : undefined;
  return <>
    <button disabled={busy} onClick={() => run({ type: 'cloudRelatedRecommend', forceRefresh: Boolean(papers) })}>
      {papers && <RefreshCw size={12} />} {papers ? (resolvedUiLanguage === 'en' ? 'Refresh' : '重新推荐') : t('cloud.recommend')}
    </button>
    {notice}
    {papers?.length === 0 && <p>{t('cloud.none')}</p>}
    {papers?.map(p => <article key={p.id} className="border-t border-border pt-2 space-y-1">
      <button className="cloud-link font-semibold" onClick={() => postMessage({ type: 'open-external-url', url: p.url })}>
        {p.title}<ExternalLink size={12} className="shrink-0" />
      </button>
      <div className="cloud-row flex-wrap">
        {(p.year || p.venue || typeof p.citations === 'number') && (
          <p className="text-secondary-foreground">
            {[p.year, p.venue, typeof p.citations === 'number' ? t('cloud.citations', { count: p.citations }) : undefined]
              .filter(Boolean).join(' · ')}
          </p>
        )}
        {p.doi && (
          <button type="button" className="cloud-pill ml-auto" onClick={() => postMessage({ type: 'open-home', query: p.doi })}>
            <Search size={11} />{t('cloud.searchHome')}
          </button>
        )}
      </div>
      <Field label={t('cloud.reason')} value={p.reason} />
      <Field label={t('cloud.direction')} value={p.direction} />
      <Field label={t('cloud.difference')} value={p.difference} />
    </article>)}
  </>;
}

export function CloudInsightsPanel() {
  const { t } = useI18n();
  return <section className="cloud-card glass-panel rounded-lg border border-border shadow-sm">
    <Entry title={t('cloud.figure')} icon={Images} allowOffline><FigureTool /></Entry>
    <Entry title={t('cloud.qa')} icon={MessageCircle}><QuestionTool /></Entry>
    <Entry title={t('cloud.related')} icon={Library}><RelatedTool /></Entry>
  </section>;
}
