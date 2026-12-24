import * as vscode from 'vscode';
import type { TranslationEngine, GlossaryEntry } from '../../types';
import { getTargetLanguageDefinition, normalizeTargetLanguage } from './targetLanguages';
import { SECRET_KEYS, secretStore } from '../secretStore';

/**
 * DeepL 翻译引擎
 * 文档：https://www.deepl.com/docs-api
 */
export class DeepLEngine implements TranslationEngine {
  name = 'deepl';
  displayName = 'DeepL';

  isConfigured(): boolean {
    const cfg = vscode.workspace.getConfiguration('chunzen.translation.deepl');
    const apiKey = secretStore.getCached(SECRET_KEYS.DEEPL_API_KEY) || (cfg.get<string>('apiKey') || '').trim();
    return !!apiKey;
  }

  async translate(text: string, sourceLang?: string, targetLang?: string, glossary?: GlossaryEntry[], configOverride?: Record<string, any>): Promise<string> {
    const cfg = vscode.workspace.getConfiguration('chunzen.translation.deepl');
    const fallbackKey = secretStore.getCached(SECRET_KEYS.DEEPL_API_KEY) || cfg.get<string>('apiKey', '');
    const apiKey = (configOverride?.apiKey ?? fallbackKey).trim();
    const freeApi = configOverride && configOverride.freeApi !== undefined
      ? configOverride.freeApi === 'true' || configOverride.freeApi === true
      : cfg.get<boolean>('freeApi', true);

    if (!apiKey) {
      throw new Error('DeepL 未配置 API Key');
    }

    const baseUrl = freeApi
      ? 'https://api-free.deepl.com/v2/translate'
      : 'https://api.deepl.com/v2/translate';

    const targetLanguage = normalizeTargetLanguage(targetLang);
    const target = getTargetLanguageDefinition(targetLanguage);
    if (!target.deepl) {
      throw new Error(`DeepL 不支持目标语言: ${targetLanguage}`);
    }
    const payload: Record<string, unknown> = {
      text: [text],
      target_lang: target.deepl
    };
    // 默认中文场景保留英文源语言；目标为英文时省略 source_lang
    if (targetLanguage !== 'en') {
      payload.source_lang = 'EN';
    }

    const resp = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `DeepL-Auth-Key ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000)
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`DeepL 请求失败 ${resp.status}: ${errText}`);
    }

    const data = (await resp.json()) as {
      translations?: Array<{ text: string }>;
    };

    if (!data.translations?.length) {
      throw new Error('DeepL 返回空结果');
    }

    return data.translations[0].text;
  }
}
