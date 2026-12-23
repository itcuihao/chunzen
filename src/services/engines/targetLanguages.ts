/**
 * 目标语言表 — extension 与 webview 共用的纯模块（不依赖 vscode）。
 *
 * 语言代码与 package.json 中 chunzen.translation.targetLanguage 的 enum
 * 必须保持一致，tests/targetLanguages.test.ts 会校验两者不漂移。
 */

export type TargetLanguage =
  | 'zh-CN'
  | 'zh-TW'
  | 'en'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'pt-BR';

export interface TargetLanguageDefinition {
  code: TargetLanguage;
  label: string;
  /** 百度翻译 to 参数 */
  baidu: string;
  /** DeepL target_lang 参数；null 表示该语言不支持 */
  deepl: string | null;
  /** 自定义 HTTP 模板中的 {{target_lang}} */
  customHttp: string;
  /** 给大模型看的目标语言描述 */
  llmDescription: string;
}

export const TARGET_LANGUAGES: readonly TargetLanguageDefinition[] = [
  {
    code: 'zh-CN',
    label: '简体中文',
    baidu: 'zh',
    deepl: 'ZH',
    customHttp: 'ZH',
    llmDescription: 'Simplified Chinese'
  },
  {
    code: 'zh-TW',
    label: '繁體中文',
    baidu: 'cht',
    deepl: 'ZH-HANT',
    customHttp: 'ZH-TW',
    llmDescription: 'Traditional Chinese'
  },
  {
    code: 'en',
    label: 'English',
    baidu: 'en',
    deepl: 'EN',
    customHttp: 'EN',
    llmDescription: 'English'
  },
  {
    code: 'ja',
    label: '日本語',
    baidu: 'jp',
    deepl: 'JA',
    customHttp: 'JA',
    llmDescription: 'Japanese'
  },
  {
    code: 'ko',
    label: '한국어',
    baidu: 'kor',
    deepl: 'KO',
    customHttp: 'KO',
    llmDescription: 'Korean'
  },
  {
    code: 'fr',
    label: 'Français',
    baidu: 'fra',
    deepl: 'FR',
    customHttp: 'FR',
    llmDescription: 'French'
  },
  {
    code: 'de',
    label: 'Deutsch',
    baidu: 'de',
    deepl: 'DE',
    customHttp: 'DE',
    llmDescription: 'German'
  },
  {
    code: 'es',
    label: 'Español',
    baidu: 'spa',
    deepl: 'ES',
    customHttp: 'ES',
    llmDescription: 'Spanish'
  },
  {
    code: 'pt-BR',
    label: 'Português (Brasil)',
    baidu: 'pt',
    deepl: 'PT-BR',
    customHttp: 'PT-BR',
    llmDescription: 'Brazilian Portuguese'
  }
] as const;

export const TARGET_LANGUAGE_CODES: readonly TargetLanguage[] = TARGET_LANGUAGES.map((l) => l.code);

const BY_CODE = new Map<TargetLanguage, TargetLanguageDefinition>(
  TARGET_LANGUAGES.map((def) => [def.code, def])
);

export function isTargetLanguage(value: unknown): value is TargetLanguage {
  return typeof value === 'string' && BY_CODE.has(value as TargetLanguage);
}

/** 未知、空值、非字符串一律回落到默认目标语言 zh-CN */
export function normalizeTargetLanguage(value: unknown): TargetLanguage {
  return isTargetLanguage(value) ? value : 'zh-CN';
}

/**
 * 将 VS Code 界面语言（vscode.env.language）映射为受控目标语言。
 * 仅用于“用户尚未显式配置目标语言”的首次安装/默认场景，未知或空值回退 zh-CN。
 */
export function resolveTargetLanguageFromLocale(locale: unknown): TargetLanguage {
  if (typeof locale !== 'string') return 'zh-CN';
  const normalized = locale.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized) return 'zh-CN';

  if (normalized === 'zh-tw' || normalized === 'zh-hk' || normalized === 'zh-mo' || normalized.startsWith('zh-hant')) {
    return 'zh-TW';
  }
  if (normalized === 'zh-cn' || normalized === 'zh-sg' || normalized.startsWith('zh-hans') || normalized.startsWith('zh')) {
    return 'zh-CN';
  }
  if (normalized === 'pt-br' || normalized === 'pt' || normalized.startsWith('pt-')) {
    return 'pt-BR';
  }
  if (normalized.startsWith('ja')) return 'ja';
  if (normalized.startsWith('ko')) return 'ko';
  if (normalized.startsWith('fr')) return 'fr';
  if (normalized.startsWith('de')) return 'de';
  if (normalized.startsWith('es')) return 'es';
  if (normalized.startsWith('en')) return 'en';
  return 'zh-CN';
}

/** 历史未带 targetLang 的术语兼容视为 zh-CN */
export function resolveGlossaryTargetLanguage(value: unknown): TargetLanguage {
  return isTargetLanguage(value) ? value : 'zh-CN';
}

/** 判断术语条目的目标语言是否与请求目标语言一致（未标记按 zh-CN） */
export function glossaryMatchesTargetLanguage(entryTargetLang: unknown, targetLanguage: unknown): boolean {
  return resolveGlossaryTargetLanguage(entryTargetLang) === normalizeTargetLanguage(targetLanguage);
}

/** 只返回受控表项；未知值按 zh-CN 返回 */
export function getTargetLanguageDefinition(code: unknown): TargetLanguageDefinition {
  return BY_CODE.get(normalizeTargetLanguage(code))!;
}

/** 中文/日文等 CJK 目标语言（分块拼接与句级对齐使用 CJK 标点规则） */
export function isCjkTargetLanguage(code: unknown): boolean {
  const lang = normalizeTargetLanguage(code);
  return lang === 'zh-CN' || lang === 'zh-TW' || lang === 'ja';
}

/**
 * 多语言译文分块拼接（纯函数）：
 * - CJK 目标语言（zh-CN / zh-TW / ja）：句末中文标点后不补空格，其余边界补一个空格
 * - 西文与韩文：边界补一个空格，但下一块以标点开头时不补；避免出现重复空格
 * - 不丢非空白字符
 */
export function joinTranslatedChunks(parts: string[], targetLanguage: TargetLanguage = 'zh-CN'): string {
  const cjk = isCjkTargetLanguage(targetLanguage);
  const cleaned = parts.map((part) => part.trim()).filter((part) => part.length > 0);
  return cleaned.reduce((acc, part) => {
    if (!acc) return part;
    if (cjk) {
      return /[。！？]$/.test(acc) ? acc + part : acc + ' ' + part;
    }
    if (/^[.,;:!?，。！？；：、)\]}"'”’]/.test(part)) {
      return acc + part;
    }
    return acc + ' ' + part;
  }, '');
}
