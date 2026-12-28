import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { LocalPaperEntry, PaperTriageRecord, TopicPaper } from '../types/models';
import { normalizeRetractionDoi } from './retractionWatchService';
import { normalizeArxivId } from './topicTrackerService';
import { DEFAULT_FILENAME_TEMPLATE, formatPaperFilename } from './paperDownloadService';

const INDEX_NAME = '.chunzen-library.json';
const writes = new Map<string, Promise<void>>();
type Metadata = Pick<LocalPaperEntry, 'title' | 'authors' | 'venue' | 'year' | 'citedByCount' |
  'doi' | 'arxivId' | 'lastOpenedAt' | 'pageProgress' | 'sourceName'>;
type Index = Record<string, Metadata>;

function pathKey(path: string): string {
  const normalized = resolve(/^file:/i.test(path) ? fileURLToPath(path) : path).normalize('NFC');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function relativeKey(root: string, path: string): string {
  const key = relative(root, path).split(sep).join('/');
  if (isAbsolute(key) || key.startsWith('../') || !/\.pdf$/i.test(key)) throw new Error('Invalid library path');
  return key;
}

async function readIndex(root: string): Promise<Index> {
  try {
    const index = JSON.parse(await readFile(join(root, INDEX_NAME), 'utf8'));
    if (!index || typeof index !== 'object' || Array.isArray(index)) throw new SyntaxError('Invalid library index');
    return index;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
}

export async function recordDownloadedPaper(downloadDir: string, entry: Metadata & { filePath: string }) {
  if (!downloadDir.trim()) throw new Error('Missing library directory');
  const root = resolve(downloadDir);
  const key = relativeKey(root, entry.filePath);
  const task = (writes.get(root) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    await mkdir(root, { recursive: true });
    const index = await readIndex(root);
    const { title, authors, venue, year, citedByCount, doi, arxivId, lastOpenedAt, pageProgress, sourceName } = entry;
    const metadata = { title, authors, venue, year, citedByCount, doi, arxivId, lastOpenedAt, pageProgress, sourceName };
    index[key] = { ...index[key], ...Object.fromEntries(Object.entries(metadata).filter(([, v]) => v !== undefined)), title };
    const temp = join(root, INDEX_NAME + '.' + randomUUID() + '.part');
    try {
      await writeFile(temp, JSON.stringify(index, null, 2), { flag: 'wx' });
      await rename(temp, join(root, INDEX_NAME));
    } catch (err) {
      await unlink(temp).catch(() => undefined);
      throw err;
    }
  });
  writes.set(root, task);
  try {
    await task;
  } finally {
    if (writes.get(root) === task) writes.delete(root);
  }
}

export async function scanLibrary(downloadDir: string, triageRecords: PaperTriageRecord[] = []) {
  const entries: LocalPaperEntry[] = [];
  const counts = new Map<string, number>();
  if (!downloadDir.trim()) return { entries, folderCounts: {} as Record<string, number> };
  const root = resolve(downloadDir);
  const index = await readIndex(root).catch(err => {
    if (err instanceof SyntaxError) return {} as Index;
    throw err;
  });
  const records = new Map<string, PaperTriageRecord>();
  for (const record of triageRecords) {
    try {
      const key = pathKey(record.pdfUri);
      if ((records.get(key)?.updatedAt ?? -Infinity) < record.updatedAt) records.set(key, record);
    } catch { /* Ignore malformed file URIs. */ }
  }

  async function visit(dir: string, depth: number) {
    const children = await readdir(dir, { withFileTypes: true }).catch(err => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    for (const child of children) {
      if (child.name.startsWith('.') || child.name.endsWith('.part')) continue;
      const filePath = join(dir, child.name);
      if (child.isDirectory() && depth < 2) await visit(filePath, depth + 1);
      if (!child.isFile() || !/\.pdf$/i.test(child.name)) continue;
      const info = await stat(filePath).catch(err => {
        if (err.code !== 'ENOENT') throw err;
      });
      if (!info) continue;
      const key = relativeKey(root, filePath);
      const folderTag = depth ? key.split('/')[0] : undefined;
      if (folderTag) counts.set(folderTag, (counts.get(folderTag) ?? 0) + 1);
      const meta = index[key];
      const record = records.get(pathKey(filePath));
      entries.push({
        ...meta,
        id: pathToFileURL(filePath).href, filePath, fileName: child.name, folderTag,
        sizeBytes: info.size, mtimeMs: info.mtimeMs,
        title: typeof meta?.title === 'string' && meta.title ? meta.title : basename(child.name).slice(0, -4),
        decision: record?.decision ?? null, comment: record?.comment ?? ''
      });
    }
  }

  await visit(root, 0);
  entries.sort((a, b) => (b.lastOpenedAt ?? b.mtimeMs) - (a.lastOpenedAt ?? a.mtimeMs)
    || a.filePath.localeCompare(b.filePath));
  return { entries, folderCounts: Object.fromEntries(counts) };
}

export function findLocalMatch(paper: TopicPaper & { fileName?: string }, entries: LocalPaperEntry[],
  template = DEFAULT_FILENAME_TEMPLATE): LocalPaperEntry | undefined {
  const doi = normalizeRetractionDoi(paper.doi);
  const arxiv = normalizeArxivId(paper.arxivId);
  const filename = paper.fileName ?? formatPaperFilename(template, paper);
  const compatible = entries.filter(entry => {
    const localDoi = normalizeRetractionDoi(entry.doi);
    const localArxiv = normalizeArxivId(entry.arxivId);
    return !(doi && localDoi && doi !== localDoi) && !(arxiv && localArxiv && arxiv !== localArxiv);
  });
  const identified = (doi && compatible.find(e => normalizeRetractionDoi(e.doi) === doi))
    || (arxiv && compatible.find(e => normalizeArxivId(e.arxivId) === arxiv));
  if (identified) return identified;
  const named = compatible.filter(e => e.fileName === filename);
  return named.length === 1 ? named[0] : undefined;
}
