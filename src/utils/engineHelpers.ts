/** 按 `a.b.c` 路径从对象中取值 */
export function getByPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((cur, key) => {
    if (cur && typeof cur === 'object') {
      return (cur as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

/**
 * 渲染自定义接口的请求体模板：一次扫描原始模板，把 `{{text}}` 替换为 JSON 转义后的文本，
 * 把 `{{target_lang}}` 替换为 JSON 转义后的目标语言码。
 * - 替换结果不会被二次扫描（文本中本身含 `{{target_lang}}` 不会被误替换）
 * - 使用函数替换，避免文本中的 `$&` 等被当作替换模式
 * - 旧模板只含 `{{text}}` 时输出与旧实现完全一致
 */
export function renderBodyTemplate(template: string, text: string, targetLang?: string): string {
  const escapedText = JSON.stringify(text).slice(1, -1);
  const escapedLang = targetLang === undefined ? undefined : JSON.stringify(targetLang).slice(1, -1);
  return template.replace(/\{\{(text|target_lang)\}\}/g, (placeholder, key: string) => {
    if (key === 'text') return escapedText;
    return escapedLang === undefined ? placeholder : escapedLang;
  });
}
