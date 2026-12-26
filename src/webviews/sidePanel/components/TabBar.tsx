import { trackTab } from '../../../telemetry/panel';
import { FunctionComponent } from 'react';
import { useStore, TabId } from '../store';
import { useI18n, type MessageKey } from '../i18n';
import { ExportButton } from './ExportButton';

const tabs: Array<{ id: TabId; labelKey: MessageKey }> = [
  { id: 'translation', labelKey: 'tabs.translation' },
  { id: 'journal', labelKey: 'tabs.journal' },
  { id: 'glossary', labelKey: 'tabs.glossary' },
  { id: 'settings', labelKey: 'tabs.settings' }
];

export const TabBar: FunctionComponent = () => {
  const activeTab = useStore((state) => state.activeTab);
  const setActiveTab = useStore((state) => state.setActiveTab);
  const { t } = useI18n();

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
      <ExportButton />
    </nav>
  );
};
