import { localRequest, type LocalOptions } from './localRequest';

export async function detectLocalOllama(options: LocalOptions & { baseUrl?: string } = {}) {
  const raw = options.baseUrl ?? 'http://127.0.0.1:11434';
  let baseUrl = '';
  try {
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?\/?$/i.test(raw)) throw new Error();
    baseUrl = new URL(raw).origin;
    const models = await localRequest(baseUrl + '/api/tags', options, { method: 'GET' }, async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data?.models)) throw new Error();
      const names = new Set<string>();
      for (const model of data.models) {
        if (typeof model?.name === 'string' && /^[\w][\w.:/-]{0,255}$/.test(model.name)) names.add(model.name);
      }
      return [...names];
    });
    return { ok: true, baseUrl, openaiBaseUrl: baseUrl + '/v1', models };
  } catch {
    return { ok: false, baseUrl, openaiBaseUrl: baseUrl && baseUrl + '/v1', models: [], error: 'Local Ollama unavailable' };
  }
}
