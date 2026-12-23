import { FunctionComponent, useState, useEffect } from 'react';
import { useStore } from '../store';
import { postMessage } from '../vscode';
import { useI18n } from '../i18n';
import { FileDown, Loader2, AlertTriangle, CheckCircle2, X } from 'lucide-react';

export const ExportButton: FunctionComponent = () => {
  const { t } = useI18n();
  const [showModal, setShowModal] = useState(false);
  const [scope, setScope] = useState<'read' | 'all' | 'custom'>('read');
  const [customRange, setCustomRange] = useState('');
  const [untranslatedPolicy, setUntranslatedPolicy] = useState<'english' | 'translate'>('english');
  const [format, setFormat] = useState<'bilingual' | 'chinese' | 'markdown'>('bilingual');
  const [documentName, setDocumentName] = useState('');

  const exportProgress = useStore((state) => state.exportProgress);

  const isExporting = !!exportProgress;

  // Auto-close modal when export completes
  useEffect(() => {
    if (exportProgress && exportProgress.stage === 'compiling' && exportProgress.current === exportProgress.total) {
      const timer = setTimeout(() => {
        setShowModal(false);
        useStore.setState({ exportProgress: null });
      }, 1200);
      return () => clearTimeout(timer);
    }
  }, [exportProgress]);

  const handleStartExport = () => {
    postMessage({
      type: 'export-doc',
      scope,
      customRange: scope === 'custom' ? customRange : undefined,
      untranslatedPolicy,
      format,
      documentName: documentName.trim() || undefined
    });
  };

  const handleCancel = () => {
    if (isExporting) return;
    setShowModal(false);
    useStore.setState({ exportProgress: null });
  };

  return (
    <>
      <button 
        onClick={() => setShowModal(true)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-[#d8cebc] bg-[#faf6ee] text-[#5c4f3c] hover:bg-[#faf6ee]/70 active:bg-[#e4dac6] transition-all duration-200"
      >
        <FileDown className="w-3.5 h-3.5" />
        {t('export.button')}
      </button>

      {showModal && (
        <div className="fixed inset-0 bg-[#3d3325]/45 backdrop-blur-sm z-50 flex items-center justify-center p-3 animate-in fade-in duration-200 overflow-y-auto">
          <div className="w-full max-w-[310px] rounded-lg border border-[#d8cebc] bg-[#f5efe4] p-4.5 shadow-2xl animate-in zoom-in-95 duration-200 flex flex-col gap-4 text-[#3d3325] my-auto">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[#d8cebc] pb-2">
              <div className="flex items-center gap-1.5 font-bold text-[#5c4f3c] text-xs">
                <FileDown className="w-4 h-4 text-[#8c7e6b]" />
                <span>{t('export.title')}</span>
              </div>
              {!isExporting && (
                <button 
                  onClick={handleCancel}
                  className="p-1 rounded-full text-[#8c7e6b] hover:bg-[#e4dac6] hover:text-[#3d3325] transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Config Form (Hidden if compiling/exporting is active but let's show status) */}
            {!isExporting ? (
              <div className="flex flex-col gap-3.5 text-xs">
                {/* File Name */}
                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-[#5c4f3c]">{t('export.documentName')}</label>
                  <input
                    type="text"
                    placeholder={t('export.documentNamePlaceholder')}
                    value={documentName}
                    onChange={(e) => setDocumentName(e.target.value)}
                    className="w-full px-2 py-1 rounded border border-[#d8cebc] bg-[#faf6ee] text-xs text-[#3d3325] placeholder-[#8c7e6b]/50 focus:outline-none focus:border-[#b5a48c] transition-colors"
                  />
                </div>

                {/* Export Scope */}
                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-[#5c4f3c]">{t('export.scope')}</label>
                  <div className="flex flex-col gap-1.5 mt-0.5">
                    <label className="flex items-center gap-2 cursor-pointer text-[#3d3325]/90">
                      <input
                        type="radio"
                        name="scope"
                        checked={scope === 'read'}
                        onChange={() => setScope('read')}
                        className="w-3.5 h-3.5 accent-[#b5a48c]"
                      />
                      <span>{t('export.scope.read')}</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-[#3d3325]/90">
                      <input
                        type="radio"
                        name="scope"
                        checked={scope === 'all'}
                        onChange={() => setScope('all')}
                        className="w-3.5 h-3.5 accent-[#b5a48c]"
                      />
                      <span>{t('export.scope.all')}</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-[#3d3325]/90">
                      <input
                        type="radio"
                        name="scope"
                        checked={scope === 'custom'}
                        onChange={() => setScope('custom')}
                        className="w-3.5 h-3.5 accent-[#b5a48c]"
                      />
                      <span>{t('export.scope.custom')}</span>
                    </label>
                  </div>
                  {scope === 'custom' && (
                    <input
                      type="text"
                      placeholder={t('export.customRangePlaceholder')}
                      value={customRange}
                      onChange={(e) => setCustomRange(e.target.value)}
                      className="mt-1 w-full px-2 py-1 rounded border border-[#d8cebc] bg-[#faf6ee] text-xs text-[#3d3325] placeholder-[#8c7e6b]/50 focus:outline-none focus:border-[#b5a48c] transition-colors"
                    />
                  )}
                </div>

                {/* Untranslated policy */}
                <div className="flex flex-col gap-1 border-t border-[#d8cebc]/50 pt-2.5">
                  <label className="font-semibold text-[#5c4f3c]">{t('export.untranslatedPolicy')}</label>
                  <div className="flex flex-col gap-1.5 mt-0.5">
                    <label className="flex items-center gap-2 cursor-pointer text-[#3d3325]/90">
                      <input
                        type="radio"
                        name="untranslatedPolicy"
                        checked={untranslatedPolicy === 'english'}
                        onChange={() => setUntranslatedPolicy('english')}
                        className="w-3.5 h-3.5 accent-[#b5a48c]"
                      />
                      <span>{t('export.policy.english')}</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-[#3d3325]/90">
                      <input
                        type="radio"
                        name="untranslatedPolicy"
                        checked={untranslatedPolicy === 'translate'}
                        onChange={() => setUntranslatedPolicy('translate')}
                        className="w-3.5 h-3.5 accent-[#b5a48c]"
                      />
                      <span>{t('export.policy.translate')}</span>
                    </label>
                  </div>
                  {untranslatedPolicy === 'translate' && (
                    <div className="mt-1 flex items-start gap-1 p-2 rounded bg-amber-500/10 border border-amber-500/20 text-[10px] leading-relaxed text-amber-800">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
                      <span>{t('export.policy.translateWarning')}</span>
                    </div>
                  )}
                </div>

                {/* Export Format */}
                <div className="flex flex-col gap-1 border-t border-[#d8cebc]/50 pt-2.5">
                  <label className="font-semibold text-[#5c4f3c]">{t('export.format')}</label>
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as any)}
                    className="w-full px-2 py-1 rounded border border-[#d8cebc] bg-[#faf6ee] text-xs text-[#3d3325] focus:outline-none focus:border-[#b5a48c] transition-colors"
                  >
                    <option value="bilingual">{t('export.format.bilingual')}</option>
                    <option value="chinese">{t('export.format.chinese')}</option>
                    <option value="markdown">{t('export.format.markdown')}</option>
                  </select>
                </div>
              </div>
            ) : (
              // Exporting Progress Screen
              <div className="flex flex-col items-center justify-center py-4 gap-3 text-xs text-[#3d3325]">
                {exportProgress.stage === 'compiling' && exportProgress.current === exportProgress.total ? (
                  <>
                    <CheckCircle2 className="w-10 h-10 text-emerald-600 animate-bounce" />
                    <span className="font-semibold text-emerald-700">{t('export.success')}</span>
                  </>
                ) : (
                  <>
                    <Loader2 className="w-8 h-8 text-[#b5a48c] animate-spin" />
                    <div className="flex flex-col items-center gap-1.5 w-full text-center">
                      <span className="font-semibold text-[#5c4f3c]">
                        {exportProgress.stage === 'extracting' && t('export.stage.extracting')}
                        {exportProgress.stage === 'translating' && t('export.stage.translating')}
                        {exportProgress.stage === 'compiling' && t('export.stage.compiling')}
                      </span>
                      {exportProgress.stage === 'translating' && (
                        <div className="w-full flex flex-col gap-1.5 mt-1 px-2">
                          <div className="flex justify-between items-center text-[10px] text-[#8c7e6b] font-mono">
                            <span>{t('export.progress', { current: exportProgress.current, total: exportProgress.total })}</span>
                            <span>{Math.round((exportProgress.current / exportProgress.total) * 100)}%</span>
                          </div>
                          <div className="w-full bg-[#faf6ee] rounded-full h-2 border border-[#d8cebc] overflow-hidden">
                            <div 
                              className="bg-[#b5a48c] h-full transition-all duration-300 rounded-full" 
                              style={{ width: `${Math.round((exportProgress.current / exportProgress.total) * 100)}%` }}
                            ></div>
                          </div>
                          {exportProgress.pageNumber && (
                            <span className="text-[10px] text-[#8c7e6b] mt-0.5">{t('export.currentPage', { page: exportProgress.pageNumber })}</span>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Footer Buttons */}
            {!isExporting && (
              <div className="flex items-center justify-end gap-2 border-t border-[#d8cebc] pt-2.5">
                <button
                  onClick={handleCancel}
                  className="px-3 py-1.5 text-xs font-semibold rounded border border-[#d8cebc] bg-transparent text-[#5c4f3c] hover:bg-[#faf6ee] transition-colors"
                >
                  {t('common.cancel')}
                </button>
                <button
                  onClick={handleStartExport}
                  className="px-3 py-1.5 text-xs font-semibold rounded bg-[#b5a48c] text-white hover:bg-[#a3927a] active:bg-[#8c7e6b] transition-colors"
                >
                  {t('export.start')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};