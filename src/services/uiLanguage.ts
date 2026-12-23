/**
 * 界面语言（ChunZen 自身 UI 语言）纯解析模块。
 *
 * 与「翻译与 AI 释义目标语言」（chunzen.translation.targetLanguage）彻底解耦：
 * 这里只处理 chunzen.ui.language 的归一化与 vscode.env.language 解析，
 * 不依赖 vscode / React / store，可供 extension 与 webview 共用。
 */

export type UiLanguage = 'auto' | 'zh-CN' | 'en';
export type ResolvedUiLanguage = 'zh-CN' | 'en';

export const UI_LANGUAGE_OPTIONS: readonly UiLanguage[] = ['auto', 'zh-CN', 'en'] as const;

export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === 'string' && (UI_LANGUAGE_OPTIONS as readonly string[]).includes(value);
}

/** 非法值、空值、非字符串统一回退到 auto（跟随 VS Code） */
export function normalizeUiLanguage(value: unknown): UiLanguage {
  return isUiLanguage(value) ? value : 'auto';
}

/**
 * 解析实际生效的界面语言：
 * - 显式 zh-CN / en：严格按配置生效，忽略 VS Code locale
 * - auto：读取 vscode.env.language，所有 zh / zh-* 归一化为 zh-CN，
 *   其余任何语言（en、ja、ko、de、fr…）、空值与非法值统一回退 en
 */
export function resolveUiLanguage(value: unknown, vscodeLanguage: unknown): ResolvedUiLanguage {
  const normalized = normalizeUiLanguage(value);
  if (normalized === 'zh-CN' || normalized === 'en') {
    return normalized;
  }
  if (typeof vscodeLanguage !== 'string') return 'en';
  const locale = vscodeLanguage.trim().toLowerCase().replace(/_/g, '-');
  if (!locale) return 'en';
  if (locale === 'zh' || locale.startsWith('zh-')) return 'zh-CN';
  return 'en';
}
