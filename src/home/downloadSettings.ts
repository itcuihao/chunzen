import * as vscode from 'vscode';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DEFAULT_FILENAME_TEMPLATE, getDefaultDownloadSources } from '../services/paperDownloadService';
import { downloadSourceHeaderSecretKey, secretStore } from '../services/secretStore';
import type { DownloadSettings, DownloadSourceConfig } from '../types/models';

const config = () => vscode.workspace.getConfiguration('chunzen.library');
export function directory() {
  const dir = config().get<string>('downloadDir')?.trim();
  return dir && isAbsolute(dir) ? dir : join(homedir(), 'Papers');
}

function sources() {
  return config().get<DownloadSourceConfig[]>('downloadSources', getDefaultDownloadSources());
}

function publicSource({ id, name, kind, enabled, urlTemplate }: DownloadSourceConfig): DownloadSourceConfig {
  return { id, name, kind, enabled, urlTemplate };
}

function origin(source: DownloadSourceConfig) {
  if (!source.urlTemplate || !['ezproxy', 'custom-template'].includes(source.kind)) return;
  if (!/^https:\/\/[^/?#{}\\\s]+[/?#]/i.test(source.urlTemplate.trim())) return;
  try {
    const url = new URL(source.urlTemplate);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin;
  } catch {
    return;
  }
}

export async function headersFor(source: DownloadSourceConfig) {
  const saved = sources().find((s) => s.id === source.id);
  const site = origin(source);
  if (!saved || !site || site !== origin(saved)) return {};
  return secretStore.readDownloadHeaders(source.id, site);
}

export async function settings(): Promise<DownloadSettings> {
  return {
    downloadDir: directory(),
    filenameTemplate: config().get('filenameTemplate', DEFAULT_FILENAME_TEMPLATE),
    groupByTopic: config().get('groupByTopic', false),
    sources: await Promise.all(
      sources().map(async (source) => ({
        ...publicSource(source),
        hasSecretHeaders: Object.keys(await headersFor(source).catch(() => ({}))).length > 0,
      }))
    ),
  };
}

export async function saveSettings(
  value: DownloadSettings,
  secrets: Record<string, Record<string, string> | null> = {}
) {
  const list = value.sources.map(publicSource);
  if (!isAbsolute(value.downloadDir.trim()) || new Set(list.map((s) => s.id)).size !== list.length)
    throw Error();
  for (const s of list) {
    if (
      !s.id ||
      (['ezproxy', 'custom-template'].includes(s.kind) &&
        (s.enabled || s.urlTemplate || secrets[s.id]) &&
        !origin(s))
    )
      throw Error();
  }
  // Never carry a saved credential to a different site.
  for (const previous of sources()) {
    const next = list.find((s) => s.id === previous.id);
    if (origin(previous) && (!next || origin(previous) !== origin(next))) {
      if (!secretStore.isInitialized()) throw Error();
      await secretStore.delete(downloadSourceHeaderSecretKey(previous.id));
    }
  }
  const cfg = config();
  const fields = {
    downloadDir: value.downloadDir.trim(),
    filenameTemplate: value.filenameTemplate,
    groupByTopic: value.groupByTopic,
    downloadSources: list,
  };
  for (const [key, v] of Object.entries(fields)) {
    if (JSON.stringify(cfg.get(key)) !== JSON.stringify(v))
      await cfg.update(key, v, vscode.ConfigurationTarget.Global);
  }
  for (const [id, headers] of Object.entries(secrets)) {
    const source = list.find((s) => s.id === id);
    if (!source || !secretStore.isInitialized() || (headers && !origin(source))) throw Error();
    const key = downloadSourceHeaderSecretKey(id);
    if (headers) await secretStore.set(key, JSON.stringify({ version: 1, origin: origin(source), headers }));
    else await secretStore.delete(key);
  }
}
