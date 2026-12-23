import { normalizeTargetLanguage, type TargetLanguage } from '../../services/engines/targetLanguages';
import { useStore } from './store';
import { postMessage } from './vscode';

/** 生成一次切换请求的 requestId（不依赖 crypto.randomUUID 以兼容旧 webview） */
function createRequestId(): string {
  return `lang-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 翻译页与设置页共用的目标语言切换入口：
 * 立即隐藏旧译文/释义/进度并禁用再次选择，等待主机确认。
 */
export function requestTargetLanguageSwitch(value: string | TargetLanguage): void {
  const state = useStore.getState();
  if (state.pendingLanguageRequestId) return;
  const next = normalizeTargetLanguage(value);
  if (next === state.targetLanguage) return;
  const requestId = createRequestId();
  state.beginLanguageSwitch(next, requestId);
  postMessage({
    type: 'set-target-language',
    targetLanguage: next,
    requestId
  });
}
