import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { ConfigService } from '../services/configService';
import { EventQueue } from './queue';
import { batchSize, panelFeatures, sanitize, validEvent, type Usage } from './schema';

export const DEFAULT_TELEMETRY_ENDPOINT = 'https://api.chunzen.haocit.com/v1/events';
const endpoint = (process.env.CHUNZEN_TELEMETRY_ENDPOINT ?? DEFAULT_TELEMETRY_ENDPOINT).trim();
const setting = 'chunzen.telemetry.enabled';
const privacy = 'https://github.com/itcuihao/chunzen/blob/main/PRIVACY.md';

type TrackArgs<T extends Usage = Usage> = T extends Usage
  ? keyof T extends 'event' ? [T['event']] : [T['event'], Omit<T, 'event'>]
  : never;

let session: Session | undefined;

export function initTelemetry(context: vscode.ExtensionContext): void {
  if (!endpoint || session) return;
  try {
    session = new Session(context);
    session.start();
  } catch {
    void disposeTelemetry();
  }
}

export function track(...[event, props]: TrackArgs): void {
  try {
    const usage = sanitize(event, props);
    if (usage) session?.log(usage);
  } catch { /* Optional telemetry must never interrupt the action. */ }
}

export function trackWaitlistClick(): void {
  track('waitlist_click');
}

export function trackEngineSuccess(name: string, saved?: ConfigService): void {
  try {
    const usage = sanitize('key_config_success', { engine: name });
    if (usage?.event !== 'key_config_success' || !session) return;
    if (saved && !saved.getEngineStatuses().some(e => e.name === name && e.configured)) return;
    track('key_config_success', { engine: usage.engine });
  } catch { /* A settings read failure is not a save failure. */ }
}

export function trackPanelEvent(event: unknown, props?: unknown): void {
  const usage = sanitize(event, props);
  if (usage?.event === 'key_config_open') track('key_config_open');
  if (usage?.event === 'cloud_cta_click') track('cloud_cta_click');
  if (usage?.event === 'feature_use' && panelFeatures.some(feature => feature === usage.feature)) {
    track('feature_use', { feature: usage.feature });
  }
}

export async function disposeTelemetry(): Promise<void> {
  const current = session;
  session = undefined;
  try { await current?.stop(); } catch { /* best effort */ }
}

class Session {
  private readonly config = new ConfigService();
  private readonly queue = new EventQueue();
  private readonly listeners: vscode.Disposable[] = [];
  private readonly logger: vscode.TelemetryLogger;
  private timer?: ReturnType<typeof setInterval>;
  private flight?: Promise<void>;
  private controller?: AbortController;
  private installId?: string;
  private firstSuccess = false;
  private noticed = false;
  private disabled = false;
  private readonly context: vscode.ExtensionContext;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
    this.logger = vscode.env.createTelemetryLogger({
      sendEventData: (name, data) => {
        // VS Code prefixes usage names with the extension identifier.
        const usage = sanitize(name.slice(name.lastIndexOf('/') + 1), data);
        if (!usage || !this.enabled() || !this.installId) return;
        const payload = {
          ...usage, installId: this.installId, extVersion: context.extension.packageJSON.version,
          vscodeVersion: vscode.version, platform: process.platform, uiLanguage: vscode.env.language,
          appName: vscode.env.appName, timestamp: Date.now()
        };
        if (validEvent(payload) && this.queue.enqueue(payload)) void this.flush();
      },
      sendErrorData: () => {}
    }, { ignoreBuiltInCommonProperties: true, ignoreUnhandledErrors: true });
  }

  start(): void {
    this.firstSuccess = this.context.globalState.get('telemetry.firstSuccess') === true;
    this.listeners.push(this.logger.onDidChangeEnableStates(() => this.refresh()));
    this.listeners.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration(setting)) this.refresh();
    }));
    this.timer = setInterval(() => void this.flush(), 60_000);
    this.refresh();
  }

  private enabled(): boolean {
    try { return !this.disabled && this.logger.isUsageEnabled && this.config.telemetryEnabled(); }
    catch { return false; }
  }

  private refresh(): void {
    if (!this.enabled()) return this.clear();
    try {
      if (!this.installId) {
        this.installId = this.context.globalState.get<string>('telemetry.installId');
        if (!this.installId) {
          this.installId = randomUUID();
          this.save('telemetry.installId', this.installId);
        }
      }
      if (!this.noticed && !this.context.globalState.get('telemetry.noticed')) {
        this.noticed = true;
        void this.notice().catch(() => {});
      }
    } catch { this.clear(); }
  }

  private save(key: string, value: string | boolean): void {
    void Promise.resolve(this.context.globalState.update(key, value)).catch(() => {});
  }

  private async notice(): Promise<void> {
    const zh = this.config.getResolvedUiLanguage() === 'zh-CN';
    const disable = zh ? '禁用' : 'Disable';
    const policy = zh ? '隐私政策' : 'Privacy';
    const choice = vscode.window.showInformationMessage(
      zh ? '春蝉收集匿名使用统计，帮助改进首次配置和翻译体验。统计不含文档内容或密钥，可随时在设置中关闭。'
        : 'ChunZen collects anonymous usage statistics to improve setup and translation. No document content or keys are collected. You can opt out anytime in Settings.',
      zh ? '确定' : 'OK', disable, policy
    );
    this.save('telemetry.noticed', true);
    const action = await choice;
    if (action === disable) {
      this.disabled = true;
      this.clear();
      await vscode.workspace.getConfiguration('chunzen').update('telemetry.enabled', false, vscode.ConfigurationTarget.Global);
      this.disabled = false;
    } else if (action === policy) {
      await vscode.env.openExternal(vscode.Uri.parse(privacy));
    }
  }

  log({ event, ...props }: Usage): void {
    if (event === 'translate_first_success') {
      if (this.firstSuccess) return;
      this.firstSuccess = true;
      this.save('telemetry.firstSuccess', true);
    }
    if (this.enabled()) this.logger.logUsage(event, props);
  }

  private clear(): void {
    this.queue.clear();
    this.controller?.abort();
  }

  private flush(): Promise<void> {
    if (this.flight) return this.flight;
    if (!this.queue.size) return Promise.resolve();
    if (!this.enabled()) {
      this.clear();
      return Promise.resolve();
    }
    const events = this.queue.take();
    const controller = this.controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    // customFetch logs retries and can fall back to a direct connection.
    this.flight = (async () => {
      try {
        const response = await fetch(endpoint, {
          method: 'POST', redirect: 'error', credentials: 'omit', signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events })
        });
        await response.body?.cancel();
      } catch { /* Never retry or log. */ }
      finally { clearTimeout(timeout); }
    })().finally(() => {
      this.flight = undefined;
      if (this.queue.size >= batchSize) void this.flush();
    });
    return this.flight;
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => {
      deadline = setTimeout(() => {
        this.clear();
        resolve();
      }, 1000);
    });
    try {
      const drain = async () => {
        while (this.flight || this.queue.size) await this.flush();
      };
      await Promise.race([drain(), timeout]);
    } finally {
      clearTimeout(deadline);
      this.listeners.forEach(listener => listener.dispose());
      this.logger.dispose();
    }
  }
}
