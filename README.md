<p align="center">
  <img src="https://raw.githubusercontent.com/itcuihao/chunzen/main/media/icon.png" width="128" alt="ChunZen logo: a cicada perched on a bamboo branch" />
</p>

<h1 align="center">ChunZen</h1>

<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/itcuihao/chunzen/actions/workflows/ci.yml"><img src="https://github.com/itcuihao/chunzen/actions/workflows/ci.yml/badge.svg" alt="CI workflow status" /></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=HaoC.chunzen"><img src="https://img.shields.io/visual-studio-marketplace/v/HaoC.chunzen" alt="VS Code Marketplace version" /></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=HaoC.chunzen"><img src="https://img.shields.io/visual-studio-marketplace/i/HaoC.chunzen" alt="VS Code Marketplace installs" /></a>
  <a href="https://open-vsx.org/extension/HaoC/chunzen"><img src="https://img.shields.io/open-vsx/v/HaoC/chunzen" alt="Open VSX version" /></a>
  <img src="https://img.shields.io/badge/VS%20Code-%3E%3D1.85.0-blue" alt="Requires VS Code 1.85.0 or later" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT License" />
</p>

<p align="center">
  <strong>ChunZen is an open-source, AI-native academic PDF workspace inside VS Code.</strong>
</p>

<p align="center">
  Read papers without leaving your editor: layout-aware streaming bilingual translation, contextual AI explanations and terminology management, journal metrics lookup, and Bring-Your-Own-Key (BYOK) privacy.
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/itcuihao/chunzen/main/media/demo.gif" alt="ChunZen demo: opening a PDF in VS Code, streaming bilingual translation, selecting text for an AI explanation, and looking up journal metrics" />
</p>

## Why ChunZen

- **Layout-aware streaming bilingual translation** — ChunZen extracts the PDF text layer, detects columns, headings, captions, tables and references, then streams a sentence-aligned translation into the side panel with a character-level typewriter reveal. Switch between source only, translation only, and bilingual side-by-side views, with two-way hover highlighting between the PDF and the translated paragraphs.
- **Contextual AI explanations and terminology management** — Select any word, phrase or sentence in the translation panel to get an AI explanation (translation first, then meaning and background), highlight it, attach a note, or save it as a glossary term. A built-in glossary ships with 59 built-in academic terms across AI/CS, biomedicine, chemistry, physics and general academia, with CSV/TSV/TXT/JSON import.
- **Journal metrics lookup** — ChunZen extracts the DOI/ISSN from the first page, queries journal data sources, and displays the impact factor, CAS ranking, JCR quartile, early-warning status, self-citation rate and more in the Journal tab.
- **Bring-Your-Own-Key (BYOK) privacy** — Model requests and API keys go directly to your configured provider. Works with any OpenAI-compatible provider, including xAI Grok via the xAI API.

## Quick Start

1. **Install from the VS Code Marketplace.** Search for `ChunZen` in the VS Code Extensions view (`Cmd+Shift+X` or `Ctrl+Shift+X`), or open the [Marketplace page](https://marketplace.visualstudio.com/items?itemName=HaoC.chunzen) and click **Install**. You can also install from the command line:

   ```bash
   code --install-extension HaoC.chunzen
   ```

   **Alternative: manual VSIX install.** Download the latest `chunzen-*.vsix` from [GitHub Releases](https://github.com/itcuihao/chunzen/releases), then in VS Code open the Extensions view, click the `...` menu in the top-right corner, and choose **Install from VSIX...**.

   **Open VSX.** Cursor, Windsurf, VSCodium, and Trae users can install ChunZen from [Open VSX](https://open-vsx.org/extension/HaoC/chunzen).

   <p align="center">
     <img src="https://raw.githubusercontent.com/itcuihao/chunzen/main/media/install.png" alt="Installing the ChunZen VSIX package from the VS Code Extensions view" />
   </p>

2. **Open a PDF.** Open any `.pdf` file with VS Code. ChunZen takes over rendering with its bundled PDF.js custom editor and opens the side panel with the extracted source text.
3. **Configure a translation engine.** Open the **Settings** tab in the right panel and add a profile for your provider (see the xAI Grok walkthrough below), or configure Baidu Translate or a custom HTTP endpoint.
4. **Translate and explore.** Go to the **Translation** tab and click **Translate Page** (or enable auto-translate) to get the bilingual view, then select text in the panel to use **AI Explain**, highlights, notes and glossary terms.
5. **Save an annotated copy.** Choose **Advanced Export → Annotated PDF** to keep the full layout in `<name>_annotated.pdf`. Notes without a highlight and selections that cannot be located reliably appear as margin notes. The original stays unchanged.

### Configure xAI (Grok) in two minutes

1. In the Settings tab, click the **xAI (Grok)** preset. The Base URL is filled in as `https://api.x.ai/v1`; the model field is intentionally left empty so you can pick a currently available Grok model instead of a hard-coded, soon-to-be-stale name.
2. Create an API key in the [xAI Console](https://console.x.ai/) and paste it into the API Key field.
3. Click **Fetch Models** next to the model field. ChunZen queries `/models` on the configured endpoint, lets you filter the list by keyword, and fills in the model you select.
4. Click **Test This Profile**. On success, ChunZen shows the response and you can start translating. On failure, it reports the actual request URL, HTTP status and a concrete suggestion for what to fix.

**Custom / Relay & `settings.json`** — If you reach Grok through a proxy or relay service, pick the **Custom / Relay** preset and enter its Base URL instead. If you prefer editing settings by hand, configure `chunzen.translation.openai.profiles` directly in VS Code's `settings.json`:

```json
"chunzen.translation.openai.profiles": [
  { "name": "xAI Grok", "baseUrl": "https://api.x.ai/v1", "model": "<selected-grok-model>" }
]
```

Enter API keys in the ChunZen Settings panel. Keys are stored encrypted in VS Code `SecretStorage`; they are never written in plaintext to `settings.json` or synced through Settings Sync.

ChunZen is an independent open-source project and is not affiliated with or endorsed by xAI, OpenAI, OpenRouter or any other model provider.

## How ChunZen Compares

| Tool | Where it fits | Workflow and screening | Signals and handoff | Privacy and models |
|---|---|---|---|---|
| **ChunZen** | Academic PDF workspace inside VS Code and compatible editors | Interactive in-editor bilingual reading; figure screening uses no model tokens, with low-token skim summaries available | Journal metrics, topic tracking and retraction signals; exports structured Markdown and an annotated PDF copy without changing the source, with Zotero Connector support | MIT-licensed, local-first BYOK with OpenAI-compatible providers and Ollama |
| **ParaRead** | VS Code/Open VSX bilingual PDF reader | Strong sentence-level hover translation and Ollama support; no 0-token figure screening or low-token skim | Does not offer ChunZen's journal/retraction alerts, topic tracking, or Obsidian/Zotero dual-channel export | Supports local Ollama; provider options depend on its configuration |
| **PDFMathTranslate (pdf2zh)** | Batch translation into static bilingual PDFs | Strong equation-preserving dual-language PDF generation; Python/uv setup is required and output is static rather than interactive in-editor reading | Does not provide AI explanations, triage, or journal alerts | Batch workflow; model options depend on selected deployment and provider |
| **Zotero + Plugins** | Standalone reference library and broad research ecosystem | Excellent reference management; reading and translation workflows depend on selected plugins and separate desktop-app use outside VS Code/Cursor | Plugin setup and version maintenance vary; ChunZen can connect through Zotero Connector and export annotated PDF copies | Broad ecosystem with plugin-specific integrations and model choices |
| **ReadPaper** | Turnkey Chinese web/cloud reading workspace | Convenient cloud reading outside the editor | Reading and export capabilities follow its hosted platform | Closed cloud platform; does not provide ChunZen's local-first BYOK/Ollama workflow or MIT-licensed codebase |

The tools serve different workflows: ChunZen focuses on interactive in-editor reading and local control, while each alternative has strengths in its own reading, translation, or reference-management setting.

## Supported Providers

ChunZen uses an OpenAI-compatible multi-profile architecture: any service that implements the `chat/completions` format can be added, and you can keep multiple profiles side by side with independent keys, priorities and enable/disable toggles.

Built-in presets (one-click form fill, never a silent default):

| Preset | Base URL | Model | Notes |
|--------|----------|-------|-------|
| Custom / Relay | — | — | Any relay or self-hosted endpoint; root URLs, `/v1` URLs and full `/chat/completions` URLs are all accepted |
| xAI (Grok) | `https://api.x.ai/v1` | Fetched dynamically | Create a key in the xAI Console, then click **Fetch Models** |
| OpenAI | `https://api.openai.com/v1` | Fetched dynamically | Create a key in the OpenAI platform console, then click **Fetch Models** |
| OpenRouter | `https://openrouter.ai/api/v1` | Fetched dynamically | Multi-vendor model aggregation; create a key on OpenRouter, then click **Fetch Models** |
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash` | Old `deepseek-chat` / `deepseek-reasoner` names are retired |
| BigModel (Zhipu) | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` | Free tier models available; fetch the model list from the console |
| SiliconFlow | `https://api.siliconflow.cn/v1` | `zai-org/GLM-5.3-Flash` | Model names use a namespace prefix |

Additional engines:

- **Baidu Translate** — App ID and secret key from the Baidu Translate Open Platform.
- **Custom HTTP endpoint** — Configure URL, headers, a body template with `{{text}}`, and a JSON response path.

Other OpenAI-compatible providers can be added through the Custom / Relay preset.

## Architecture

```text
VS Code Extension Host
├── extension.ts                  Service wiring, commands, status bar entry
├── pdfEditor/PdfEditorProvider   CustomReadonlyEditorProvider for *.pdf
├── sidePanel/SidePanelProvider   Webview panel + message router
├── services/                     Translation orchestration, cache, glossary,
│                                 journal lookup, history, highlights
└── webviews/
    ├── sidePanel/                React 18 + Zustand + Tailwind UI
    └── pdfViewer/                Bundled PDF.js custom editor (vanilla TS)
```

- **Extension Host** — Runs the translation service (cache → glossary → engines by priority with fallback), journal lookup (DOI/ISSN extraction, Crossref/OpenAlex metadata, AbleSci/LetPub metrics), glossary and history storage, and the webview message protocol.
- **Webview (React + Zustand)** — The side panel is a React 18 app with a single Zustand store, providing the Translation, Journal, Glossary and Settings tabs. Tailwind CSS handles styling, and the panel follows the VS Code light/dark theme.
- **Bundled PDF.js 3.11 Custom Editor** — PDF.js (`3.11.174`, pinned) is copied into `dist/pdfjs/` at build time along with its worker, CMaps and standard fonts, and loaded from the extension's own webview resources rather than a CDN. The custom editor extracts the text layer, detects columns, paragraphs, horizontal rules, captions and tables, and builds sentence-level anchors for translation.
- **LLM Provider Abstraction & Resilient Fetch Layer** — All OpenAI-compatible engines share a single request/response layer with connection diagnostics, model-list discovery, retry with backoff for transient failures, and a provider abstraction that only ever sends a key to the Base URL the user typed. Every network request goes through `customFetch`, which honors VS Code's `http.proxy` setting and `HTTPS_PROXY`/`HTTP_PROXY` environment variables, falls back between proxy and direct connections (and between native `fetch` and `node-fetch`), disables Node's Happy Eyeballs auto-selection for hosts with multiple A records, and translates low-level errors into actionable messages.

## Optional Cloud pass

Sign in to Afdian and check availability before purchasing a ¥5 pass. Paste the automatically delivered code in Settings → Cloud Translation and choose **Verify and enable**. The pass ends 7 days after the first successful task or when used up. Use **Change code** for a new card. Cards are independent and do not stack. Keep your old code to switch back or move devices. For missing codes or other issues, message the author on Afdian from the purchasing account.

## Privacy & Data Flow

ChunZen collects anonymous, opt-out usage statistics when VS Code allows usage telemetry. Disable `chunzen.telemetry.enabled` or set `telemetry.telemetryLevel` to `off`. See the [privacy policy](PRIVACY.md) for events, fields and retention.

- **API keys** use VS Code SecretStorage when available and are excluded from telemetry.
- **With your own key**, the text of the PDF you are reading is sent directly from your machine to the model endpoint you configured (for example, `https://api.x.ai/v1`), using the API key you entered for that profile.
- **Cloud** sends the subscription code to the configured Cloud endpoint and forwards task text, matching terms, questions, evidence or metadata to a model provider. Cloud may switch providers on failure. It never retries a failed Cloud task with your personal key. Recommendations search OpenAlex with keywords or a title.
- **During journal lookup**, when the feature is enabled, the DOI/ISSN extracted from the PDF is first sent to the CrossRef API (falling back to the OpenAlex API on failure) to resolve paper and journal metadata; the resulting journal name/ISSN is then sent to AbleSci (`ablesci`, the default) or LetPub, with automatic failover between the two.
- **Local data** such as translation cache, history, glossary, highlights and notes is kept in VS Code local storage and on your disk.

If you use a relay or custom endpoint, that third party receives the same request text and key, so only configure providers you trust.

## FAQ

**Where are my API keys stored? Are they safe?**
Keys use VS Code SecretStorage when available and are only sent to the Base URL you configured for that profile. ChunZen refuses to send a request when the key, Base URL or model is missing or invalid, and it never has a hard-coded fallback endpoint. If credential migration reports conflicts, check for legacy plaintext settings before enabling Settings Sync.

**Can ChunZen work offline?**
Reading PDFs works offline: PDF.js, its worker, CMaps and standard fonts are bundled with the extension, so no CDN is contacted. Translation, AI explanations, model fetching and journal lookup require network access to your configured provider (or journal data source).

**Which model services are supported?**
Any OpenAI-compatible `chat/completions` endpoint, including xAI Grok, OpenAI, OpenRouter, DeepSeek, BigModel (Zhipu), SiliconFlow and self-hosted or relay services, plus Baidu Translate and a custom HTTP endpoint. Only the OpenAI-compatible chat-completions format is supported for LLM engines; Anthropic's native message format is not.

**What data leaves my machine?**
Feature requests include PDF text sent directly to your configured model endpoint or through ChunZen Cloud for translation or AI explanation, and the extracted DOI/ISSN sent to CrossRef (or OpenAlex as a fallback) for metadata resolution followed by the journal data source (AbleSci or LetPub) when journal lookup is enabled. Optional [anonymous usage statistics](PRIVACY.md) exclude documents, identifiers such as DOIs, credentials and provider URLs.

**A request fails with "fetch failed" or times out. How do I troubleshoot?**
1. Check the Base URL and API key, then click **Test This Profile** — the error card shows the actual URL attempted, the HTTP status and a hint.
2. If you are behind a proxy, set VS Code's `http.proxy` or the `HTTPS_PROXY` / `HTTP_PROXY` environment variable; `customFetch` inherits both and retries across proxy/direct paths.
3. Make sure the model name exists for your account. If a test fails because the model is unknown, ChunZen automatically fetches the real model list so you can pick a valid one.
4. Timeouts on long sentences or reasoning models can be fixed by raising the per-request timeout (default 60 seconds) in the profile's advanced options.

## Keyboard Shortcuts & Reading Gestures

| Key / Action | Function |
|--------------|----------|
| `PageDown` / `Space` (at bottom) / `↓` (at bottom) | Next page |
| `PageUp` / `Shift+Space` (at top) / `↑` (at top) | Previous page |
| `→` (at right edge) | Next page |
| `←` (at left edge) | Previous page |
| Mouse wheel down (at bottom) | Next page (800 ms cooldown) |
| Mouse wheel up (at top) | Previous page (800 ms cooldown) |
| `+` / `=` | Zoom in |
| `-` | Zoom out |

## Commands

| Command | Description |
|---------|-------------|
| `ChunZen: Open Translation Panel` | Open or focus the side translation and journal panel |
| `ChunZen: Focus Reader and Translation` | Bring the PDF and the translation panel back to the foreground |
| `ChunZen: Open with ChunZen PDF Reader` | Open a PDF with the ChunZen custom editor |
| `ChunZen: Capture Figure Region on Current Page` | Capture the current PDF page as a high-resolution PNG |
| `ChunZen: Clear Translation Cache` | Clear the local translation cache |
| `ChunZen: Configure Translation Engines` | Jump to the translation engine settings |

## Tech Stack

- **React** + **Zustand** — Side panel UI (Translation, Journal, Glossary, Settings)
- **PDF.js 3.11** — Bundled PDF rendering engine (no CDN, works offline)
- **Tailwind CSS** — Styling system
- **Webpack** — Multi-target build (extension / panel / pdfViewer)

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for local development setup, test commands, and pull request guidelines. Report bugs or request features through [GitHub Issues](https://github.com/itcuihao/chunzen/issues).

## License

MIT License. See [LICENSE](LICENSE) for details.
