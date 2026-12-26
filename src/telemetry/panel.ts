import { postMessage } from '../webviews/sidePanel/vscode';

export function trackTab(tab: string): void {
  try {
    if (tab === 'settings') postMessage({ type: 'telemetry', event: 'key_config_open' });
    if (tab === 'journal' || tab === 'glossary') {
      postMessage({ type: 'telemetry', event: 'feature_use', props: {
        feature: tab === 'journal' ? 'journal_metrics' : 'glossary'
      } });
    }
  } catch { /* The panel may already have been disposed. */ }
}
