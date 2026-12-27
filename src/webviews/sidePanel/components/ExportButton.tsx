import { useEffect, useRef, useState } from 'react';
import { Copy, Download, Upload, Library, Plug, AlertTriangle, BookOpen, CheckCircle2, FileDown, FileText, Loader2, PenLine, X } from 'lucide-react';
import type { ExportDocMessage } from '../../../types/messages';
import { parseExportRange } from '../../../services/exportPageRange';
import { useStore } from '../store';
import { postMessage } from '../vscode';
import { useI18n } from '../i18n';

const action = 'inline-flex items-center justify-center gap-1 rounded-md border border-border bg-editor-bg px-2 py-1 text-editor-fg hover:bg-secondary/20';
const field = 'w-full rounded-md border border-border bg-editor-bg px-2.5 py-2 focus:border-accent outline-none';
const defaults = { includeBacklinks: true, includeOriginal: true, includeMetadataAndSkim: true, includeHighlights: true, includeGlossary: false };

function Segments<T extends string>({ label, hint, options, value, change }: {
  label: string;
  hint?: string;
  options: readonly (readonly [T, string])[];
  value: T;
  change: (next: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="w-full mb-1.5">
        <span className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="font-semibold">{label}</span>
          {hint && <span className="ml-auto text-right text-[11px] tabular-nums text-secondary-foreground">{hint}</span>}
        </span>
      </legend>
      <div className="grid grid-cols-3 max-[280px]:grid-cols-1 gap-0.5 bg-secondary rounded-lg p-0.5">
        {options.map(([id, title]) => (
          <button type="button" key={id} aria-pressed={value === id} onClick={() => change(id)}
            className={`rounded-md py-1 px-1 text-[11.5px] transition-colors ${value === id
              ? 'bg-editor-bg text-accent shadow-sm font-semibold' : 'hover:bg-secondary-hover'}`}>
            {title}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function ExportButton() {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [scope, setScope] = useState<ExportDocMessage['scope']>('read');
  const [customRange, setCustomRange] = useState('');
  const [policy, setPolicy] = useState<ExportDocMessage['untranslatedPolicy']>('english');
  const [format, setFormat] = useState<'bilingual' | 'notes' | 'pdf'>('bilingual');
  const pdf = format === 'pdf';
  const [pdfName, setPdfName] = useState('');
  const [markdownName, setMarkdownName] = useState('');
  const documentName = pdf ? pdfName : markdownName;
  const setDocumentName = pdf ? setPdfName : setMarkdownName;
  const [options, setOptions] = useState(defaults);
  const pdfUri = useStore(s => s.activePdfUri);
  const local = !!pdfUri && /^file:\/\/\//i.test(pdfUri);
  const progress = useStore(s => s.exportProgress);
  const count = useStore(s => s.highlights.length);
  const page = useStore(s => s.currentPageText);
  const maxPages = useStore(s => s.triageScan?.totalPages);
  const paragraphs = page?.paragraphs.filter(p => !p.skipped && p.text.trim()) ?? [];
  const translated = paragraphs.filter(p => page?.translations?.[p.id]?.trim()).length;
  const invalid = !pdf && scope === 'custom' && !parseExportRange(customRange, maxPages || undefined);
  const notes = format === 'notes';
  const cards = [
    ['bilingual', FileText, t('export.format.bilingual'), t('export.recommended')],
    ['notes', PenLine, t('export.format.notes'), t('export.count', { count })],
    ['pdf', BookOpen, t('export.format.pdf'), t('export.pdf.tag')]
  ] as const;
  const checks = [
    ['includeOriginal', t('export.original')],
    ['includeMetadataAndSkim', t('export.metadata')],
    ['includeHighlights', t('export.highlights')],
    ['includeBacklinks', t('export.backlinks')],
    ['includeGlossary', t('export.glossary')]
  ] as const;

  useEffect(() => {
    if (progress?.stage !== 'done') return;
    const timer = setTimeout(() => {
      dialog.current?.close();
      useStore.setState({ exportProgress: null });
    }, 1200);
    return () => clearTimeout(timer);
  }, [progress]);

  function start() {
    if (invalid || progress) return;
    postMessage({
      type: 'export-doc', format, scope: pdf ? 'all' : scope, customRange: !pdf && scope === 'custom' ? customRange : undefined,
      documentName: documentName.trim() || undefined, untranslatedPolicy: notes ? 'english' : policy,
      ...options, includeBacklinks: !pdf && local && options.includeBacklinks, includeHighlights: notes || options.includeHighlights
    });
  }

  return (
    <>
      <button type="button" aria-label={t('export.button')} onClick={() => dialog.current?.showModal()}
        className="relative group/tip inline-flex items-center justify-center w-7 h-7 rounded-md border border-border bg-secondary/70 text-secondary-foreground hover:bg-secondary-hover hover:text-editor-fg cursor-pointer transition-colors">
        <FileDown size={14} aria-hidden />
        <span
          aria-hidden
          className="absolute top-full right-0 mt-1.5 pointer-events-none whitespace-nowrap z-50 px-2 py-0.5 rounded bg-foreground text-background text-[11px] font-medium shadow-md opacity-0 group-hover/tip:opacity-100 group-focus-visible/tip:opacity-100 transition-opacity duration-75"
        >
          {t('export.button')}
        </span>
      </button>
      <dialog ref={dialog} aria-labelledby="export-title" onCancel={e => { if (progress) e.preventDefault(); }}
        className="fixed inset-0 m-0 h-full w-full max-h-none max-w-none border-0 bg-black/35 backdrop:bg-transparent backdrop-blur-[2px] z-50 open:flex items-center justify-center p-3 overflow-hidden text-editor-fg text-xs">
        <div className="flex flex-col w-full max-w-[420px] max-h-[calc(100vh-28px)] rounded-xl border border-border bg-editor-bg shadow-2xl overflow-hidden">
          <header className="flex-shrink-0 flex items-center gap-2 bg-[color-mix(in_srgb,var(--bg-section)_35%,transparent)] border-b border-[color-mix(in_srgb,var(--border)_80%,transparent)] px-4 py-2.5">
            <span className="rounded-md bg-accent-glow p-1.5 text-primary"><FileDown size={15} /></span>
            <h2 id="export-title" className="text-sm font-semibold flex-1">{t('export.title')}</h2>
            {!progress && <button aria-label={t('common.close')} onClick={() => dialog.current?.close()}
              className="rounded-md p-1.5 text-secondary-foreground hover:bg-secondary-hover hover:text-editor-fg"><X size={16} /></button>}
          </header>
          <div className="cz-thin-scroll flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col gap-3 [&>*]:shrink-0">
            {progress ? (
              <div role="status" className="flex flex-col items-center gap-3 py-6">
                {progress.stage === 'done' ? <><CheckCircle2 className="text-success" />{t(pdf ? 'export.pdf.saved' : 'export.success')}</> : <>
                  <Loader2 className="text-accent animate-spin" />
                  {t(pdf ? 'export.pdf.creating' : `export.stage.${progress.stage}`)}
                  {progress.stage === 'translating' && <>
                    <progress className="accent-accent w-full" value={progress.current} max={progress.total} />
                    {t('export.progress', { current: progress.current, total: progress.total })}
                    {progress.pageNumber && t('export.currentPage', { page: progress.pageNumber })}
                  </>}
                </>}
              </div>
            ) : <>
              <fieldset className="min-w-0">
                <legend className="font-semibold mb-1.5">{t('export.format')}</legend>
                <div className="grid grid-cols-3 max-[375px]:grid-cols-1 gap-2">
                  {cards.map(([id, Icon, title, badge]) => (
                    <button key={id} aria-pressed={format === id}
                      onClick={() => setFormat(id)}
                      className={`flex flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors
                        ${format === id
                          ? 'border-primary bg-[color-mix(in_srgb,var(--accent)_7%,transparent)] ring-1 ring-[color-mix(in_srgb,var(--accent)_25%,transparent)] text-editor-fg'
                          : 'border-[color-mix(in_srgb,var(--border)_80%,transparent)] bg-editor-bg'}
                        ${format !== id ? 'hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)]' : ''}`}>
                      <span className="flex items-center justify-between gap-1">
                        <Icon size={14} className={format === id ? 'shrink-0 text-primary' : 'shrink-0'} />
                        <span className={`rounded-full px-1.5 text-[10px] leading-4 ${format === id
                          ? 'bg-accent-glow text-primary' : 'bg-secondary text-secondary-foreground'}`}>{badge}</span>
                      </span>
                      <span className="text-[11.5px] font-semibold leading-tight">{title}</span>
                    </button>
                  ))}
                </div>
              </fieldset>
              {pdf ? (
                <p className="text-secondary-foreground leading-relaxed">{t('export.pdf.summary', { count })}</p>
              ) : <>
                <div className="space-y-1.5">
                  <Segments label={t('export.scope')} value={scope} change={setScope}
                    options={(['read', 'all', 'custom'] as const).map(id => [id, t(`export.scope.${id}`)] as const)} />
                  {scope === 'custom' && <>
                    <input className={field} aria-label={t('export.scope.custom')} aria-invalid={invalid}
                      placeholder={t('export.customRangePlaceholder')} value={customRange} onChange={e => setCustomRange(e.target.value)} />
                    {invalid && <p role="alert" className="text-error">{t('export.invalidRange')}</p>}
                  </>}
                </div>
                {!notes && <div className="space-y-1.5">
                  <Segments label={t('export.untranslatedPolicy')} value={policy} change={setPolicy}
                    hint={page && paragraphs.length > 0
                      ? t('export.live', { page: page.pageNumber, current: translated, total: paragraphs.length }) : undefined}
                    options={(['english', 'skip', 'translate'] as const).map(id => [id, t(`export.policy.${id}`)] as const)} />
                  {policy === 'translate' && <p className="flex gap-1 text-warning text-[11px]">
                    <AlertTriangle size={14} className="shrink-0" />{t('export.policy.translateWarning')}
                  </p>}
                </div>}
                <fieldset className="flex flex-col gap-1.5 min-w-0">
                  <legend className="font-semibold mb-1.5">{t('export.extras')}</legend>
                  {checks.map(([key, label]) => {
                    if (!local && key === 'includeBacklinks') return null;
                    if (notes && key === 'includeOriginal') return null;
                    const required = notes && key === 'includeHighlights';
                    return <label key={key} className="flex items-center gap-2">
                      <input type="checkbox" className="h-3.5 w-3.5 shrink-0 accent-primary" disabled={required} checked={required || options[key]}
                        onChange={e => setOptions({ ...options, [key]: e.target.checked })} />
                      {label}
                      {key === 'includeHighlights' && <span className="ml-auto text-[11px] tabular-nums text-secondary-foreground">{t('export.count', { count })}</span>}
                    </label>;
                  })}
                </fieldset>
              </>}
              <label className="space-y-1.5">
                <span className="font-semibold">{t('export.documentName')}</span>
                <span className="flex items-stretch bg-editor-bg border border-border rounded-md overflow-hidden focus-within:border-primary">
                  <input className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 text-[12px] outline-none" value={documentName}
                    onChange={e => setDocumentName(e.target.value)} placeholder={t(pdf ? 'export.pdf.placeholder' : 'export.documentNamePlaceholder')} />
                  <span aria-hidden="true" className="flex items-center border-l border-border bg-secondary px-2.5 text-[11px] text-secondary-foreground">{pdf ? '.pdf' : '.md'}</span>
                </span>
              </label>
              {pdfUri && <section className="space-y-2 rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px]">
                <h3 className="font-semibold">{t('handoff.title')}</h3>
                <div className="flex flex-wrap gap-1.5">
                  <button className={action} onClick={() => postMessage({ type: 'ai-handoff-copy', pdfUri })}>
                    <Copy size={13} />{t('handoff.copy')}
                  </button>
                  <button className={action} onClick={() => {
                    postMessage({ type: 'ai-handoff-open', pdfUri });
                    dialog.current?.close();
                  }}><FileText size={13} />{t('handoff.open')}</button>
                </div>
                {local && <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
                  <span className="mr-auto text-secondary-foreground/75">{t('sidecar.title')} (.chunzen/)</span>
                  <button className={action} onClick={() => postMessage({ type: 'sidecar-export', pdfUri })}>
                    <Download size={13} />{t('sidecar.export')}
                  </button>
                  <button className={action} onClick={() => postMessage({ type: 'sidecar-import', pdfUri })}>
                    <Upload size={13} />{t('sidecar.import')}
                  </button>
                </div>}
                <div className="flex gap-1.5">
                  <button className={action} onClick={() => postMessage({ type: 'zotero-save-current', pdfUri })}>
                    <Library size={13} />{t('zotero.save')}
                  </button>
                  <button className={action} aria-label={t('zotero.ping')} title={t('zotero.ping')}
                    onClick={() => postMessage({ type: 'zotero-ping' })}><Plug size={13} /></button>
                </div>
              </section>}
            </>}
          </div>
          {!progress && <footer className="flex-shrink-0 bg-[color-mix(in_srgb,var(--bg-section)_35%,transparent)] border-t border-[color-mix(in_srgb,var(--border)_80%,transparent)] px-4 py-2.5 flex items-center justify-end gap-2">
            <button className="rounded-md px-3 py-1.5 hover:bg-secondary" onClick={() => dialog.current?.close()}>{t('common.cancel')}</button>
            <button className="rounded-md px-4 py-1.5 font-semibold bg-accent text-white hover:opacity-90 disabled:opacity-50"
              disabled={invalid} onClick={start}>{t('export.start')}</button>
          </footer>}
        </div>
      </dialog>
    </>
  );
}
