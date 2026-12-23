import { useCallback, useMemo } from 'react';
import { useStore } from '../store';
import { getDictionary, formatMessage, type MessageKey, type MessageParams } from './dictionary';

/**
 * 轻量 i18n Hook：只订阅独立的 resolvedUiLanguage，
 * 界面语言变化时触发使用者重渲染；目标语言切换不会影响它。
 */
export function useI18n() {
  const resolvedUiLanguage = useStore((state) => state.resolvedUiLanguage);
  const dict = useMemo(() => getDictionary(resolvedUiLanguage), [resolvedUiLanguage]);
  const t = useCallback(
    (key: MessageKey, params?: MessageParams) => formatMessage(dict[key], params),
    [dict]
  );
  return { t, dict, resolvedUiLanguage };
}

export type TranslateFn = (key: MessageKey, params?: MessageParams) => string;
