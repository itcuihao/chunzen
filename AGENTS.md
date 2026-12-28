# ChunZen Project Rules

## UI & Copy Guardrails
- **Zero emoji in UI**: Never render emoji anywhere in webview UI, tooltips, banners, or menus; use Lucide linear icons only.
- **Zero engineering/billing jargon**: Reader-facing UI must not expose terms like token count, quota, regex, fallback, cache hit, or debug codes.
- **Concise Chinese labels**:
  - Themes (4 chars each): `跟随系统` / `春蝉暖木` / `原版纯白` / `琥珀深褐`.
  - View mode toggle (4 chars each + 0-delay tooltips): `原版排版` (`原始 PDF 版面`) | `重排精读` (`重排文本，支持逐句联动`).
  - Left toolbar icon tooltips (4 chars each, 0-delay): `适合宽度` / `导出图片` / `翻译面板` / `全屏阅读`.
- **Translation trigger order**: `点击翻译` MUST be first and default; `自动翻译` second.
- **Top bar geometry**: Both left PDF toolbar and right `TabBar` stay fixed at `44px`. Right `TabBar` places reading tabs (`翻译` / `论文与引文` / `术语表`) on the left and compact `28×28` icon buttons (`导出` + `设置`) on the right.
- **Dark theme form controls**: Keep `color-scheme: dark` and explicit foreground/background colors on `<select>` / `<option>` / `<input>` / `<textarea>` so native dropdowns never render white-on-white.

## Reading & Right-Pane Isolation Contract
- **Left pane is the sole anchor**: Nothing clicked in the right pane (`TranslationTab`, `CitationPanel`, `PageOverlayView`) may scroll, jump, or flip the left PDF pane.
- **Cross-page figures/citations from right pane**: Open inside the right pane via `PagePreviewModal` (offscreen PDF.js canvas preview), and auto-close when the user clicks, scrolls, or turns pages on the left PDF pane.
- **Horizontal sentence alignment**: Clicking a sentence on the left sends `anchorY` so the right pane aligns the corresponding sentence to the same horizontal visual line.
- **No surprise tab switching**: Background triage/skim generation must never yank the user away from their active tab (`routeRestoredPaper` runs only on initial identity resolution).

## Academic Fidelity & Formula Policy
- **Preserve both modes**: Keep `原版排版` available alongside `重排精读`; `重排精读` must never silently corrupt academic text (show fidelity banner on garbled glyphs or unbalanced brackets).
- **Display formulas**: Render standalone display equations as HD PDF canvas snapshots (`formula-image`, untranslated) rather than reconstructing LaTeX/Markdown from PDF.js text coordinates. Keep inline variables/operators (`±`, `≤`, `≥`, `×`, `<sup>`/`<sub>`) intact inside prose.
- **Keep original prose punctuation**: Never drop ordinary punctuation runs (`).`, `],`, `—`, `...`) or statistical symbols (`±`, `≤`, `≥`, `×`) in `isMathArtifact`.

## Verification & Git Discipline
- Before committing: run `npm test`, `npm run typecheck`, `npm run lint`, `npm run compile`, and `git diff --check`.
- Never run `git push` unless the user explicitly asks.
