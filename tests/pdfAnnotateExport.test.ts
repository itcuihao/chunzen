import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber } from 'pdf-lib';
import { buildAnnotatedPdfFileName, exportAnnotatedPdf, PdfExportEncryptedError } from '../src/services/pdfAnnotateExportService.ts';
import { resolvePageHighlightQuads } from '../src/webviews/pdfViewer/pdfHighlightQuads.ts';
import type { SelectionHighlight } from '../src/types/models.ts';

function highlight(id: string, color: SelectionHighlight['color'] = 'yellow'): SelectionHighlight {
  return { id, color, text: id, pdfUri: 'file:///paper.pdf', paragraphId: 'p1', pageNumber: 1, createdAt: 1 };
}

const name = PDFName.of;
const numbers = (dict: PDFDict, key: string) =>
  dict.lookup(name(key), PDFArray).asArray().map(n => (n as PDFNumber).asNumber());
const content = (dict: PDFDict) => dict.lookup(name('Contents'), PDFHexString).decodeText();
const lines = [[10, 90, 120, 90, 10, 80, 120, 80], [10, 70, 80, 70, 10, 60, 80, 60]];

test('append Unicode highlights and staggered notes without changing source, pages, outlines or existing annotation', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 400]);
  doc.addPage();
  const ctx = doc.context;
  const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10] }));
  page.node.set(name('Annots'), ctx.register(ctx.obj([link])));
  const root = ctx.obj({ Type: 'Outlines', Count: 1 });
  const rootRef = ctx.register(root);
  const child = ctx.register(ctx.obj({ Parent: rootRef, Title: PDFHexString.fromText('章节'), Dest: [page.ref, 'Fit'] }));
  root.set(name('First'), child);
  root.set(name('Last'), child);
  doc.catalog.set(name('Outlines'), rootRef);
  const pdfBytes = await doc.save();
  const original = pdfBytes.slice();
  const result = await exportAnnotatedPdf({
    pdfBytes,
    highlights: [
      { ...highlight('a'), note: '中文想法，保留标点。' }, highlight('b', 'blue'),
      { ...highlight('原文', 'none'), note: '批注' }, highlight('missing', 'green'),
      { ...highlight('invalid'), pageNumber: 3 }
    ],
    resolvedQuads: {
      a: { pageNumber: 1, quads: lines }, b: { pageNumber: 1, quads: [lines[0]] },
      原文: { pageNumber: 1, quads: lines }
    }
  });
  assert.deepEqual(pdfBytes, original);
  assert.equal(result.highlightCount, 2);
  assert.equal(result.noteFallbackCount, 2);
  const copy = await PDFDocument.load(result.bytes);
  assert.equal(copy.getPageCount(), 2);
  assert.equal(copy.catalog.lookup(name('Outlines'), PDFDict).lookup(name('First'), PDFDict)
    .lookup(name('Title'), PDFHexString).decodeText(), '章节');
  const annots = copy.getPage(0).node.Annots()!;
  assert.equal(annots.size(), 5);
  assert.equal(annots.get(0).toString(), link.toString());
  const [existing, yellow, blue, note, missing] = Array.from({ length: 5 }, (_, i) => annots.lookup(i, PDFDict));
  assert.equal(existing.get(name('Subtype')), name('Link'));
  for (const annot of [yellow, blue, note, missing]) {
    assert.equal(annot.get(name('Type')), name('Annot'));
    assert.equal(annot.lookup(name('T'), PDFHexString).decodeText(), 'ChunZen');
    assert.equal(annot.lookup(name('F'), PDFNumber).asNumber(), 4);
  }
  assert.equal(yellow.get(name('Subtype')), name('Highlight'));
  assert.equal(yellow.lookup(name('CA'), PDFNumber).asNumber(), 0.38);
  assert.deepEqual(numbers(yellow, 'QuadPoints'), lines.flat());
  assert.deepEqual(numbers(yellow, 'Rect'), [9, 59, 121, 91]);
  assert.equal(content(yellow), '中文想法，保留标点。');
  assert.deepEqual(numbers(yellow, 'C'), [1, 0.88, 0.35]);
  assert.deepEqual(numbers(blue, 'C'), [0.42, 0.72, 1]);
  assert.equal(note.get(name('Subtype')), name('Text'));
  assert.equal(note.get(name('Name')), name('Note'));
  assert.deepEqual(numbers(note, 'C'), [0.92, 0.64, 0.18]);
  assert.equal(content(note), '批注\n\n原文');
  assert.equal(missing.get(name('Subtype')), name('Text'));
  assert.equal(content(missing), 'missing');
  assert.ok(numbers(note, 'Rect')[1] > numbers(missing, 'Rect')[3]);
});

test('missing, malformed and wrong-page coordinates fall back to notes', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const pdfBytes = await doc.save();
  const highlights = [highlight('bad'), highlight('other'), highlight('empty')];
  for (const resolvedQuads of [undefined, {
    bad: { pageNumber: 1, quads: [[NaN, ...lines[0].slice(1)]] },
    other: { pageNumber: 2, quads: lines }, empty: { pageNumber: 1, quads: [] }
  }]) {
    const result = await exportAnnotatedPdf({ pdfBytes, highlights, resolvedQuads });
    assert.equal(result.highlightCount, 0);
    assert.equal(result.noteFallbackCount, 3);
  }
});

test('encrypted trailer produces the typed warning', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard' }));
  const pdfBytes = await doc.save({ useObjectStreams: false });
  await assert.rejects(exportAnnotatedPdf({ pdfBytes, highlights: [] }), PdfExportEncryptedError);
});

test('sanitize custom and default PDF names', () => {
  assert.equal(buildAnnotatedPdfFileName(undefined, '论文.pdf'), '论文_annotated.pdf');
  assert.equal(buildAnnotatedPdfFileName('  ', ''), 'ChunZen_annotated.pdf');
  assert.equal(buildAnnotatedPdfFileName(' A/B:Test?.PDF.pdf ', 'unused'), 'A_B_Test_.pdf');
  assert.equal(buildAnnotatedPdfFileName('CON', 'unused'), '_CON.pdf');
  assert.ok(Buffer.byteLength(buildAnnotatedPdfFileName(undefined, '长'.repeat(200))) <= 255);
});

const item = (str: string, x: number, y: number) =>
  ({ str, transform: [10, 0, 0, 10, x, y], width: str.length * 5, height: 10 });

test('single line keeps PDF coordinates and maps normalized ligatures, whitespace and soft hyphens', () => {
  const items = [item('abc de', 10, 100), item('ﬁ\u00adne', 40, 100.5)];
  const [match] = resolvePageHighlightQuads(items, [highlight('  define  ')]);
  assert.equal(match.pageNumber, 1);
  assert.deepEqual(match.quads, [[30, 108, 60, 108, 30, 98, 60, 98]]);
});

test('multi-line match creates one quad per baseline', () => {
  const [match] = resolvePageHighlightQuads([item('one', 10, 100), item('two', 10, 80)], [highlight('one two')]);
  assert.deepEqual(match.quads, [[10, 108, 25, 108, 10, 98, 25, 98], [10, 88, 25, 88, 10, 78, 25, 78]]);
});

test('unmatched, ambiguous, rotated and cross-column text stay unresolved', () => {
  const items = [item('one', 10, 100), item('two', 310, 100), item('one', 10, 80),
    { ...item('side', 10, 60), transform: [0, 10, -10, 0, 10, 60] }];
  assert.deepEqual(resolvePageHighlightQuads(items, ['other', 'one', 'side', 'one two'].map(s => highlight(s))), []);
});

test('whitespace normalization preserves English word boundaries', () => {
  const items = [item('car', 10, 100), item(' ', 25, 100), item('town', 30, 100)];
  assert.deepEqual(resolvePageHighlightQuads(items, [highlight('art')]), []);
  assert.equal(resolvePageHighlightQuads(items, [highlight('car  town')]).length, 1);
});
