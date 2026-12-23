import { normalizeUiLanguage, type UiLanguage } from '../../../services/uiLanguage';
import { useStore } from '../store';
import { postMessage } from '../vscode';

/** 生成一次界面语言切换请求的 requestId（不依赖 crypto.randomUUID 以兼容旧 webview） */
function createRequestId(): string {
  return `ui-lang-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 界面语言切换入口：与目标语言完全独立，
 * 只保存配置并更新界面语言状态，不清空任何译文、释义或翻译进度。
 */
export function requestUiLanguageSwitch(value: string | UiLanguage): void {
  const state = useStore.getState();
  if (state.pendingUiLanguageRequestId) return;
  const next = normalizeUiLanguage(value);
  if (next === state.uiLanguage) return;
  const requestId = createRequestId();
  state.beginUiLanguageSwitch(next, requestId);
  postMessage({
    type: 'set-ui-language',
    uiLanguage: next,
    requestId
  });
}
