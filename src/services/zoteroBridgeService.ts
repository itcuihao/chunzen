import { randomUUID } from 'node:crypto';
import { localRequest, type LocalOptions } from './localRequest';

interface Item extends LocalOptions {
  title: string;
  authors?: readonly string[];
  doi?: string;
  year?: number | string;
  journal?: string;
  abstract?: string;
  url?: string;
}

async function connector(options: LocalOptions, body?: string) {
  const endpoint = 'http://127.0.0.1:23119/connector/' + (body ? 'saveItems' : 'ping');
  try {
    return await localRequest(endpoint, options, {
      method: body ? 'POST' : 'GET', body,
      headers: { 'Content-Type': 'application/json', 'X-Zotero-Connector-API-Version': '3' }
    }, async response => {
      await response.text();
      return { ok: response.ok, status: response.status, ...(!response.ok && { error: 'Zotero request failed' }) };
    });
  } catch {
    return { ok: false, status: 0, error: 'Local Zotero unavailable' };
  }
}

export function pingZoteroLocal(options: LocalOptions = {}) {
  return connector(options);
}

export async function saveItemToZotero(input: Item) {
  const title = input.title.trim();
  if (!title) return { ok: false, status: 0, error: 'Missing title' };
  let url: string | undefined;
  if (input.url && URL.canParse(input.url)) {
    const parsed = new URL(input.url);
    if (/^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password) url = parsed.origin + parsed.pathname;
  }
  const item = {
    id: 1, itemType: 'journalArticle', title, DOI: input.doi?.trim(), publicationTitle: input.journal?.trim(),
    date: input.year?.toString(), abstractNote: input.abstract?.trim(), url,
    creators: (input.authors ?? []).map(a => a.trim()).filter(Boolean).map(name => ({ creatorType: 'author', lastName: name, fieldMode: 1 })),
    attachments: []
  };
  return connector(input, JSON.stringify({ sessionID: randomUUID(), uri: url, items: [item] }));
}
