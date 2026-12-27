import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { runInNewContext } from 'node:vm';
import { extractPaperTriage } from '../src/services/paperTriageExtractor.ts';
import { findCitationSlices } from '../src/webviews/pdfViewer/citationRanges.ts';
import { ReflowView } from '../src/webviews/pdfViewer/reflowView.ts';
import { mapHtmlToPlain } from '../src/webviews/sidePanel/textProcessing.ts';
import { openPdf } from './support/pageHarness.ts';
import { detectReflowFidelityIssues, isMathArtifact } from '../src/webviews/pdfViewer/textRules.ts';

test('引文跨行缺空格，词内跨字形：原始偏移和作者键同时正确', () => {
  const parts = ['(Popper and', 'Uenfriend, 1970; Chap', 'man', 'and Eagles, 2007) see', 'Figure', '1a'];
  const text = '(Popper and Uenfriend, 1970; Chapman and Eagles, 2007) see Figure 1a';
  const hits = findCitationSlices(parts, text);
  assert.deepEqual(hits.map(list => list.map(h => h.key)), [
    ['popper-1970'], ['popper-1970', 'chapman-2007'], ['chapman-2007'],
    ['chapman-2007'], ['Figure 1a'], ['Figure 1a']
  ]);
  assert.equal(parts[1].slice(hits[1][1].start, hits[1][1].end), 'Chap');
});

test('精读叙述引文与 PDF 同键，复合年份不丢失，保留数学比较符', () => {
  const text = 'Wang et al. (2021) and Dobie et al. (2019) (Smith, 2019a, b, 2020). P < 0.01.';
  const html = Object.create(ReflowView.prototype).buildHighlightedHtml(text, 'p', []);
  const keys = [...html.matchAll(/data-citation-key="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(keys, ['wang-2021', 'dobie-2019', 'smith-2019a', 'smith-2019b', 'smith-2020']);
  assert.deepEqual(keys, findCitationSlices([text])[0].map(h => h.key));
  assert.match(html, /P &lt; 0.01/);
});

test('图注在句号后跨页，保留 P 值和分图，拒绝续接独立正文', () => {
  const caption = { pageNumber: 1, id: 'a', text: 'Figure 2. Data.', bbox: { x: .1, y: .9, width: .8, height: .05 } };
  const next = { pageNumber: 2, id: 'b', text: 'Other data. (B) P < 0.01. (C) Ca<sup>2+</sup> cells.',
    bbox: { x: .1, y: .08, width: .8, height: .12 } };
  const result = extractPaperTriage([caption, next]).captions[0];
  assert.deepEqual(result.continuationPages, [2]);
  assert.match(result.text, /P < 0.01. \(C\) Ca 2\+ cells/);
  assert.equal(mapHtmlToPlain(next.text).plainText, 'Other data. (B) P < 0.01. (C) Ca2+ cells.');
  for (const body of [{ ...next, text: 'Other data.' }, { ...next, bbox: { ...next.bbox, width: .36 } }]) {
    assert.equal(extractPaperTriage([caption, body]).captions[0].text, caption.text);
  }
});

test('复姓共同作者不截断首作者，过滤的补充材料标题仍终止书目', async () => {
  const src = readFileSync(new URL('../src/webviews/pdfViewer/index.ts', import.meta.url), 'utf8');
  const fn = src.match(/async function extractBibliography\([\s\S]*?\n}/)?.[0];
  assert.ok(fn);
  const paragraphs = [
    { text: 'References' },
    { text: 'Lei, L., H. El Mourabit, J. Smith. 2022. Title.' },
    { text: 'Lemoinne, S., H. El Mourabit, V. Doe. 2015. Title.' },
    { text: 'Supplemental material', skipped: true },
    { text: 'Figure S1. Other data.' }
  ];
  let result: Array<{ key: string; text: string }> = [];
  const code = ts.transpile(fn, { target: ts.ScriptTarget.ES2022 });
  const scan = runInNewContext(code + '\nextractBibliography', {
    totalPages: 1, pdfDoc: { getPage: async () => ({ getViewport: () => ({}) }) },
    pageRichContentCache: new Map([[1, {}]]), document: { createElement() {} },
    buildTextLayer: () => ({ paragraphs }), extractStandaloneReferenceNumber: () => undefined,
    vscode: { postMessage: (msg: { bibliography: typeof result }) => { result = msg.bibliography; } }
  });
  await scan();
  assert.deepEqual(Array.from(result, r => r.key), ['lei-2022', 'lemoinne-2015']);
  assert.equal(result[1].text, paragraphs[2].text);
});

for (const [file, page] of [['test_1page.pdf', 1], ['jem_20232123.pdf', 2]] as const) {
  const path = join(import.meta.dirname, '..', 'pdf', file);
  test(file + ' 缩放不改变分段、原文、标题和 ID', { skip: !existsSync(path) && '缺少本地样本' }, async () => {
    const doc = await openPdf(path);
    try {
      const original = (await doc.layoutPage(page, 1)).paragraphs;
      for (const scale of [.75, 1.2, 1.35]) {
        const scaled = (await doc.layoutPage(page, scale)).paragraphs;
        assert.deepEqual(scaled.map(p => [p.id, p.text]), original.map(p => [p.id, p.text]));
        assert.equal(scaled[0].width, original[0].width * scale);
      }
      if (page === 2) {
        for (const prefix of ['scRNA-seq identified', 'Cd34-CreER labeled']) {
          const i = original.findIndex(p => p.text.startsWith(prefix));
          assert.equal(original[i]?.blockType, 'heading');
          assert.match(original[i + 1].text, /^We (aimed|performed)/);
        }
        const sox9Para = original.find(p => p.text.includes('Sox9'));
        assert.ok(sox9Para, '第 2 页应包含 Sox9 段落');
        assert.match(sox9Para.text, /\(Sox9<sup>\+<\/sup>\)\.$/);
      }
    } finally {
      await doc.close();
    }
  });
}

test('isMathArtifact 保留常规标点组合，detectReflowFidelityIssues 识别乱码与未闭合括号', () => {
  assert.equal(isMathArtifact(').'), false);
  assert.equal(isMathArtifact('],'), false);
  assert.equal(isMathArtifact('—'), false);
  assert.equal(isMathArtifact('...'), false);
  assert.equal(isMathArtifact('\\alpha'), true);
  assert.equal(isMathArtifact('∑'), true);
  assert.equal(isMathArtifact('<='), true);

  const clean = detectReflowFidelityIssues([
    { text: 'First boundary paragraph without closing (paren' },
    { text: 'Complete middle paragraph (with balanced parens) and [1, 2].' },
    { text: 'Last boundary paragraph without opening paren).' }
  ]);
  assert.equal(clean.hasIssues, false);

  const broken = detectReflowFidelityIssues([
    { text: 'Normal lead paragraph.' },
    { text: 'Middle paragraph with missing closing (Sox9+ Among known markers.' },
    { text: 'Tail paragraph.' }
  ]);
  assert.equal(broken.hasIssues, true);
  assert.deepEqual(broken.reasons, ['unbalanced-brackets']);

  const garbled = detectReflowFidelityIssues([
    { text: 'Paragraph with missing glyph \uFFFD in formula.' }
  ]);
  assert.equal(garbled.hasIssues, true);
  assert.deepEqual(garbled.reasons, ['garbled']);
});
