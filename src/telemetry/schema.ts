// Shared by the extension and Worker. No VS Code or Node dependencies.
export const batchSize = 20;
const engines = ['openai', 'baidu', 'deepl', 'custom'] as const;
const errors = ['auth', 'rate_limit', 'network', 'timeout', 'bad_request', 'other'] as const;
export const panelFeatures = ['journal_metrics', 'glossary', 'figure_analyze', 'paper_qa', 'related_recommend', 'topic_tracker'] as const;
const features = [...panelFeatures, 'zero_token_screen', 'export'] as const;

export type Engine = typeof engines[number];
export type ErrorType = typeof errors[number];
export type Usage =
  | { event: 'activate' | 'pdf_open' | 'key_config_open' | 'translate_first_success' | 'waitlist_click' | 'cloud_cta_click' | 'cloud_key_saved' }
  | { event: 'key_config_success'; engine: Engine }
  | { event: 'translate_error'; errorType: ErrorType }
  | { event: 'feature_use'; feature: typeof features[number] };

export type UsageEvent = Usage & {
  installId: string;
  extVersion: string;
  vscodeVersion: string;
  platform: string;
  uiLanguage: string;
  appName: string;
  timestamp: number;
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && values.includes(value as T);
}

// Reconstruct from literals. Never forward a caller's object or logger metadata.
export function sanitize(event: unknown, props: unknown = {}): Usage | undefined {
  if (!record(props)) return;
  const count = Object.keys(props).length;
  switch (event) {
    case 'activate':
    case 'pdf_open':
    case 'key_config_open':
    case 'translate_first_success':
    case 'waitlist_click':
    case 'cloud_cta_click':
    case 'cloud_key_saved':
      if (!count) return { event };
      break;
    case 'key_config_success':
      if (count === 1 && member(engines, props.engine)) return { event, engine: props.engine };
      break;
    case 'translate_error':
      if (count === 1 && member(errors, props.errorType)) return { event, errorType: props.errorType };
      break;
    case 'feature_use':
      if (count === 1 && member(features, props.feature)) return { event, feature: props.feature };
  }
}

const version = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][a-zA-Z0-9.+-]{1,32})?$/;
const platforms = ['darwin', 'linux', 'win32', 'aix', 'android', 'freebsd', 'openbsd', 'sunos', 'netbsd', 'haiku', 'cygwin'];

export function validEvent(value: unknown): value is UsageEvent {
  if (!record(value)) return false;
  const { installId, extVersion, vscodeVersion, platform, uiLanguage, appName, timestamp, event, ...props } = value;
  return typeof installId === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(installId)
    && typeof extVersion === 'string' && version.test(extVersion)
    && typeof vscodeVersion === 'string' && version.test(vscodeVersion)
    && member(platforms, platform)
    && typeof uiLanguage === 'string' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(uiLanguage)
    && typeof appName === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9 .()+-]{0,63}$/.test(appName)
    && typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0
    && !!sanitize(event, props);
}

export function validBatch(body: unknown): body is { events: UsageEvent[] } {
  return record(body) && Object.keys(body).length === 1 && Array.isArray(body.events)
    && body.events.length > 0 && body.events.length <= batchSize && body.events.every(validEvent);
}
