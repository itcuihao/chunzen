import { EncryptedPDFError, PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import type { SelectionHighlight } from '../types/models';
import type { HighlightQuadMap } from '../types/messages';
import { buildExportBaseName } from './markdownExportService';

export type { HighlightQuadMap };

const colors = {
  yellow: [1, 0.88, 0.35],
  green: [0.45, 0.85, 0.55],
  blue: [0.42, 0.72, 1],
  purple: [0.76, 0.58, 0.96],
  none: [0.92, 0.64, 0.18]
};

export class PdfExportEncryptedError extends Error {
  override name = 'PdfExportEncryptedError';
}

export function buildAnnotatedPdfFileName(rawName: string | undefined, fallbackTitle: string) {
  return buildExportBaseName(rawName, fallbackTitle, '_annotated') + '.pdf';
}

function validQuad(q: number[]) {
  return Array.isArray(q) && q.length === 8 && q.every(Number.isFinite)
    && q[0] < q[2] && q[1] > q[5] && q[0] === q[4] && q[2] === q[6]
    && q[1] === q[3] && q[5] === q[7];
}

export async function exportAnnotatedPdf({ pdfBytes, highlights, resolvedQuads }: {
  pdfBytes: Uint8Array;
  highlights: SelectionHighlight[];
  resolvedQuads?: HighlightQuadMap;
}) {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(new Uint8Array(pdfBytes), { ignoreEncryption: false });
  } catch (error) {
    // pdf-lib 1.17 的 ES5 构建未保留 Error 子类的原型链。
    if (error instanceof EncryptedPDFError ||
        (error instanceof Error && error.message === new EncryptedPDFError().message)) {
      throw new PdfExportEncryptedError('Encrypted PDF', { cause: error });
    }
    throw error;
  }

  const pages = doc.getPages();
  let highlightCount = 0;
  let noteFallbackCount = 0;
  const offsets = new Map<number, number>();
  for (const h of highlights) {
    const page = pages[h.pageNumber - 1];
    if (!Number.isInteger(h.pageNumber) || !page) continue;
    const entry = resolvedQuads?.[h.id];
    const quads = entry?.pageNumber === h.pageNumber ? entry.quads : undefined;
    const common = { Type: 'Annot', T: PDFHexString.fromText('ChunZen'), C: colors[h.color], F: 4 };
    const note = h.note?.trim() ?? '';
    let annotation;
    if (h.color !== 'none' && Array.isArray(quads) && quads.length && quads.every(validQuad)) {
      const rect = [Infinity, Infinity, -Infinity, -Infinity];
      for (const q of quads) {
        rect[0] = Math.min(rect[0], q[0] - 1);
        rect[1] = Math.min(rect[1], q[5] - 1);
        rect[2] = Math.max(rect[2], q[2] + 1);
        rect[3] = Math.max(rect[3], q[1] + 1);
      }
      annotation = doc.context.obj({
        ...common, Subtype: 'Highlight', Rect: rect, QuadPoints: quads.flat(),
        CA: 0.38, Contents: PDFHexString.fromText(note)
      });
      highlightCount++;
    } else {
      const { x, y, width, height } = page.getCropBox();
      const index = offsets.get(h.pageNumber) ?? 0;
      offsets.set(h.pageNumber, index + 1);
      const rows = Math.max(1, Math.floor(height / 30));
      const column = Math.floor(index / rows);
      const inset = 10 + Math.floor(column / 2) * 30;
      const left = column % 2 ? x + inset : x + width - inset - 24;
      const top = y + height - 5 - (index % rows) * 30;
      annotation = doc.context.obj({
        ...common, Subtype: 'Text', Name: 'Note', Rect: [left, top - 24, left + 24, top],
        Contents: PDFHexString.fromText([note, h.text.trim()].filter(Boolean).join('\n\n'))
      });
      noteFallbackCount++;
    }
    let annots = page.node.Annots();
    if (!annots) {
      annots = doc.context.obj([]);
      page.node.set(PDFName.Annots, annots);
    }
    annots.push(doc.context.register(annotation));
  }
  const bytes = await doc.save({ updateFieldAppearances: false, addDefaultPage: false });
  return { bytes, highlightCount, noteFallbackCount };
}
