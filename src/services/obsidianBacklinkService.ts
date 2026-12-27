interface Backlink {
  pdfUri: string;
  pageNumber: number;
  paragraphId?: string;
  extensionId?: string;
  scheme?: string;
}

export function isLocalPdfUri(uri: string): boolean {
  if (!/^file:(?:\/\/)?\/[^/]/i.test(uri) || /[?#]|%2f|%5c/i.test(uri)) return false;
  try {
    const path = decodeURIComponent(uri.slice(5));
    return /\.pdf$/i.test(path) && !/[\\\p{Cc}]|%[\da-f]{2}|(?:^|\/)\.{1,2}(?:\/|$)/iu.test(path)
      && !path.replace(/^\/+[a-z]:\//i, '').includes(':');
  } catch {
    return false;
  }
}

export function buildPaperBacklinkUrl({
  pdfUri,
  pageNumber,
  paragraphId,
  extensionId = 'HaoC.chunzen',
  scheme = 'vscode'
}: Backlink) {
  const safeScheme = scheme.trim().toLowerCase();
  if (!/^(file|untitled|https):\S/i.test(pdfUri) || !/^[\w-]+\.[\w-]+$/.test(extensionId)
    || !/^[a-z][a-z0-9+.-]*$/i.test(safeScheme)
    || !Number.isSafeInteger(pageNumber) || pageNumber < 1
    || (/^file:/i.test(pdfUri) && !isLocalPdfUri(pdfUri))) {
    throw new Error('Invalid paper backlink');
  }
  const parsed = new URL(pdfUri);
  if (parsed.username || parsed.password) throw new Error('Invalid paper backlink');
  const query = new URLSearchParams({ uri: pdfUri, page: String(pageNumber) });
  if (paragraphId) query.set('para', paragraphId);
  return `${safeScheme}://${extensionId}/open?${query.toString().replace(/\+/g, '%20')}`;
}

export function parsePaperBacklinkQuery(query: string): Backlink | null {
  // VS Code decodes the outer query before invoking the URI handler.
  const decoded = /^uri=(file:[^\r\n]+?)&page=(\d+)(?:&para=(.*))?$/i.exec(query);
  const params = decoded ? new URLSearchParams({ uri: decoded[1], page: decoded[2], para: decoded[3] ?? '' })
    : new URLSearchParams(query);
  if (['uri', 'page', 'para'].some(key => params.getAll(key).length > 1)) return null;
  const pdfUri = params.get('uri') ?? '';
  const page = params.get('page') ?? '';
  const pageNumber = Number(page);
  const paragraphId = params.get('para');
  if (!isLocalPdfUri(pdfUri) || !/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(pageNumber)
    || (paragraphId && /\p{Cc}/u.test(paragraphId))) return null;
  return { pdfUri, pageNumber, ...(paragraphId ? { paragraphId } : {}) };
}
