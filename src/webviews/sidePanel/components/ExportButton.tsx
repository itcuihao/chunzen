import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, FileDown, FileText, Loader2, PenLine, X } from 'lucide-react';
import type { ExportDocMessage } from '../../../types/messages';
import { parseExportRange } from '../../../services/exportPageRange';
import { useStore } from '../store';
import { postMessage } from '../vscode';
import { useI18n } from '../i18n';

const field = 'w-full rounded-md border border-border bg-background px-2.5 py-2 focus:border-accent outline-none';
const defaults = { includeOriginal: true, includeMetadataAndSkim: true, includeHighlights: true, includeGlossary: false };

function Segments<T extends string>({ label, options, value, change }: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  change: (next: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="font-semibold mb-1.5">{label}</legend>
      <div className="grid grid-cols-3 max-[280px]:grid-cols-1 gap-0.5 bg-secondary rounded-xl p-1">
        {options.map(([id, title]) => (
          <button type="button" key={id} aria-pressed={value === id} onClick={() => change(id)}
            className={`rounded-lg py-1.5 px-1 transition-colors ${value === id
              ? 'bg-background text-accent shadow-sm font-semibold' : 'hover:bg-secondary-hover'}`}>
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
  const [format, setFormat] = useState<'bilingual' | 'notes'>('bilingual');
  const [documentName, setDocumentName] = useState('');
  const [options, setOptions] = useState(defaults);
  const progress = useStore(s => s.exportProgress);
  const count = useStore(s => s.highlights.length);
  const page = useStore(s => s.currentPageText);
  const maxPages = useStore(s => s.triageScan?.totalPages);
  const paragraphs = page?.paragraphs.filter(p => !p.skipped && p.text.trim()) ?? [];
  const translated = paragraphs.filter(p => page?.translations?.[p.id]?.trim()).length;
  const invalid = scope === 'custom' && !parseExportRange(customRange, maxPages || undefined);
  const notes = format === 'notes';
  const cards = [
    ['bilingual', FileText, t('export.format.bilingual'), t('export.recommended')],
    ['notes', PenLine, t('export.format.notes'), t('export.count', { count })],
    ['pdf', BookOpen, t('export.format.pdf'), t('export.soon')]
  ] as const;
  const checks = [
    ['includeOriginal', t('export.original')],
    ['includeMetadataAndSkim', t('export.metadata')],
    ['includeHighlights', t('export.highlights')],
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
      type: 'export-doc', format, scope, customRange: scope === 'custom' ? customRange : undefined,
      documentName: documentName.trim() || undefined, untranslatedPolicy: notes ? 'english' : policy,
      ...options, includeHighlights: notes || options.includeHighlights
    });
  }

  return (
    <>
      <button title={t('export.button')} aria-label={t('export.button')} onClick={() => dialog.current?.showModal()}
        className="flex items-center gap-1.5 p-1.5 text-xs font-semibold rounded-md border border-border bg-secondary hover:bg-secondary-hover">
        <FileDown size={14} /><span className="max-[390px]:hidden">{t('export.button')}</span>
      </button>
      <dialog ref={dialog} aria-labelledby="export-title" onCancel={e => { if (progress) e.preventDefault(); }}
        className="m-auto w-[calc(100%-1rem)] max-w-[440px] max-h-[95vh] rounded-xl border border-border bg-background text-editor-fg shadow-2xl backdrop:bg-black/45 backdrop:backdrop-blur-sm">
        <div className="flex flex-col gap-4 p-4 max-[320px]:p-3 text-xs">
          <header className="flex items-center gap-2 border-b border-border pb-2.5">
            <FileDown size={17} className="text-accent" />
            <h2 id="export-title" className="text-sm font-semibold flex-1">{t('export.title')}</h2>
            {!progress && <button aria-label={t('common.close')} onClick={() => dialog.current?.close()}
              className="p-1 rounded hover:bg-secondary-hover"><X size={16} /></button>}
          </header>
          {progress ? (
            <div role="status" className="flex flex-col items-center gap-3 py-6">
              {progress.stage === 'done' ? <><CheckCircle2 className="text-success" />{t('export.success')}</> : <>
                <Loader2 className="text-accent animate-spin" />
                {t(`export.stage.${progress.stage}`)}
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
                  <button key={id} aria-pressed={format === id} aria-disabled={id === 'pdf'}
                    title={id === 'pdf' ? t('export.phaseTwo') : undefined}
                    onClick={() => { if (id !== 'pdf') setFormat(id); }}
                    className={`flex flex-col max-[375px]:flex-row items-center gap-1.5 rounded-lg border px-2 py-2.5 font-medium
                      ${format === id ? 'bg-accent-glow text-accent border-accent' : 'border-border'}
                      ${id === 'pdf' ? 'opacity-60 cursor-not-allowed' : 'hover:border-accent'}`}>
                    <Icon size={18} className="shrink-0" />
                    {title}
                    <span className="rounded-full bg-secondary px-2 text-[10px] mt-auto max-[375px]:ml-auto">{badge}</span>
                  </button>
                ))}
              </div>
            </fieldset>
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
                options={(['english', 'skip', 'translate'] as const).map(id => [id, t(`export.policy.${id}`)] as const)} />
              {page && paragraphs.length > 0 && <p className="text-[11px] text-secondary-foreground">
                {t('export.live', { page: page.pageNumber, current: translated, total: paragraphs.length })}
              </p>}
              {policy === 'translate' && <p className="flex gap-1 text-warning text-[11px]">
                <AlertTriangle size={14} className="shrink-0" />{t('export.policy.translateWarning')}
              </p>}
            </div>}
            <fieldset className="space-y-2 min-w-0">
              <legend className="font-semibold">{t('export.extras')}</legend>
              {checks.map(([key, label]) => {
                if (notes && key === 'includeOriginal') return null;
                const required = notes && key === 'includeHighlights';
                return <label key={key} className="flex items-center gap-2">
                  <input type="checkbox" className="accent-accent" disabled={required} checked={required || options[key]}
                    onChange={e => setOptions({ ...options, [key]: e.target.checked })} />
                  {label}
                  {key === 'includeHighlights' && <span className="text-accent">{count}</span>}
                </label>;
              })}
            </fieldset>
            <label className="space-y-1.5">
              <span className="font-semibold">{t('export.documentName')}</span>
              <input className={field} value={documentName} onChange={e => setDocumentName(e.target.value)}
                placeholder={t('export.documentNamePlaceholder')} />
            </label>
            <footer className="flex justify-end gap-2 border-t border-border pt-3">
              <button className="rounded-md px-3 py-2 hover:bg-secondary" onClick={() => dialog.current?.close()}>{t('common.cancel')}</button>
              <button className="rounded-md px-4 py-2 font-semibold bg-primary text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
                disabled={invalid} onClick={start}>{t('export.start')}</button>
            </footer>
          </>}
        </div>
      </dialog>
    </>
  );
}
