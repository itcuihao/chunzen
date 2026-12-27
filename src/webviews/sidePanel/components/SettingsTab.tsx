import { CloudSettingsCard } from './CloudSettingsCard';
import { FunctionComponent, useEffect, useRef, useState } from 'react';
import { useStore, EngineConfigFields, EngineTestResult } from '../store';
import type { ExtToPanelMessage } from '../../../types/messages';
import { onMessage, postMessage } from '../vscode';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  GripVertical,
  Info,
  Languages,
  Network,
  Loader2,
  Palette,
  Play,
  Settings,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react';
import type { JournalSourceType, LayoutConfig } from '../../../types/config';
import { BUILD_INFO } from '../../../build-info';
import { OpenAiProfilesForm } from './OpenAiProfilesForm';
import { useInlineConfirm } from './useInlineConfirm';
import { TARGET_LANGUAGES, getTargetLanguageDefinition } from '../../../services/engines/targetLanguages';
import { requestTargetLanguageSwitch } from '../languageSwitch';
import { UI_LANGUAGE_OPTIONS } from '../../../services/uiLanguage';
import { useI18n, requestUiLanguageSwitch, type TranslateFn, type MessageKey } from '../i18n';

export const SettingsTab: FunctionComponent = () => {
  return (
    <div className="flex flex-col gap-4 animate-in fade-in duration-200">
      <CloudSettingsCard />
      <LanguageSettings />
      <EngineSettings />
      <AppearanceSettings />
      <JournalSourceSettings />
      <AcademicDataSettings />
      <AdvancedLayoutModelSettings />
      <GeneralSettings />
      <BuildInfo />
    </div>
  );
};

function OllamaPicker({ select }: { select: (model: string, baseUrl: string) => void }) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Extract<ExtToPanelMessage, { type: 'ollama-detect-result' }>>();
  useEffect(() => onMessage(msg => {
    if (msg.type === 'ollama-detect-result') {
      setPending(false);
      setResult(msg);
    }
  }), []);
  return <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-secondary/20 p-2 text-[11px]">
    <button type="button" disabled={pending} className="inline-flex items-center gap-1 text-editor-fg" onClick={() => {
      setPending(true);
      setResult(undefined);
      postMessage({ type: 'ollama-detect' });
    }}>
      {pending ? <Loader2 size={13} className="animate-spin" /> : <Network size={13} />}{t('ollama.detect')}
    </button>
    {result && <>
      <span role="status" className="text-secondary-foreground/75">
        {t(!result.ok ? 'ollama.failed' : result.models.length ? 'ollama.choose' : 'ollama.empty')}
      </span>
      {result.models.map(model => <button type="button" key={model} onClick={() => select(model, result.openaiBaseUrl)}
        className="rounded-md border border-border bg-editor-bg px-2 py-1 text-editor-fg break-all hover:bg-accent hover:text-white">
        {model}
      </button>)}
    </>}
  </div>;
}

// ── Engine config field definitions (non-OpenAI engines; OpenAI uses OpenAiProfilesForm) ──

interface EngineField {
  key: string;
  labelKey: MessageKey;
  type: 'text' | 'password' | 'textarea' | 'toggle';
  placeholderKey?: MessageKey;
  placeholderLiteral?: string;
}

const ENGINE_FIELDS: Record<string, EngineField[]> = {
  baidu: [
    { key: 'appId', labelKey: 'settings.engines.baidu.appId', type: 'text', placeholderKey: 'settings.engines.baidu.appIdPlaceholder' },
    { key: 'secretKey', labelKey: 'settings.engines.baidu.secretKey', type: 'password', placeholderKey: 'settings.engines.baidu.secretKeyPlaceholder' }
  ],
  deepl: [
    { key: 'apiKey', labelKey: 'settings.engines.deepl.apiKey', type: 'password', placeholderKey: 'settings.engines.deepl.apiKeyPlaceholder' },
    { key: 'freeApi', labelKey: 'settings.engines.deepl.freeApi', type: 'toggle' }
  ],
  custom: [
    { key: 'url', labelKey: 'settings.engines.custom.url', type: 'text', placeholderKey: 'settings.engines.custom.urlPlaceholder' },
    { key: 'headers', labelKey: 'settings.engines.custom.headers', type: 'textarea', placeholderKey: 'settings.engines.custom.headersPlaceholder' },
    { key: 'bodyTemplate', labelKey: 'settings.engines.custom.bodyTemplate', type: 'textarea', placeholderLiteral: '{"text": "{{text}}", "target_lang": "{{target_lang}}"}' },
    { key: 'responsePath', labelKey: 'settings.engines.custom.responsePath', type: 'text', placeholderKey: 'settings.engines.custom.responsePathPlaceholder' }
  ]
};

function fieldLabel(field: EngineField, t: TranslateFn): string {
  return t(field.labelKey);
}

function fieldPlaceholder(field: EngineField, t: TranslateFn): string | undefined {
  if (field.placeholderLiteral !== undefined) return field.placeholderLiteral;
  return field.placeholderKey ? t(field.placeholderKey) : undefined;
}

/** AI 大模型引擎单独置顶分组，传统机翻与自定义 HTTP 归入次级分组 */
const AI_ENGINE_NAMES = ['openai'];
/** 传统机翻与自定义接口：未配置时默认收起，已配置则正常显示 */
const COLLAPSED_BY_DEFAULT = ['baidu', 'deepl', 'custom'];

// ── Reusable Switch Toggle ──

const ToggleSwitch: FunctionComponent<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  title?: string;
}> = ({ checked, onChange, title }) => (
  <label className="relative inline-flex items-center cursor-pointer select-none" title={title}>
    <input
      type="checkbox"
      className="sr-only peer"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
    <div className="w-9 h-5 bg-border rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-primary" />
  </label>
);

// ── 0. LanguageSettings（合并界面语言与翻译目标语言，两者底层互相独立） ──

const LanguageSettings: FunctionComponent = () => {
  const { t, resolvedUiLanguage } = useI18n();
  const uiLanguage = useStore((state) => state.uiLanguage);
  const pendingUiLanguageRequestId = useStore((state) => state.pendingUiLanguageRequestId);
  const uiNotice = useStore((state) => state.uiLanguageNotice);

  const targetLanguage = useStore((state) => state.targetLanguage);
  const pendingTargetLanguage = useStore((state) => state.pendingTargetLanguage);
  const pendingLanguageRequestId = useStore((state) => state.pendingLanguageRequestId);
  const targetNotice = useStore((state) => state.targetLanguageNotice);

  const uiLanguageLabel = (code: 'zh-CN' | 'en'): string =>
    code === 'en' ? t('settings.uiLanguage.en') : t('settings.uiLanguage.zhCN');

  const targetNoticeText = targetNotice
    ? targetNotice.kind === 'raw'
      ? targetNotice.message
      : targetNotice.kind === 'save-failed'
        ? t('settings.targetLanguage.notice.saveFailed', { language: getTargetLanguageDefinition(targetNotice.language).label })
        : t('settings.targetLanguage.notice.overridden', { language: getTargetLanguageDefinition(targetNotice.language).label })
    : '';

  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border shadow-sm">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-editor-bg">
        <div className="flex items-center gap-2">
          <Languages className="w-4 h-4 text-accent" />
          <span className="text-[11px] font-semibold tracking-wider text-secondary-foreground uppercase">
            {t('settings.language.section')}
          </span>
        </div>
        {pendingUiLanguageRequestId && (
          <span className="text-[9.5px] text-secondary-foreground/55">{t('settings.uiLanguage.switching')}</span>
        )}
      </div>

      <div className="p-3.5 flex flex-col gap-3.5">
        {/* 界面语言 */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="settings-ui-language" className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
            {t('settings.uiLanguage.label')}
          </label>
          <select
            id="settings-ui-language"
            value={uiLanguage}
            disabled={!!pendingUiLanguageRequestId}
            onChange={(e) => requestUiLanguageSwitch(e.target.value)}
            className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg text-foreground outline-none focus:border-accent disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {UI_LANGUAGE_OPTIONS.map((code) => (
              <option key={code} value={code}>
                {code === 'auto'
                  ? t('settings.uiLanguage.auto')
                  : uiLanguageLabel(code)}
              </option>
            ))}
          </select>
          <span className="text-[9.5px] text-secondary-foreground/60 leading-relaxed">
            {t('settings.uiLanguage.description')}
          </span>
          {uiNotice && (
            <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-relaxed text-amber-700">
              {uiNotice.kind === 'save-failed'
                ? t('settings.uiLanguage.notice.saveFailed', { language: uiLanguageLabel(resolvedUiLanguage) })
                : t('settings.uiLanguage.notice.overridden', { language: uiLanguageLabel(resolvedUiLanguage) })}
            </div>
          )}
        </div>

        {/* 翻译与 AI 释义目标语言 */}
        <div className="flex flex-col gap-1.5 pt-3 border-t border-border/50">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="settings-target-language" className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
              {t('settings.targetLanguage.label')}
            </label>
            <span className="text-[9.5px] text-secondary-foreground/55">{t('settings.targetLanguage.synced')}</span>
          </div>
          <select
            id="settings-target-language"
            value={pendingTargetLanguage ?? targetLanguage}
            disabled={!!pendingLanguageRequestId}
            onChange={(e) => requestTargetLanguageSwitch(e.target.value)}
            className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg text-foreground outline-none focus:border-accent disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {TARGET_LANGUAGES.map((def) => (
              <option key={def.code} value={def.code}>{def.label}</option>
            ))}
          </select>
          <span className="text-[9.5px] text-secondary-foreground/60 leading-relaxed">
            {t('settings.targetLanguage.hint')}
          </span>
          {targetNotice && (
            <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] leading-relaxed text-amber-700">
              {targetNoticeText}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

// ── 1. EngineSettings ──

const EngineSettings: FunctionComponent = () => {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [showCollapsed, setShowCollapsed] = useState(false);

  const enginePriority = useStore((state) => state.enginePriority) || [];
  const engineStatuses = useStore((state) => state.engineStatuses) || [];
  const engineConfigs = useStore((state) => state.engineConfigs) || {};
  const testResults = useStore((state) => state.testResults) || {};
  const setEnginePriority = useStore((state) => state.setEnginePriority);
  const setEngineStatuses = useStore((state) => state.setEngineStatuses);
  const testing = useStore((state) => state.testingEngine);
  const setTestingEngine = useStore((state) => state.setTestingEngine);
  const clearTestResultForEngine = useStore((state) => state.clearTestResultForEngine);

  const isCollapsed = (name: string) =>
    COLLAPSED_BY_DEFAULT.includes(name) && !engineStatuses.find((e) => e.name === name)?.configured;
  const indexedPriority = enginePriority.map((name, index) => ({ name, index }));
  const aiEntries = indexedPriority.filter((item) => AI_ENGINE_NAMES.includes(item.name));
  const traditionalEntries = indexedPriority.filter((item) => !AI_ENGINE_NAMES.includes(item.name));
  const collapsedNames = traditionalEntries.map((item) => item.name).filter(isCollapsed);

  const handleDragStart = (index: number) => setDragIndex(index);

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    setOverIndex(index);
  };

  const handleDrop = (dropIndex: number) => {
    if (dragIndex === null || dragIndex === dropIndex) {
      setDragIndex(null);
      setOverIndex(null);
      return;
    }
    const newPriority = [...enginePriority];
    const [moved] = newPriority.splice(dragIndex, 1);
    newPriority.splice(dropIndex, 0, moved);
    setEnginePriority(newPriority);
    postMessage({ type: 'set-engine-priority', priority: newPriority });
    setDragIndex(null);
    setOverIndex(null);
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setOverIndex(null);
  };

  const handleMove = (index: number, direction: 'up' | 'down' | 'top') => {
    if ((direction === 'top' || direction === 'up') && index === 0) return;
    if (direction === 'down' && index === enginePriority.length - 1) return;

    const newPriority = [...enginePriority];
    const [moved] = newPriority.splice(index, 1);
    const targetIndex = direction === 'top' ? 0 : direction === 'up' ? index - 1 : index + 1;
    newPriority.splice(targetIndex, 0, moved);

    setEnginePriority(newPriority);
    postMessage({ type: 'set-engine-priority', priority: newPriority });
  };

  const handleToggleEnabled = (engineName: string, nextEnabled: boolean) => {
    setEngineStatuses(
      engineStatuses.map((item) =>
        item.name === engineName ? { ...item, enabled: nextEnabled } : item
      )
    );
    postMessage({ type: 'set-engine-enabled', engineName, enabled: nextEnabled });
  };

  const handleTest = (engineName: string, config?: Record<string, string>) => {
    const key = config?.profileId ? `${engineName}:${config.profileId}` : engineName;
    clearTestResultForEngine(key);
    setTestingEngine(key);
    postMessage({ type: 'test-engine', engineName, config });
  };

  const handleListModels = (engineName: string, config?: Record<string, string>) => {
    const key = config?.profileId ? `${engineName}:${config.profileId}` : engineName;
    setTestingEngine(key);
    postMessage({ type: 'list-engine-models', engineName, config });
  };

  const handleSave = (engineName: string, config: Record<string, string>) => {
    postMessage({ type: 'save-engine-config', engineName, config });
  };

  const renderEngineCard = (name: string, i: number) => {
    const status = engineStatuses.find((e) => e.name === name);
    const isEnabled = status?.enabled !== false;
    const isConfigured = Boolean(status?.configured);
    const isExpanded = expanded === name;
    const isTesting = testing === name;
    const testResult = testResults[name];
    const isDragging = dragIndex === i;
    const isOver = overIndex === i && dragIndex !== null && dragIndex !== i;

    const badgeLabel = !isEnabled
      ? t('settings.engines.disabled')
      : isConfigured
        ? t('settings.engines.enabled')
        : t('settings.engines.unconfigured');
    const badgeClass = !isEnabled
      ? 'bg-secondary/50 border-border text-secondary-foreground/60'
      : isConfigured
        ? 'bg-success/10 border-success/30 text-success'
        : 'bg-error/5 border-error/20 text-secondary-foreground/60';

    return (
      <div
        key={name}
        draggable
        onDragStart={() => handleDragStart(i)}
        onDragOver={(e) => handleDragOver(e, i)}
        onDrop={() => handleDrop(i)}
        onDragEnd={handleDragEnd}
        className={`rounded-lg border bg-editor-bg/10 overflow-hidden transition-all duration-200 ${
          isExpanded
            ? 'border-accent/40 shadow-sm ring-1 ring-accent/10'
            : 'border-border hover:border-border/80'
        } ${!isEnabled && !isExpanded ? 'opacity-70' : ''} ${
          isDragging ? 'opacity-40 scale-[0.98]' : ''
        } ${isOver ? 'border-accent/60 ring-1 ring-accent/20' : ''}`}
      >
        {isOver && overIndex !== null && overIndex < (dragIndex ?? 0) && (
          <div className="h-0.5 bg-accent rounded-full mx-2 -mt-0.5 mb-1 animate-pulse" />
        )}
        <div
          className="flex items-center justify-between p-3.5 cursor-pointer select-none hover:bg-secondary/15 transition-colors"
          onClick={() => setExpanded(isExpanded ? null : name)}
        >
          <div className="flex items-center gap-3 min-w-0">
            <GripVertical
              className="w-3.5 h-3.5 text-secondary-foreground/40 cursor-grab active:cursor-grabbing flex-shrink-0"
              onMouseDown={(e) => e.stopPropagation()}
            />
            <span className="text-[10px] font-mono font-bold text-secondary-foreground bg-secondary px-2 py-1 rounded-full border border-border flex-shrink-0">
              {i + 1}
            </span>
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-bold text-foreground truncate">
                {status?.displayName || name}
              </span>
              <span className="text-[9px] text-secondary-foreground/60 mt-0.5 font-medium">
                {t('settings.engines.priority', { index: i + 1 })}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
              {i > 0 && (
                <button
                  type="button"
                  title={t('settings.engines.moveTop')}
                  onClick={() => handleMove(i, 'top')}
                  className="p-1 rounded text-secondary-foreground/60 hover:text-foreground hover:bg-secondary/40 transition-colors"
                >
                  <ArrowUpToLine className="w-3 h-3" />
                </button>
              )}
              {i > 0 && (
                <button
                  type="button"
                  title={t('settings.engines.moveUp')}
                  onClick={() => handleMove(i, 'up')}
                  className="p-1 rounded text-secondary-foreground/60 hover:text-foreground hover:bg-secondary/40 transition-colors"
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
              )}
              {i < enginePriority.length - 1 && (
                <button
                  type="button"
                  title={t('settings.engines.moveDown')}
                  onClick={() => handleMove(i, 'down')}
                  className="p-1 rounded text-secondary-foreground/60 hover:text-foreground hover:bg-secondary/40 transition-colors"
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                title={isEnabled ? t('settings.engines.toggleDisable') : t('settings.engines.toggleEnable')}
                onClick={() => handleToggleEnabled(name, !isEnabled)}
                className={`ml-1 text-[9px] font-bold px-2 py-0.5 rounded-full border transition-colors ${badgeClass}`}
              >
                {badgeLabel}
              </button>
            </div>
            {isExpanded ? (
              <ChevronUp className="w-3.5 h-3.5 text-secondary-foreground/60" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-secondary-foreground/60" />
            )}
          </div>
        </div>

        {isExpanded &&
          (name === 'openai' ? (
            <OpenAiProfilesForm
              OllamaPicker={OllamaPicker}
              config={engineConfigs[name] || {}}
              onSave={(config) => handleSave(name, config)}
              onTest={(config) => handleTest(name, config)}
              onListModels={(config) => handleListModels(name, config)}
              isTesting={isTesting}
            />
          ) : (
            <EngineConfigForm
              engineName={name}
              config={engineConfigs[name] || {}}
              fields={ENGINE_FIELDS[name] || []}
              onSave={(config) => handleSave(name, config)}
              onTest={(config) => handleTest(name, config)}
              isTesting={isTesting}
              testResult={testResult}
            />
          ))}
        {isOver && overIndex !== null && overIndex > (dragIndex ?? 0) && (
          <div className="h-0.5 bg-accent rounded-full mx-2 -mb-0.5 mt-1 animate-pulse" />
        )}
      </div>
    );
  };

  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border shadow-sm">
      <div className="flex items-center gap-2 px-3.5 py-2 border-b border-border bg-editor-bg">
        <Sparkles className="w-4 h-4 text-accent animate-pulse" />
        <span className="text-[11px] font-semibold tracking-wider text-secondary-foreground uppercase">
          {t('settings.engines.section')}
        </span>
      </div>
      <div className="p-3.5">
        <div className="flex items-start gap-1.5 p-2.5 rounded bg-secondary/35 border border-border/30 text-secondary-foreground text-xs leading-relaxed mb-4">
          <Info className="w-3.5 h-3.5 mt-0.5 text-accent flex-shrink-0" />
          <p>
            {t('settings.engines.infoBefore')}<b>{t('settings.engines.infoStrong')}</b>{t('settings.engines.infoAfter')}
          </p>
        </div>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5 px-0.5">
              <span className="text-[11px] font-semibold text-foreground">
                {t('settings.engines.group.ai')}
              </span>
              <span className="text-[11px] text-secondary-foreground/75">
                {t('settings.engines.group.aiDesc')}
              </span>
            </div>
            <div className="flex flex-col gap-2.5">
              {aiEntries.map(({ name, index }) => renderEngineCard(name, index))}
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-3 border-t border-border/50">
            <div className="flex flex-col gap-0.5 px-0.5">
              <span className="text-[11px] font-semibold text-secondary-foreground">
                {t('settings.engines.group.traditional')}
              </span>
              <span className="text-[11px] text-secondary-foreground/70">
                {t('settings.engines.group.traditionalDesc')}
              </span>
            </div>
            <div className="flex flex-col gap-2.5">
              {traditionalEntries.map(({ name, index }) =>
                isCollapsed(name) && !showCollapsed ? null : renderEngineCard(name, index)
              )}
            </div>
            {collapsedNames.length > 0 && (
              <button
                type="button"
                onClick={() => setShowCollapsed(!showCollapsed)}
                className="mt-1 flex items-center gap-1 text-[11px] text-secondary-foreground hover:text-foreground transition-colors"
              >
                {showCollapsed ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                {showCollapsed
                  ? t('settings.engines.collapseMore')
                  : t('settings.engines.moreEngines', {
                      names: collapsedNames
                        .map((n) => engineStatuses.find((e) => e.name === n)?.displayName || n)
                        .join(t('common.listSeparator'))
                    })}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};

// ── EngineConfigForm (Baidu / DeepL / Custom HTTP) ──

interface EngineConfigFormProps {
  engineName: string;
  config: EngineConfigFields;
  fields: EngineField[];
  onSave: (config: Record<string, string>) => void;
  onTest: (config: Record<string, string>) => void;
  isTesting: boolean;
  testResult: EngineTestResult | null | undefined;
}

const EMPTY_FIELD_VALUE = (field: EngineField): string | boolean =>
  field.type === 'toggle' ? false : '';

const EngineConfigForm: FunctionComponent<EngineConfigFormProps> = ({
  engineName,
  config,
  fields,
  onSave,
  onTest,
  isTesting,
  testResult
}) => {
  const { t } = useI18n();
  const [formState, setFormState] = useState<Record<string, string | boolean>>({});
  const [saved, setSaved] = useState(false);
  const [showPasswords, setShowPasswords] = useState<Record<string, boolean>>({});

  const dirty = Object.keys(formState).length > 0;

  const valueOf = (key: string): string | boolean => {
    if (formState[key] !== undefined) return formState[key];
    const fromConfig = (config as Record<string, string | boolean>)[key];
    if (fromConfig !== undefined && fromConfig !== '') {
      const field = fields.find((f) => f.key === key);
      if (field?.type === 'toggle') return String(fromConfig) === 'true';
      return fromConfig;
    }
    const field = fields.find((f) => f.key === key);
    return field ? EMPTY_FIELD_VALUE(field) : '';
  };

  const handleChange = (key: string, value: string | boolean) => {
    setFormState((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
  };

  const collectValues = (): Record<string, string> => {
    const values: Record<string, string> = {};
    for (const field of fields) {
      const val = valueOf(field.key);
      values[field.key] = field.type === 'toggle' ? String(Boolean(val)) : String(val ?? '');
    }
    return values;
  };

  const handleSaveClick = () => {
    onSave(collectValues());
    setFormState({});
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  return (
    <div className="p-4 border-t border-border bg-editor-bg/5 flex flex-col gap-3.5 animate-in slide-in-from-top-1 duration-150">
      {engineName === 'custom' && (
        <div className="text-[10px] text-secondary-foreground/75 bg-secondary/20 p-2.5 rounded border border-border/40 leading-relaxed flex flex-col gap-1 font-sans">
          <div className="font-bold text-accent">{t('settings.customExample.title')}</div>
          <p>{t('settings.customExample.desc')}</p>
          <div className="grid grid-cols-[65px_1fr] gap-x-2 gap-y-1 mt-1.5 font-mono text-[9px] bg-secondary/10 p-2 rounded border border-border/20">
            <span className="font-sans font-bold text-foreground">{t('settings.customExample.url')}</span>
            <code className="text-foreground select-all bg-secondary/50 px-1 rounded truncate">
              https://api.mytranslator.com/v1/translate
            </code>
            <span className="font-sans font-bold text-foreground">{t('settings.customExample.headers')}</span>
            <code className="text-foreground select-all bg-secondary/50 px-1 rounded truncate">
              {'{"Authorization": "Bearer my_token"}'}
            </code>
            <span className="font-sans font-bold text-foreground">{t('settings.customExample.body')}</span>
            <code className="text-foreground select-all bg-secondary/50 px-1 rounded truncate">
              {'{"text": "{{text}}", "target_lang": "{{target_lang}}"}'}
            </code>
            <span className="font-sans font-bold text-foreground">{t('settings.customExample.responsePath')}</span>
            <code className="text-foreground select-all bg-secondary/50 px-1 rounded truncate">
              data.translatedText
            </code>
          </div>
          <p className="mt-1 text-[9px] opacity-80">
            {t('settings.customExample.noteBefore')}<code className="font-semibold text-accent bg-secondary/30 px-1 rounded">{'{{text}}'}</code>{' '}
            {t('settings.customExample.notePlaceholderIs')}<code className="font-semibold text-accent bg-secondary/30 px-1 rounded">{'{{target_lang}}'}</code>{' '}
            {t('settings.customExample.noteTargetLangReplaced')}
          </p>
        </div>
      )}

      {fields.map((field) => (
        <div key={field.key} className="flex flex-col gap-1.5">
          <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
            {fieldLabel(field, t)}
          </label>

          {field.type === 'toggle' ? (
            <ToggleSwitch
              checked={Boolean(valueOf(field.key))}
              onChange={(checked) => handleChange(field.key, checked)}
            />
          ) : field.type === 'textarea' ? (
            <textarea
              className="w-full px-3 py-2 text-xs rounded border border-border bg-editor-bg placeholder-secondary-foreground/40 text-foreground outline-none focus:border-accent font-mono resize-y min-h-[50px] leading-relaxed"
              placeholder={fieldPlaceholder(field, t)}
              value={String(valueOf(field.key) ?? '')}
              onChange={(e) => handleChange(field.key, e.target.value)}
              rows={3}
            />
          ) : field.type === 'password' ? (
            <div className="relative flex items-center">
              <input
                type={showPasswords[field.key] ? 'text' : 'password'}
                className="w-full pl-3 pr-9 py-1.5 text-xs rounded border border-border bg-editor-bg placeholder-secondary-foreground/40 text-foreground outline-none focus:border-accent font-mono"
                placeholder={fieldPlaceholder(field, t)}
                value={String(valueOf(field.key) ?? '')}
                onChange={(e) => handleChange(field.key, e.target.value)}
              />
              <button
                type="button"
                onClick={() =>
                  setShowPasswords((prev) => ({ ...prev, [field.key]: !prev[field.key] }))
                }
                className="absolute right-2 text-secondary-foreground/50 hover:text-foreground p-1 rounded"
              >
                {showPasswords[field.key] ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          ) : (
            <input
              type="text"
              className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg placeholder-secondary-foreground/40 text-foreground outline-none focus:border-accent font-mono"
              placeholder={fieldPlaceholder(field, t)}
              value={String(valueOf(field.key) ?? '')}
              onChange={(e) => handleChange(field.key, e.target.value)}
              spellCheck={false}
            />
          )}
        </div>
      ))}

      <div className="flex items-center gap-2 justify-end mt-1.5">
        {dirty && !saved && (
          <span className="text-[10px] text-accent mr-auto">{t('common.unsavedChanges')}</span>
        )}
        <button
          type="button"
          onClick={() => onTest(collectValues())}
          disabled={isTesting}
          className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded border border-border bg-secondary text-secondary-foreground hover:bg-secondary-hover transition-colors disabled:opacity-60"
        >
          <Play className={`w-3.5 h-3.5 text-accent ${isTesting ? 'animate-pulse' : ''}`} />
          {isTesting ? t('settings.test.testing') : t('settings.test.button')}
        </button>
        <button
          type="button"
          onClick={handleSaveClick}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded text-white transition-all ${
            saved ? 'bg-success hover:bg-success' : 'bg-primary hover:bg-primary-hover shadow-sm'
          }`}
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          {saved ? t('settings.test.saved') : t('settings.test.save')}
        </button>
      </div>

      {testResult && (
        <div
          className={`flex gap-2 items-start p-3 rounded-md border text-xs leading-relaxed animate-in fade-in duration-200 mt-1 ${
            testResult.success
              ? 'bg-success/10 border-success/20 text-success'
              : 'bg-error/10 border-error/20 text-error'
          }`}
        >
          {testResult.success ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0 text-success" />
          ) : (
            <XCircle className="w-4 h-4 mt-0.5 flex-shrink-0 text-error" />
          )}
          <div className="flex-1 flex flex-col gap-1 min-w-0">
            <div className="break-all font-mono">
              {testResult.translatedText !== undefined
                ? t('settings.test.success', { detail: testResult.translatedText })
                : testResult.modelsCount !== undefined && testResult.modelsCount > 0
                  ? `${testResult.message}${t('settings.test.modelsCountSuffix', { count: testResult.modelsCount })}`
                  : testResult.message}
            </div>
            {testResult.hint && (
              <div className="text-[10px] font-sans opacity-90">{testResult.hint}</div>
            )}
            {(testResult.requestUrl || testResult.elapsedMs !== undefined) && (
              <div className="text-[9px] font-mono opacity-60 break-all">
                {testResult.requestUrl ? t('settings.test.request', { url: testResult.requestUrl }) : ''}
                {testResult.requestUrl && testResult.elapsedMs !== undefined ? ' · ' : ''}
                {testResult.elapsedMs !== undefined ? t('settings.test.elapsed', { ms: testResult.elapsedMs }) : ''}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// ── 2. AppearanceSettings (即时生效，无需手动点保存) ──

const AppearanceSettings: FunctionComponent = () => {
  const { t } = useI18n();
  const layoutConfig = useStore((state) => state.layoutConfig);
  const setLayoutConfig = useStore((state) => state.setLayoutConfig);
  const sidePanelAutoOpen = useStore((state) => state.sidePanelAutoOpen);
  const setSidePanelAutoOpen = useStore((state) => state.setSidePanelAutoOpen);
  const sidePanelDefaultTab = useStore((state) => state.sidePanelDefaultTab);
  const setSidePanelDefaultTab = useStore((state) => state.setSidePanelDefaultTab);

  const handleAutoOpenChange = (checked: boolean) => {
    setSidePanelAutoOpen(checked);
    postMessage({
      type: 'save-general-settings',
      settings: { sidePanelAutoOpen: checked }
    });
  };

  const handleDefaultTabChange = (value: 'journal' | 'translation') => {
    setSidePanelDefaultTab(value);
    postMessage({
      type: 'save-general-settings',
      settings: { sidePanelDefaultTab: value }
    });
  };

  const updateLayoutField = <K extends 'theme' | 'renderScale' | 'hoverHighlightStyle' | 'experimentalOverlay'>(
    key: K,
    val: NonNullable<typeof layoutConfig>[K]
  ) => {
    setLayoutConfig({ ...layoutConfig, [key]: val });
    postMessage({
      type: 'save-general-settings',
      settings: { layout: { [key]: val } }
    });
  };

  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border shadow-sm">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-editor-bg">
        <div className="flex items-center gap-2">
          <Palette className="w-4 h-4 text-accent" />
          <span className="text-[11px] font-semibold tracking-wider text-secondary-foreground uppercase">
            {t('settings.appearance.section')}
          </span>
        </div>
        <span className="text-[9.5px] text-secondary-foreground/55">{t('settings.appearance.instant')}</span>
      </div>

      <div className="p-3.5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col">
            <span className="text-xs text-foreground font-medium">{t('settings.appearance.autoOpen')}</span>
            <span className="text-[11px] text-secondary-foreground/70">
              {t('settings.appearance.autoOpenHint')}
            </span>
          </div>
          <ToggleSwitch checked={sidePanelAutoOpen} onChange={handleAutoOpenChange} />
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[11px] font-semibold text-secondary-foreground/85 tracking-wider">
            {t('settings.appearance.defaultTab')}
          </label>
          <select
            className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg text-foreground outline-none focus:border-accent"
            value={sidePanelDefaultTab}
            onChange={(e) => handleDefaultTabChange(e.target.value as 'journal' | 'translation')}
          >
            <option value="journal">{t('settings.appearance.defaultTab.journal')}</option>
            <option value="translation">{t('settings.appearance.defaultTab.translation')}</option>
          </select>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
            {t('settings.appearance.theme')}
          </label>
          <select
            className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg text-foreground outline-none focus:border-accent"
            value={layoutConfig?.theme ?? 'auto'}
            onChange={(e) => updateLayoutField('theme', e.target.value as LayoutConfig['theme'])}
          >
            <option value="auto">{t('settings.appearance.theme.auto')}</option>
            <option value="light">{t('settings.appearance.theme.light')}</option>
            <option value="white">{t('settings.appearance.theme.white')}</option>
            <option value="dark">{t('settings.appearance.theme.dark')}</option>
          </select>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
            {t('settings.appearance.renderScale')}
          </label>
          <select
            className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg text-foreground outline-none focus:border-accent"
            value={layoutConfig?.renderScale ?? 'auto'}
            onChange={(e) =>
              updateLayoutField('renderScale', e.target.value as 'auto' | 'balanced' | 'high')
            }
          >
            <option value="auto">{t('settings.appearance.renderScale.auto')}</option>
            <option value="balanced">{t('settings.appearance.renderScale.balanced')}</option>
            <option value="high">{t('settings.appearance.renderScale.high')}</option>
          </select>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
            {t('settings.appearance.hoverStyle')}
          </label>
          <select
            className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg text-foreground outline-none focus:border-accent"
            value={layoutConfig?.hoverHighlightStyle ?? 'overlay'}
            onChange={(e) =>
              updateLayoutField('hoverHighlightStyle', e.target.value as 'overlay' | 'bar')
            }
          >
            <option value="overlay">{t('settings.appearance.hoverStyle.overlay')}</option>
            <option value="bar">{t('settings.appearance.hoverStyle.bar')}</option>
          </select>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/40">
          <div className="flex flex-col">
            <span className="text-xs text-foreground font-medium">{t('settings.appearance.experimentalOverlay')}</span>
            <span className="text-[11px] text-secondary-foreground/70">
              {t('settings.appearance.experimentalOverlayHint')}
            </span>
          </div>
          <ToggleSwitch
            checked={Boolean(layoutConfig?.experimentalOverlay)}
            onChange={(checked) => updateLayoutField('experimentalOverlay', checked)}
          />
        </div>
      </div>
    </section>
  );
};

// ── 3. JournalSourceSettings (含自动查询开关，即时生效) ──

const JournalSourceSettings: FunctionComponent = () => {
  const { t } = useI18n();
  const journalEnabled = useStore((state) => state.journalEnabled);
  const setJournalEnabled = useStore((state) => state.setJournalEnabled);
  const journalSource = useStore((state) => state.journalSource) || { type: 'ablesci' };
  const setJournalSource = useStore((state) => state.setJournalSource);

  const handleToggleEnabled = (checked: boolean) => {
    setJournalEnabled(checked);
    postMessage({
      type: 'save-general-settings',
      settings: { journalEnabled: checked }
    });
  };

  const handleSourceChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value as JournalSourceType;
    setJournalSource({ type: val });
    postMessage({
      type: 'save-general-settings',
      settings: { journalSource: { type: val } }
    });
  };

  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border shadow-sm">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-editor-bg">
        <div className="flex items-center gap-2">
          <Network className="w-4 h-4 text-purple-400" />
          <span className="text-[11px] font-semibold tracking-wider text-secondary-foreground uppercase">
            {t('settings.journal.section')}
          </span>
        </div>
        <span className="text-[9.5px] text-secondary-foreground/55">{t('settings.appearance.instant')}</span>
      </div>
      <div className="p-3.5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col">
            <span className="text-xs text-foreground font-medium">{t('settings.journal.toggle')}</span>
            <span className="text-[9.5px] text-secondary-foreground/65">
              {t('settings.journal.toggleHint')}
            </span>
          </div>
          <ToggleSwitch checked={journalEnabled} onChange={handleToggleEnabled} />
        </div>

        {journalEnabled && (
          <div className="flex flex-col gap-1.5 pt-1 border-t border-border/40">
            <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
              {t('settings.journal.source')}
            </label>
            <div className="relative">
              <select
                className="w-full px-3 py-2 text-xs rounded-md border border-border bg-editor-bg text-foreground outline-none focus:border-accent/60 appearance-none cursor-pointer pr-9"
                value={journalSource?.type || 'ablesci'}
                onChange={handleSourceChange}
              >
                <option value="ablesci">{t('settings.journal.source.ablesci')}</option>
                <option value="letpub">{t('settings.journal.source.letpub')}</option>
              </select>
              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-secondary-foreground/60 pointer-events-none" />
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

// ── 3b. AcademicDataSettings (BYOK 学术数据源，加密存于 SecretStorage) ──

const AcademicDataSettings: FunctionComponent = () => {
  const { t } = useI18n();
  const config = useStore((state) => state.academicDataConfig) || { openalexApiKey: '', semanticScholarApiKey: '' };
  const setAcademicDataConfig = useStore((state) => state.setAcademicDataConfig);
  const [openalexKey, setOpenalexKey] = useState(config.openalexApiKey || '');
  const [semanticScholarKey, setSemanticScholarKey] = useState(config.semanticScholarApiKey || '');
  const [showOpenalex, setShowOpenalex] = useState(false);
  const [showSemanticScholar, setShowSemanticScholar] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (dirty) return;
    setOpenalexKey(config.openalexApiKey || '');
    setSemanticScholarKey(config.semanticScholarApiKey || '');
  }, [config.openalexApiKey, config.semanticScholarApiKey, dirty]);

  useEffect(() => () => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
  }, []);

  const handleSave = () => {
    const next = {
      openalexApiKey: openalexKey.trim(),
      semanticScholarApiKey: semanticScholarKey.trim()
    };
    setAcademicDataConfig(next);
    postMessage({ type: 'save-academic-data-config', config: next });
    setDirty(false);
    setSaved(true);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => setSaved(false), 2500);
  };

  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border shadow-sm">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-editor-bg">
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4 text-accent" />
          <span className="text-[11px] font-semibold tracking-wider text-secondary-foreground uppercase">
            {t('settings.academic.section')}
          </span>
        </div>
        <span className="text-[9.5px] text-secondary-foreground/55">BYOK</span>
      </div>
      <div className="p-3.5 flex flex-col gap-3">
        <div className="flex items-start gap-1.5 p-2.5 rounded bg-secondary/35 border border-border/30 text-secondary-foreground text-[10px] leading-relaxed">
          <Info className="w-3.5 h-3.5 mt-0.5 text-accent flex-shrink-0" />
          <span>{t('settings.academic.description')}</span>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
            {t('settings.academic.openalex.label')}
          </label>
          <div className="relative flex items-center">
            <input
              type={showOpenalex ? 'text' : 'password'}
              className="w-full pl-3 pr-9 py-1.5 text-xs rounded border border-border bg-editor-bg placeholder-secondary-foreground/40 text-foreground outline-none focus:border-accent font-mono"
              placeholder={t('settings.academic.openalex.placeholder')}
              value={openalexKey}
              onChange={(e) => { setOpenalexKey(e.target.value); setDirty(true); setSaved(false); }}
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => setShowOpenalex((v) => !v)}
              className="absolute right-2 text-secondary-foreground/50 hover:text-foreground p-1 rounded"
              title={showOpenalex ? t('common.hide') : t('common.show')}
            >
              {showOpenalex ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[9.5px] text-secondary-foreground/65 leading-relaxed">
            <span>{t('settings.academic.openalex.hint')}</span>
            <a
              href="https://openalex.org/settings/api"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-accent hover:underline font-medium shrink-0"
            >
              {t('settings.academic.openalex.applyLink')}
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
            {t('settings.academic.semanticScholar.label')}
          </label>
          <div className="relative flex items-center">
            <input
              type={showSemanticScholar ? 'text' : 'password'}
              className="w-full pl-3 pr-9 py-1.5 text-xs rounded border border-border bg-editor-bg placeholder-secondary-foreground/40 text-foreground outline-none focus:border-accent font-mono"
              placeholder={t('settings.academic.semanticScholar.placeholder')}
              value={semanticScholarKey}
              onChange={(e) => { setSemanticScholarKey(e.target.value); setDirty(true); setSaved(false); }}
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => setShowSemanticScholar((v) => !v)}
              className="absolute right-2 text-secondary-foreground/50 hover:text-foreground p-1 rounded"
              title={showSemanticScholar ? t('common.hide') : t('common.show')}
            >
              {showSemanticScholar ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[9.5px] text-secondary-foreground/65 leading-relaxed">
            <span>{t('settings.academic.semanticScholar.hint')}</span>
            <a
              href="https://www.semanticscholar.org/product/api#api-key-form"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-accent hover:underline font-medium shrink-0"
            >
              {t('settings.academic.semanticScholar.applyLink')}
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          </div>
        </div>

        <div className="text-[9.5px] text-secondary-foreground/60 leading-relaxed">
          {t('settings.academic.storageNote')}
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleSave}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded text-white transition-all ${
              saved ? 'bg-success hover:bg-success' : 'bg-primary hover:bg-primary-hover shadow-sm'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {saved ? t('settings.academic.saved') : t('settings.academic.save')}
          </button>
        </div>
      </div>
    </section>
  );
};

// ── 4. AdvancedLayoutModelSettings (关闭时折叠端点配置) ──

const AdvancedLayoutModelSettings: FunctionComponent = () => {
  const { t } = useI18n();
  const defaultEndpoint = 'http://127.0.0.1:8765/layout';
  const layoutConfig = useStore((state) => state.layoutConfig);
  const setLayoutConfig = useStore((state) => state.setLayoutConfig);

  const useModel = layoutConfig?.useModel ?? false;
  const [modelEndpoint, setModelEndpoint] = useState(layoutConfig?.modelEndpoint ?? '');
  const [timeoutMs, setTimeoutMs] = useState(String(layoutConfig?.timeoutMs ?? 3500));
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (dirty) return;
    setModelEndpoint(layoutConfig?.modelEndpoint ?? '');
    setTimeoutMs(String(layoutConfig?.timeoutMs ?? 3500));
  }, [layoutConfig?.modelEndpoint, layoutConfig?.timeoutMs]);

  const handleToggleModel = (checked: boolean) => {
    const nextEndpoint = checked ? (modelEndpoint.trim() || defaultEndpoint) : modelEndpoint.trim();
    if (checked && !modelEndpoint.trim()) {
      setModelEndpoint(defaultEndpoint);
    }
    setLayoutConfig({ ...layoutConfig, useModel: checked, modelEndpoint: nextEndpoint });
    postMessage({
      type: 'save-general-settings',
      settings: {
        layout: {
          useModel: checked,
          ...(checked ? { modelEndpoint: nextEndpoint } : {})
        }
      }
    });
  };

  const handleSaveEndpoint = () => {
    const parsed = Number(timeoutMs);
    const normalizedTimeout = Number.isFinite(parsed)
      ? Math.max(500, Math.min(20000, Math.round(parsed)))
      : 3500;
    const normalizedEndpoint = useModel
      ? (modelEndpoint.trim() || defaultEndpoint)
      : modelEndpoint.trim();

    setModelEndpoint(normalizedEndpoint);
    setTimeoutMs(String(normalizedTimeout));
    postMessage({
      type: 'save-general-settings',
      settings: {
        layout: {
          useModel,
          modelEndpoint: normalizedEndpoint,
          timeoutMs: normalizedTimeout
        }
      }
    });
    setDirty(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border shadow-sm">
      <div className="flex items-center gap-2 px-3.5 py-2 border-b border-border bg-editor-bg">
        <Bot className="w-4 h-4 text-accent" />
        <span className="text-[11px] font-semibold tracking-wider text-secondary-foreground uppercase">
          {t('settings.layoutModel.section')}
        </span>
      </div>
      <div className="p-3.5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col">
            <span className="text-xs text-foreground font-medium">{t('settings.layoutModel.toggle')}</span>
            <span className="text-[9.5px] text-secondary-foreground/65">
              {t('settings.layoutModel.toggleHint')}
            </span>
          </div>
          <ToggleSwitch checked={useModel} onChange={handleToggleModel} />
        </div>

        {useModel && (
          <div className="flex flex-col gap-3 pt-2.5 border-t border-border/50 animate-in slide-in-from-top-1 duration-150">
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
                {t('settings.layoutModel.endpoint')}
              </label>
              <input
                type="text"
                className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg placeholder-secondary-foreground/40 text-foreground outline-none focus:border-accent font-mono"
                placeholder={defaultEndpoint}
                value={modelEndpoint}
                onChange={(e) => {
                  setModelEndpoint(e.target.value);
                  setDirty(true);
                  setSaved(false);
                }}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-semibold text-secondary-foreground/80 tracking-wider uppercase">
                {t('settings.layoutModel.timeout')}
              </label>
              <input
                type="number"
                min={500}
                max={20000}
                step={100}
                className="w-full px-3 py-1.5 text-xs rounded border border-border bg-editor-bg placeholder-secondary-foreground/40 text-foreground outline-none focus:border-accent font-mono"
                value={timeoutMs}
                onChange={(e) => {
                  setTimeoutMs(e.target.value);
                  setDirty(true);
                  setSaved(false);
                }}
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              {dirty && !saved && (
                <span className="text-[10px] text-accent">{t('common.unsavedChanges')}</span>
              )}
              <button
                type="button"
                onClick={handleSaveEndpoint}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded text-white transition-all ${
                  saved ? 'bg-success hover:bg-success' : 'bg-primary hover:bg-primary-hover shadow-sm'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {saved ? t('settings.layoutModel.saved') : t('settings.layoutModel.save')}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

// ── 5. GeneralSettings (缓存上限可调 + 内联二次点击确认) ──

const GeneralSettings: FunctionComponent = () => {
  const { t } = useI18n();
  const cacheMaxSize = useStore((state) => state.cacheMaxSize) ?? 500;
  const setCacheMaxSize = useStore((state) => state.setCacheMaxSize);
  const cacheSize = useStore((state) => state.cacheSize) ?? 0;
  const [maxInput, setMaxInput] = useState(String(cacheMaxSize));
  const { isConfirming, trigger } = useInlineConfirm(3000);

  useEffect(() => {
    setMaxInput(String(cacheMaxSize));
  }, [cacheMaxSize]);

  const commitCacheMaxSize = (raw: string) => {
    const parsed = Number(raw);
    const clamped = Number.isFinite(parsed)
      ? Math.max(50, Math.min(5000, Math.round(parsed)))
      : cacheMaxSize;
    setMaxInput(String(clamped));
    if (clamped !== cacheMaxSize) {
      setCacheMaxSize(clamped);
      postMessage({
        type: 'save-general-settings',
        settings: { cacheMaxSize: clamped }
      });
    }
  };

  const confirmingCache = isConfirming('clear-cache');
  const confirmingHistory = isConfirming('clear-history');

  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border shadow-sm">
      <div className="flex items-center gap-2 px-3.5 py-2 border-b border-border bg-editor-bg">
        <Settings className="w-4 h-4 text-secondary-foreground/80" />
        <span className="text-[11px] font-semibold tracking-wider text-secondary-foreground uppercase">
          {t('settings.maintenance.section')}
        </span>
      </div>
      <div className="p-3.5 flex flex-col gap-3.5">
        <div className="flex justify-between items-center text-xs">
          <div className="flex items-center gap-2 text-secondary-foreground">
            <Database className="w-4 h-4 opacity-70" />
            <span>{t('settings.maintenance.cached')}</span>
          </div>
          <span className="font-mono font-bold bg-secondary/65 px-2 py-0.5 rounded border border-border">
            {t('settings.maintenance.count', { count: cacheSize })}
          </span>
        </div>

        <div className="flex justify-between items-center gap-3 text-xs">
          <div className="flex flex-col">
            <div className="flex items-center gap-2 text-secondary-foreground">
              <Database className="w-4 h-4 opacity-70" />
              <span>{t('settings.maintenance.max')}</span>
            </div>
            <span className="text-[9.5px] text-secondary-foreground/60 ml-6">
              {t('settings.maintenance.maxHint')}
            </span>
          </div>
          <input
            type="number"
            min={50}
            max={5000}
            step={50}
            value={maxInput}
            onChange={(e) => setMaxInput(e.target.value)}
            onBlur={(e) => commitCacheMaxSize(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                (e.target as HTMLInputElement).blur();
              }
            }}
            className="w-24 px-2.5 py-1 text-right text-xs font-mono font-bold rounded border border-border bg-editor-bg text-foreground outline-none focus:border-accent"
          />
        </div>

        <div className="flex gap-2.5 mt-1">
          <button
            type="button"
            onClick={() => trigger('clear-cache', () => postMessage({ type: 'clear-cache' }))}
            className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded border transition-all duration-150 ${
              confirmingCache
                ? 'border-error bg-error text-white shadow-sm'
                : 'border-border bg-secondary text-secondary-foreground hover:bg-secondary-hover hover:text-foreground'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{confirmingCache ? t('settings.maintenance.clearCacheConfirm', { count: cacheSize }) : t('settings.maintenance.clearCache')}</span>
          </button>
          <button
            type="button"
            onClick={() => trigger('clear-history', () => postMessage({ type: 'clear-history' }))}
            className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded border transition-all duration-150 ${
              confirmingHistory
                ? 'border-error bg-error text-white shadow-sm'
                : 'border-border bg-secondary text-secondary-foreground hover:bg-secondary-hover hover:text-foreground'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{confirmingHistory ? t('settings.maintenance.clearHistoryConfirm') : t('settings.maintenance.clearHistory')}</span>
          </button>
        </div>
      </div>
    </section>
  );
};

// ── 6. BuildInfo ──

const BuildInfo: FunctionComponent = () => {
  const { t } = useI18n();
  return (
    <section className="glass-panel rounded-lg overflow-hidden border border-border shadow-sm">
      <div className="flex items-center gap-2 px-3.5 py-2 border-b border-border bg-editor-bg">
        <Info className="w-4 h-4 text-secondary-foreground/80" />
        <span className="text-[11px] font-semibold tracking-wider text-secondary-foreground uppercase">
          {t('settings.buildInfo.section')}
        </span>
      </div>
      <div className="p-3.5">
        <div className="flex flex-col gap-2 text-xs text-secondary-foreground font-mono">
          <div className="flex justify-between">
            <span>Version</span>
            <span className="text-foreground">{BUILD_INFO.version}</span>
          </div>
          <div className="flex justify-between">
            <span>Git</span>
            <span className="text-foreground">{BUILD_INFO.hash}</span>
          </div>
          <div className="flex justify-between">
            <span>Build</span>
            <span className="text-foreground">{BUILD_INFO.date || 'dev'}</span>
          </div>
        </div>
      </div>
    </section>
  );
};
