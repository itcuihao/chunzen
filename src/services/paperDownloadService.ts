import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { DownloadSourceConfig, TopicPaper } from '../types/models';
import { customFetch } from '../utils/fetch';
import { normalizeArxivId, type FetchLike } from './topicTrackerService';
import { normalizeRetractionDoi } from './retractionWatchService';

export function getDefaultDownloadSources(): DownloadSourceConfig[] {
  return [
    { id: 'arxiv', name: 'arXiv', kind: 'arxiv', enabled: true },
    { id: 'openalex-oa', name: 'OpenAlex OA', kind: 'openalex-oa', enabled: true },
    { id: 'europe-pmc', name: 'Europe PMC', kind: 'europe-pmc', enabled: true }
  ];
}

export const DEFAULT_FILENAME_TEMPLATE = '{year}_{firstAuthor}_{shortTitle}.pdf';

function safeName(value: string): string {
  return Array.from(value, c => {
    const code = c.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159) || '/\\:*?"<>|'.includes(c) ? '_' : c;
  }).join('').replace(/\.{2,}/g, '_').replace(/^[. ]+|[. ]+$/g, '');
}

export function formatPaperFilename(template: string, paper: TopicPaper): string {
  const fields: Record<string, string> = {
    year: String(paper.year ?? 'n.d.'),
    firstAuthor: paper.authors[0] || 'Unknown',
    shortTitle: Array.from(paper.title).slice(0, 80).join(''),
    arxivId: normalizeArxivId(paper.arxivId) ?? '',
    doi: normalizeRetractionDoi(paper.doi) ?? ''
  };
  const raw = (template || DEFAULT_FILENAME_TEMPLATE).replace(/\{(year|firstAuthor|shortTitle|arxivId|doi)\}/g,
    (_, key: string) => fields[key]);
  let stem = safeName(raw.replace(/\.pdf$/i, ''));
  if (Buffer.byteLength(stem) > 220) {
    stem = Buffer.from(stem).subarray(0, 220).toString('utf8').replace(/\uFFFD$/, '');
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  return (stem || 'paper') + '.pdf';
}

function httpsUrl(value?: string): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Ignore invalid templates and untrusted metadata. */ }
}

type PaperLinks = Pick<TopicPaper, 'title' | 'doi' | 'arxivId' | 'pmcId' | 'url' | 'openAccessPdfUrl'>;

export function buildDownloadCandidates(paper: PaperLinks, sources: DownloadSourceConfig[]) {
  const arxivId = normalizeArxivId(paper.arxivId);
  const doi = normalizeRetractionDoi(paper.doi);
  const pmc = paper.pmcId?.match(/^(?:PMC)?(\d+)$/i)?.[1];
  const fields: Record<string, string | undefined> = {
    doi, arxivId, title: paper.title,
    url: httpsUrl(paper.url) || (doi ? `https://doi.org/${doi}` : httpsUrl(paper.openAccessPdfUrl))
  };
  const candidates: { source: DownloadSourceConfig; url: string }[] = [];
  for (const source of sources) {
    if (!source.enabled) continue;
    let raw: string | undefined;
    switch (source.kind) {
      case 'arxiv': raw = arxivId && `https://arxiv.org/pdf/${arxivId}.pdf`; break;
      case 'openalex-oa': raw = paper.openAccessPdfUrl; break;
      case 'europe-pmc': raw = pmc && `https://europepmc.org/articles/PMC${pmc}?pdf=render`; break;
      case 'ezproxy':
      case 'custom-template': {
        const template = source.urlTemplate?.trim();
        // Metadata must never determine the origin receiving secret headers.
        if (!template || !/^https:\/\/[^/?#{}\\\s]+[/?#]/i.test(template)) continue;
        let missing = false;
        raw = template.replace(/\{([^{}]+)\}/g, (_, key: string) => {
          const value = Object.hasOwn(fields, key) && fields[key];
          if (!value) missing = true;
          return value ? encodeURIComponent(value) : '';
        });
        if (missing) continue;
        break;
      }
    }
    const url = httpsUrl(raw);
    if (url) candidates.push({ source, url });
  }
  return candidates;
}

export function isPdfMagicHeader(buf: Uint8Array): boolean {
  return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).subarray(0, 5).equals(Buffer.from('%PDF-'));
}

type HeadersMap = Record<string, string>;

export interface DownloadOptions {
  paper: TopicPaper;
  downloadDir: string;
  filenameTemplate?: string;
  sources?: DownloadSourceConfig[];
  secretHeaders?: Record<string, HeadersMap>;
  fetch?: FetchLike;
  signal?: AbortSignal;
  onProgress?: (receivedBytes: number, totalBytes?: number) => void;
}

export type DownloadResult =
  | { ok: true; localPath: string; sourceName: string }
  | { ok: false; reason: 'needs-auth'; authUrl: string; sourceName: string }
  | { ok: false; reason: 'aborted' | 'error'; errorMessage?: string };

function requestOptions(source: DownloadSourceConfig, secrets?: HeadersMap) {
  // Open-access URLs come from search results and can point to arbitrary hosts.
  const headers = source.kind === 'custom-template' || source.kind === 'ezproxy' ? secrets : undefined;
  return { headers, sensitive: !!headers && Object.keys(headers).length > 0 };
}

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

async function reserve(dir: string, filename: string) {
  await mkdir(dir, { recursive: true });
  for (let i = 1; ; i++) {
    const target = join(dir, i === 1 ? filename : filename.slice(0, -4) + '_' + i + '.pdf');
    const part = target + '.part';
    if (await exists(target)) continue;
    const file = await open(part, 'wx').catch(err => {
      if (err.code !== 'EEXIST') throw err;
    });
    if (!file) continue;
    // Another download may have published the target before we acquired the part.
    let available = false;
    try {
      available = !await exists(target);
      if (available) return { file, part, target };
    } finally {
      if (!available) {
        await file.close();
        await unlink(part);
      }
    }
  }
}

async function savePdf(response: Awaited<ReturnType<typeof customFetch>>, options: DownloadOptions) {
  const total = Number(response.headers?.get('content-length')) || undefined;
  const filename = formatPaperFilename(options.filenameTemplate ?? DEFAULT_FILENAME_TEMPLATE, options.paper);
  const { file, part, target } = await reserve(options.downloadDir, filename);
  let committed = false;
  try {
    let bytes = 0;
    let prefix = Buffer.alloc(0);
    const body = response.body ?? [new Uint8Array(await response.arrayBuffer())];
    for await (const chunk of body) {
      options.signal?.throwIfAborted();
      const data = Buffer.from(chunk);
      if (prefix.length < 5) {
        prefix = Buffer.concat([prefix, data.subarray(0, 5 - prefix.length)]);
        if (prefix.length === 5 && !isPdfMagicHeader(prefix)) return 'needs-auth';
      }
      await file.writeFile(data);
      bytes += data.length;
      options.onProgress?.(bytes, total);
    }
    options.signal?.throwIfAborted();
    if (!isPdfMagicHeader(prefix)) return 'needs-auth';
    if (bytes <= 1024 || (total && !response.headers.get('content-encoding') && bytes !== total)) return 'invalid';
    await file.close();
    if (await exists(target)) throw new Error('File already exists');
    options.signal?.throwIfAborted();
    await rename(part, target);
    committed = true;
    return target;
  } finally {
    if (!committed) {
      await file.close();
      await unlink(part);
    }
  }
}

export async function downloadPaper(options: DownloadOptions): Promise<DownloadResult> {
  if (!options.downloadDir.trim()) return { ok: false, reason: 'error' };
  const fetchImpl = options.fetch ?? customFetch;
  if (options.signal?.aborted) return { ok: false, reason: 'aborted' };
  for (const { source, url } of buildDownloadCandidates(options.paper, options.sources ?? getDefaultDownloadSources())) {
    const sourceName = source.name;
    const auth = { ok: false, reason: 'needs-auth', authUrl: url, sourceName } as const;
    try {
      options.signal?.throwIfAborted();
      const response = await fetchImpl(url, {
        ...requestOptions(source, options.secretHeaders?.[source.id]), signal: options.signal
      });
      const needsAuth = [401, 403].includes(response.status) || /text\/html/i.test(response.headers?.get('content-type') ?? '');
      if (needsAuth || !response.ok) {
        response.body?.destroy?.();
        await response.body?.cancel?.();
        if (needsAuth) return auth;
        continue;
      }
      const result = await savePdf(response, options);
      if (result === 'needs-auth') return auth;
      if (result !== 'invalid') return { ok: true, localPath: result, sourceName };
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) return { ok: false, reason: 'aborted' };
      // Try the next source without exposing request headers or remote error details.
    }
  }
  return { ok: false, reason: 'error' };
}

export async function testSource(source: DownloadSourceConfig, secretHeaders?: HeadersMap, fetchImpl: FetchLike = customFetch) {
  const [candidate] = buildDownloadCandidates({
    title: 'Test', doi: '10.48550/arxiv.1706.03762', arxivId: '1706.03762', pmcId: 'PMC3531190',
    openAccessPdfUrl: 'https://api.openalex.org/works'
  }, [{ ...source, enabled: true }]);
  if (!candidate) return { ok: false };
  try {
    const response = await fetchImpl(candidate.url, {
      method: 'HEAD', signal: AbortSignal.timeout(8000), ...requestOptions(source, secretHeaders)
    });
    return { ok: Boolean(response.ok), status: response.status as number };
  } catch {
    return { ok: false };
  }
}
