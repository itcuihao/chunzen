import { trackTab } from '../../../telemetry/panel';
import { FunctionComponent } from 'react';
import { Home, Settings } from 'lucide-react';
import { useStore, TabId } from '../store';
import { useI18n, type MessageKey } from '../i18n';
import { postMessage } from '../vscode';
import { ExportButton } from './ExportButton';

const iconButtonClass = 'relative group/tip inline-flex items-center justify-center w-7 h-7 rounded-md border cursor-pointer transition-colors';
const idleButtonClass = 'border-border bg-secondary/70 text-secondary-foreground hover:bg-secondary-hover hover:text-editor-fg';
const tooltipClass = 'absolute top-full right-0 mt-1.5 pointer-events-none whitespace-nowrap z-50 px-2 py-0.5 rounded bg-foreground text-background text-[11px] font-medium shadow-md opacity-0 group-hover/tip:opacity-100 group-focus-visible/tip:opacity-100 transition-opacity duration-75';

const tabs: Array<{ id: TabId; labelKey: MessageKey }> = [
  { id: 'translation', labelKey: 'tabs.translation' },
  { id: 'journal', labelKey: 'tabs.journal' },
  { id: 'glossary', labelKey: 'tabs.glossary' }
];

export const TabBar: FunctionComponent = () => {
  const activeTab = useStore((state) => state.activeTab);
  const setActiveTab = useStore((state) => state.setActiveTab);
  const { t } = useI18n();
  const isSettingsActive = activeTab === 'settings';

  return (
    <nav
      className="flex items-center justify-between border-b border-border bg-background px-3 flex-shrink-0 z-10 shadow-sm"
      style={{
        boxSizing: 'border-box',
        height: '44px',
        paddingTop: '0px'
      }}
    >
      <div className="flex gap-1">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => {
                if (!isActive) trackTab(tab.id);
                setActiveTab(tab.id);
              }}
              className={`px-3 py-2 text-xs font-semibold rounded-md transition-all duration-200 relative ${
                isActive
                  ? 'text-primary bg-secondary'
                  : 'text-secondary-foreground hover:text-foreground hover:bg-secondary-hover/50'
              }`}
            >
              {t(tab.labelKey)}
              {isActive && (
                <span className="absolute bottom-0 left-2 right-2 h-0.5 bg-primary rounded-full" />
              )}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5 flex-shrink-0">
        <button
          type="button"
          aria-label={t('tabs.home')}
          onClick={() => postMessage({ type: 'open-home' })}
          className={`${iconButtonClass} ${idleButtonClass}`}
        >
          <Home size={14} aria-hidden />
          <span aria-hidden className={tooltipClass}>
            {t('tabs.home')}
          </span>
        </button>
        <ExportButton />
        <button
          type="button"
          aria-label={t('tabs.settings')}
          aria-pressed={isSettingsActive}
          onClick={() => {
            if (!isSettingsActive) trackTab('settings');
            setActiveTab('settings');
          }}
          className={`${iconButtonClass} ${
            isSettingsActive
              ? 'border-primary/40 bg-secondary text-primary'
              : idleButtonClass
          }`}
        >
          <Settings size={14} aria-hidden />
          <span aria-hidden className={tooltipClass}>
            {t('tabs.settings')}
          </span>
        </button>
      </div>
    </nav>
  );
};
