---
name: pdf-layout-debug
description: >-
  Diagnose and fix real-PDF parsing, paragraph splitting, column detection,
  figure/table/formula snapshot cropping, and bibliography extraction issues in
  ChunZen. Use whenever a user reports layout bugs, merged/broken paragraphs,
  false screenshots, garbled equations, or missing citations on a PDF paper.
---

# ChunZen PDF Layout & Parsing Debug Runbook

## 1. Reproduce Against the Real PDF First
Never rely solely on synthetic unit-test mocks when fixing PDF layout bugs.
Run Node directly with the project TypeScript loader and `tests/support/pageHarness.ts` against local samples in `pdf/` (gitignored):

```bash
node --import ./tests/support/resolve-ts.mjs -e "
import { openPdf } from './tests/support/pageHarness.ts';
const doc = await openPdf('./pdf/<paper>.pdf');
const res = await doc.layoutPage(<pageNumber>, 1);
for (const p of res.paragraphs) {
  if (p.lineMarker) continue;
  console.log(p.id, p.blockType, 'skip=' + p.skipped, 'y=' + Math.round(p.y), 'h=' + Math.round(p.height), p.text.slice(0, 80));
}
await doc.close();
"
```

When geometry (`horizontalRules`, `vectorRects`, `figureFrames`, `imageRects`) is involved, call `getPageText(page, viewport)` + `buildTextLayer(...)` + `resolveFigureRegions(...)` / `resolveTableRegions(...)` / `resolveFormulaRegions(...)`.

## 2. Hard-Won PDF.js Invariants (Do Not Violate)

1. **Strict transitive sorting (`textLayer.ts`)**:
   - Always sort raw items by `(a.y - b.y) || (a.x - b.x)` before line grouping.
   - Never use `Math.abs(a.y - b.y) > THRESHOLD` inside `Array.prototype.sort` — lines containing both superscripts and subscripts (e.g. `π_φ^RL`) violate strict weak ordering and scramble under V8 TimSort.
   - Anchor line grouping `currentY` to the tallest glyph height so leading superscripts do not pull the baseline upward.
2. **Coordinate baseline semantics (`textRules.ts` / `formulaRegions.ts`)**:
   - `item.y` and `paragraph.y` are PDF.js **text baselines**, not visual tops.
   - Glyphs rise upward ~`1.05–1.35 × fontSize` above `p.y`. Always subtract `fontSize` when computing visual tops or clamping crop boxes above a following prose line.
3. **Superscripts inflate bounding-box height (`textLayer.ts`)**:
   - In `shouldStartNewBodyParagraph`, compute line-spacing thresholds from average glyph `fontSize`, not full line bounding-box `height` (which footnote superscripts like `instruction.6` and stacked math scripts inflate).
   - Strip trailing `<sup>...</sup>` and closing quotes/brackets before testing terminal sentence punctuation (`prevEndsTerminal`).
4. **Control characters & single-char fragments (`textRules.ts` / `textLayer.ts`)**:
   - `normalizeText` strips ASCII control chars (`\x00-\x1F`, e.g. LaTeX `\binom` delimiter glyphs `\u0000`/`\u0001`) so they do not form fake `10pt` lines blocking superscript absorption.
   - `isHeadingSegment` rejects 1-char strings and pure numbers (`K`, `1`, `2`).
5. **Clip & Form XObject tracking (`pdfRenderer.ts`)**:
   - `extractPageGeometry` must maintain `clipRect` across `save`/`restore`, `paintFormXObjectBegin`/`End` (`matrix` + `bbox`), and `clip`/`eoClip`. Ignoring clips leaks hidden chart gridlines and inflates `vectorRects` over body prose.
6. **Table & caption guards (`tableRegions.ts` / `textLayer.ts`)**:
   - `figure-caption` blocks must stop on paragraph-sized vertical gaps (`yGap > lineH * 1.85` or sentence-end + `1.55`) so captions never swallow following body text.
   - `findClusterFallbackTableRegions` must exclude multi-line body prose and use word-boundary regexes (never raw `.includes('reference')`, which matches `"preference"`).
7. **Snapshot replacement ordering (`TranslationTab.tsx` / `reflowView.ts`)**:
   - Always check `para.skipped && isCollapsibleNoiseSkip(para)` (covering `formula-image-replaced`, `table-image-replaced`, `figure-image-replaced`) **before** rendering fallback text blocks.
8. **Long papers with appendices (`index.ts` `extractBibliography`)**:
   - Tail-only scans miss `References` positioned before long Appendices (e.g., page 21 of a 68-page paper). Fall back to lightweight `page.getTextContent()` backwards scanning and pass `{ skipRules: true }` to `getPageText`.

## 3. Regression & Verification
- Add a pure unit test plus (when local sample exists, with `{ skip: !existsSync(path) }`) a real-PDF regression assertion in `tests/pdfReadingRegression.test.ts`.
- Run: `npm test && npm run typecheck && npm run lint && npm run compile && git diff --check`.
