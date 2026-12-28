<p align="center">
  <img src="https://raw.githubusercontent.com/itcuihao/chunzen/main/media/icon.png" width="128" alt="春蝉 ChunZen 徽标：停在竹枝上的春蝉" />
</p>

<h1 align="center">春蝉 ChunZen</h1>

<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <strong>在 VSCode 中沉浸式阅读学术 PDF，支持整页双语对照翻译、选中文字 AI 释义、期刊信息查询、术语表管理，让文献阅读更高效。</strong>
</p>

<p align="center">
  <a href="https://github.com/itcuihao/chunzen/actions/workflows/ci.yml"><img src="https://github.com/itcuihao/chunzen/actions/workflows/ci.yml/badge.svg" alt="CI 工作流状态" /></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=HaoC.chunzen"><img src="https://img.shields.io/visual-studio-marketplace/v/HaoC.chunzen" alt="VS Code Marketplace 版本" /></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=HaoC.chunzen"><img src="https://img.shields.io/visual-studio-marketplace/i/HaoC.chunzen" alt="VS Code Marketplace 安装量" /></a>
  <a href="https://open-vsx.org/extension/HaoC/chunzen"><img src="https://img.shields.io/open-vsx/v/HaoC/chunzen" alt="Open VSX 版本" /></a>
  <img src="https://img.shields.io/badge/VSCode-%3E%3D1.85.0-blue" alt="VSCode 1.85.0 及以上" />
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT 许可证" />
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/itcuihao/chunzen/main/media/demo.gif" alt="春蝉演示：打开 PDF、流式双语翻译、划词 AI 释义与期刊信息查询" />
</p>

## 功能特性

### 实时翻译

- **整页翻译** — 在 PDF 中翻页即可同步提取当前页排版，点击「翻译整页」或开启自动翻译后，右侧面板支持纯原文 / 纯译文 / 双语对照三种视图；整页翻译采用流式输出与逐字揭示效果
- **右侧选中文字 AI 释义** — 在右侧原文/对照区选中单词、短语或句子，弹出菜单可 **AI 解释**（先给译文，再给含义与背景解释）、划线高亮、写想法、复制；选中单词或短语（≤ 6 词）时可在释义抽屉内直接 **记术语**。未配置大模型时自动降级为机器翻译
- **多引擎自动切换与独立开关** — 按拖拽排序后的优先级依次尝试，首个成功即返回，且支持随时独立启用/停用某个引擎而不丢失密钥：
  - 百度翻译
  - AI 翻译（OpenAI 兼容接口，支持多平台配置数组并存）
  - 自定义 HTTP 接口
- **翻译缓存** — LRU 内存缓存 + 磁盘持久化，缓存条数上限（50 ~ 5000）可在设置中调节
- **翻译历史与高级导出** — 自动记录翻译结果；支持按已读页面、整篇论文或自定义页码导出 3 种 Markdown 格式（段落级双语对照、纯译文、双语引用格式），并可选对未翻译段落调用 AI 补全翻译

### 期刊信息查询

- **自动提取 DOI/ISSN** — 从 PDF 首页文本中正则匹配
- **双数据源** — 科研通 (AbleSci) / LetPub，自动故障转移
- **期刊指标** — 影响因子、中科院分区、JCR 分区、预警状态
- **深度信息** — 自引率、审稿周期、录用率、出版社、投稿链接
- **论文元数据** — 发表年份、第一作者、通讯作者、所属机构

### 术语表

- **59 条预置学术术语** — 覆盖 AI/CS、生物医学、化学、物理、通用学术 5 大类
- **自定义添加** — 手动添加术语对照，支持分类管理
- **文件导入** — 支持 CSV/TSV/TXT/JSON 格式批量导入
- **翻译时自动匹配** — LLM 引擎注入系统提示词，非 LLM 引擎后处理替换

### PDF 阅读体验

- **原版批注 PDF** — 选择 **高级导出 → 原版批注 PDF**，将整篇论文另存为 `<文件名>_annotated.pdf`，保留原版式和已有批注。纯想法和无法可靠定位的划线会写成页边便签，原文件不变。
- **自定义 PDF 渲染器** — 基于 PDF.js 的 Canvas 渲染 + 文字层叠加
- **智能段落解析** — 多栏检测、标题识别、参考文献/表格/图注结构化识别
- **水平分隔线检测** — 从 PDF 矢量路径中提取，作为段落边界
- **噪声过滤** — 自动跳过页眉页脚、水印、作者机构信息
- **跨页重复文本检测** — 识别并隐藏跨页重复的边缘文本
- **段落悬停双向高亮** — 鼠标悬停在 PDF 段落或右侧对照面板上，双向同步高亮，方便中英文逐段/逐句对比阅读
- **表格图片回退** — 检测表格区域并截图为图片，避免乱码翻译
- **整页截图导出** — 工具栏截图按钮，将当前整页 PDF 渲染截图并保存为高清 PNG

### 侧边栏与快捷切回

- **翻译标签页** — 纯原文、纯译文、双语对照，支持整页翻译与导出
- **期刊标签页** — 期刊基本信息、深度指标、论文元数据，可折叠展示
- **术语标签页** — 术语列表、搜索过滤、分类标签、添加/编辑/删除与批量导入
- **设置标签页** — 翻译引擎（拖拽排序 + 独立开关）、阅读与外观（即时生效）、期刊查询与数据源、高级版面解析模型、系统维护与缓存
- **一键找回原文与译文** — 左侧 PDF 工具栏右上角提供「打开右侧翻译面板」按钮；VS Code 底部状态栏常驻春蝉图标，点击即可将原文 PDF 与译文面板一键切回前台

### 主题支持

- **暖色深色主题** — 深褐暖色调，长时间阅读更舒适
- **暖色浅色主题** — 奶油纸张色调，自然光环境下友好
- **自适应切换** — 跟随 VSCode 深色/浅色主题自动切换

## 快速开始

1. 从 **VS Code Marketplace** 一键安装：在 VS Code 扩展视图（`Cmd+Shift+X` 或 `Ctrl+Shift+X`）搜索 `ChunZen`，或访问 [Marketplace 页面](https://marketplace.visualstudio.com/items?itemName=HaoC.chunzen) 点击 **Install**，也可以在终端运行：

   ```bash
   code --install-extension HaoC.chunzen
   ```

   备选离线安装：在项目的 **Releases** 页面下载最新打包的 `chunzen-*.vsix` 插件文件，打开 VS Code，进入扩展视图，点击右上角的 `...` 更多操作菜单，选择 **从 VSIX 安装... (Install from VSIX...)**，导入下载好的 `.vsix` 文件完成安装。

   **Open VSX 安装：** Cursor、Windsurf、VSCodium 和 Trae 用户可从 [Open VSX](https://open-vsx.org/extension/HaoC/chunzen) 安装春蝉。

   <p align="center">
     <img src="https://raw.githubusercontent.com/itcuihao/chunzen/main/media/install.png" alt="在 VS Code 扩展视图中从 VSIX 安装春蝉插件" />
   </p>

2. 用 VS Code 打开任意 `.pdf` 文件，春蝉会自动接管渲染，并在右侧同步展示排版后的原文视图。
3. 在右侧 **设置** 中配置翻译引擎的 API Key（例如下方的新增预设），回到 **翻译** 标签页点击 **翻译整页**（或开启自动翻译），即可生成译文与双语对照；在右侧划选词句可使用 **AI 解释**、高亮与笔记功能。

### 快速配置 xAI (Grok)

1. 在设置标签页点击 **xAI (Grok)** 预设，Base URL 会自动填入 `https://api.x.ai/v1`，模型名留空以便动态选择当前可用的 Grok 模型。
2. 在 [xAI Console](https://console.x.ai/) 创建 API Key 并填入。
3. 点击模型输入框旁的 **拉取模型**，从 `/models` 返回的列表中筛选并点选当前可用模型。
4. 点击 **测试此配置** 验证连接；失败时会显示实际请求地址、状态码与排查建议。

**自定义 / 中转站与 `settings.json`** — 如果通过代理或中转站访问 Grok，可选 **Custom / Relay** 预设并填入对应 Base URL；偏好手动配置的开发者也可以直接在 VS Code 的 `settings.json` 中配置 `chunzen.translation.openai.profiles`：

```json
"chunzen.translation.openai.profiles": [
  { "name": "xAI Grok", "baseUrl": "https://api.x.ai/v1", "model": "<selected-grok-model>" }
]
```

请在春蝉 **设置** 面板中填写 API Key。密钥通过 VS Code `SecretStorage` 加密保存，不会以明文写入 `settings.json`，也不会通过 Settings Sync 同步。

春蝉是独立开源项目，与 xAI、OpenAI、OpenRouter 等模型服务商没有官方合作或背书关系。

## 竞品对比

| 工具 | 适用场景 | 阅读与初筛 | 信息提示与交接 | 隐私与模型 |
|---|---|---|---|---|
| **ChunZen 春蝉** | VS Code 及兼容编辑器内的学术 PDF 工作区 | 编辑器内交互式双语阅读；图表初筛不消耗模型 Token，并提供低 Token 精读速览 | 期刊指标、主题追踪与撤稿提示；可导出结构化 Markdown 和批注 PDF 副本，不改动原文件，并支持 Zotero Connector | MIT 开源、本地优先；支持自备密钥、OpenAI 兼容服务与 Ollama |
| **ParaRead** | VS Code / Open VSX 双语 PDF 阅读器 | 句级悬停翻译和 Ollama 是其特点；没有 0 Token 图表初筛或低 Token 速览 | 不提供春蝉的期刊/撤稿提示、主题追踪或 Obsidian/Zotero 双通道导出 | 支持本地 Ollama；服务选项取决于其配置 |
| **PDFMathTranslate (pdf2zh)** | 批量生成静态双语 PDF | 擅长生成保留公式的双语 PDF；需配置 Python/uv，产物是静态文档，不是编辑器内交互阅读 | 不提供 AI 释义、论文初筛或期刊提示 | 批处理工作流；模型选项取决于部署与服务商 |
| **Zotero + 插件** | 独立文献库与成熟研究生态 | 文献管理能力成熟；阅读和翻译流程取决于所选插件，并需在 VS Code/Cursor 之外使用桌面应用 | 插件安装与版本维护因组合而异；春蝉可通过 Zotero Connector 对接，并导出批注 PDF 副本 | 生态广泛，插件集成和模型选择各异 |
| **ReadPaper** | 开箱即用的中文网页/云端阅读工作区 | 便捷的云端阅读体验，工作流在编辑器之外 | 阅读和导出能力由其托管平台提供 | 闭源云平台，不具备春蝉的本地优先 BYOK/Ollama 工作流或 MIT 开源代码 |

这些工具面向不同工作流：春蝉侧重编辑器内交互阅读与本地控制，其他产品则在各自的阅读、翻译或文献管理场景中有其优势。

## 翻译引擎配置

### AI 翻译（OpenAI 兼容接口）

支持任何遵循 OpenAI `chat/completions` 格式的模型服务，并采用**多平台配置数组**管理：

- **多平台并存、互不覆盖**：可随时添加任意多个平台或中转站配置（支持自定义名称、独立密钥、上移/下移调整优先级、单条启用/停用）；
- **预设快速添加**：「自定义 / 中转站」排在第一位，内置 **xAI (Grok)**、**OpenAI**、**OpenRouter**、DeepSeek 官方、智谱 BigModel、硅基流动 SiliconFlow 模板；
- **模型拉取与筛选**：每条配置在「模型名称」输入框旁均提供 **拉取模型** 按钮，支持关键词筛选并点选填入；xAI / OpenAI / OpenRouter 预设有意将模型名留空，通过动态拉取避免写死短期模型名；
- **AI 学术释义专用模型**：支持单独指定某条配置用于划词「AI 解释」（默认跟随翻译第 1 顺位）；
- **单条测试连接**：每张配置卡片内可独立点击「测试此配置」，失败时会给出实际请求地址、状态码与可执行排查建议。

| 配置字段 | 说明 | 默认值 |
|----------|------|--------|
| Base URL | API 端点地址，**必填**（API Key 只会发往此地址）。根地址、带 `/v1` 的地址、完整 `/chat/completions` 地址都能识别 | 无 |
| API Key | 对应平台的密钥 | 无 |
| 模型名称 | 使用的模型，**必填**；可点输入框旁的「拉取模型」从接口返回的模型里搜索点选 | 无 |
| 请求超时 | 高级选项，单次请求超时（毫秒） | 60000 |
| 系统提示词 | 高级选项，翻译风格指令（留空使用默认学术翻译提示词） | 学术翻译专家提示词 |

#### 内置服务商预设

- **xAI (Grok)**
  - Base URL: `https://api.x.ai/v1`
  - 模型：留空，点击 **拉取模型** 从 `/v1/models` 动态选择当前可用 Grok 模型
  - API Key: 在 [xAI Console](https://console.x.ai/) 创建

- **OpenAI**
  - Base URL: `https://api.openai.com/v1`
  - 模型：留空，点击 **拉取模型** 选择账号可用的模型
  - API Key: 在 [OpenAI API Keys](https://platform.openai.com/api-keys) 页面创建

- **OpenRouter**
  - Base URL: `https://openrouter.ai/api/v1`
  - 模型：留空，点击 **拉取模型** 选择多厂商聚合模型
  - API Key: 在 [OpenRouter Keys](https://openrouter.ai/keys) 页面创建

- **DeepSeek 官方开放平台**
  - Base URL: `https://api.deepseek.com`
  - 推荐模型: `deepseek-flash`（即 V4.1-Flash，版本号 `DeepSeek-V4.1-Flash-1017`；另有 `deepseek-v4-pro`）
  - 注意：旧的 `deepseek-chat` / `deepseek-reasoner` 已下线，填了会报模型不存在
  - API Key: 在 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 控制台获取。

- **智谱 GLM (BigModel)**
  - Base URL: `https://open.bigmodel.cn/api/paas/v4`
  - 推荐模型: `glm-4-flash`（另有 `glm-4.5`、`glm-5`、`glm-5.3-flash` 等，以控制台为准；点“拉取模型列表”查看当前账号可用模型）

- **硅基流动 (SiliconFlow)**
  - Base URL: `https://api.siliconflow.cn/v1`
  - 推荐模型: `zai-org/GLM-5.3-Flash`（模型名需带命名空间前缀，如 `Qwen/Qwen2.5-7B-Instruct`、
    `zai-org/GLM-5.3`；注意与智谱直连的 `glm-4-flash` 不同）

- **自定义 / 中转站**
  - Base URL 与模型名按你购买的服务说明填写，例如中转站常见的
    `https://your-relay.example.com/v1` + `gpt-4o-mini`
  - 三种填法都能识别：根地址、带 `/v1` 的地址、完整 `/chat/completions` 地址
  - 填好后可点“测试连接”，失败时结果卡会给出实际请求的地址与原因

#### 网络不通时的排查

所有网络请求都走 `src/utils/fetch.ts` 的 `customFetch`，它会：

- 继承 VS Code 的 `http.proxy` 设置或 `HTTPS_PROXY` / `HTTP_PROXY` 环境变量；
- 当前链路超时或拒绝连接时自动换另一条链路（代理 ↔ 直连、原生 `fetch` ↔ `node-fetch`）再试一次；
- 关闭 Node 20+ 的 `autoSelectFamily`（Happy Eyeballs）。部分服务商的域名有多条 A 记录，该特性会让请求一直等到整体超时，表现为 `fetch failed`，而 `curl` 正常；
- 把 `ETIMEDOUT` / `ENOTFOUND` / 自签名证书等底层错误翻译成可操作的中文提示，不再把裸 `fetch failed` 抛给界面。

### 百度翻译

需要在 [百度翻译开放平台](https://fanyi-api.baidu.com) 注册获取 App ID 和密钥。

## 春蝉云端体验卡

登录爱发电确认库存后购买 ¥5 体验卡。在设置的「春蝉云端翻译」粘贴自动收到的订阅码，点击「验证并启用」。验证不计时，首次成功使用后 7 天内有效，用完即止。续购请点「换码」，新旧卡独立，保留旧码可换回。换机可再次输入原码。未收到码、遗失或使用异常，请用购买账号在爱发电私信作者。

## 隐私与数据流向

仅当 VS Code 允许使用情况遥测时，春蝉才收集匿名使用统计。关闭 `chunzen.telemetry.enabled` 或将 `telemetry.telemetryLevel` 设为 `off` 即可退出。事件、字段与保留期限详见[隐私说明](PRIVACY.md#中文)。

- **API Key** 优先使用 VS Code SecretStorage 保存，遥测不含密钥、服务地址或文档内容。
- **自备密钥翻译与 AI 释义** 时，当前阅读的 PDF 文本会直接从本机发送到用户配置的模型端点（例如 `https://api.x.ai/v1`）。
- **春蝉云端** 将订阅码发往配置的云端地址，将任务文本、匹配术语、提问、证据或文献元数据经云端转给模型服务商，失败时可能换用其他云端服务商。云端失败不会自动改用个人密钥。相关推荐用关键词或标题检索 OpenAlex。
- **启用期刊查询** 时，从 PDF 中提取到的 DOI/ISSN 会先发往 CrossRef API（失败时回退 OpenAlex API）解析论文与期刊元数据，再将期刊名/ISSN 发送给第三方期刊数据源（默认科研通 AbleSci，可选 LetPub，两者自动故障转移）。
- **翻译缓存、历史、术语表、高亮与笔记** 等本地数据保存在 VS Code 本地存储与磁盘中。

若使用中转站或自定义端点，该第三方同样会收到请求文本与密钥，请仅配置你信任的服务。

## 命令面板

| 命令 | 说明 |
|------|------|
| `春蝉：打开翻译面板` | 打开或切回右侧翻译与期刊信息面板 |
| `春蝉：一键切回原文与译文` | 将当前 PDF 原文与右侧译文面板一起切回前台 |
| `春蝉：用春蝉 PDF 阅读器打开` | 使用春蝉打开指定 PDF 文件 |
| `春蝉：截图当前页图像区域` | 将当前整页 PDF 渲染截图并保存为高清 PNG |
| `春蝉：清除翻译缓存` | 清空本地翻译缓存 |
| `春蝉：配置翻译引擎` | 查看已配置的翻译引擎或跳转设置 |

## 键盘快捷键与阅读手势

| 按键 / 动作 | 功能 |
|------|------|
| `PageDown` / `Space` (触底) / `↓` (触底) | 翻至下一页 |
| `PageUp` / `Shift+Space` (触顶) / `↑` (触顶) | 翻至上一页 |
| `→` (触右边缘) | 翻至下一页 |
| `←` (触左边缘) | 翻至上一页 |
| 滚轮向下滚动 (触底) | 翻至下一页（带 800ms 防连刷冷却机制） |
| 滚轮向上滚动 (触顶) | 翻至上一页（带 800ms 防连刷冷却机制） |
| `+` / `=` | 放大页面 |
| `-` | 缩小页面 |

## 技术栈

- **React** + **Zustand** — 右侧翻译、期刊、术语与设置面板 UI
- **PDF.js 3.11** — PDF 渲染引擎（随扩展打包，无需联网加载）
- **Tailwind CSS** — 样式系统
- **Webpack** — 多目标构建（extension / panel / pdfViewer）

## 反馈与贡献

- 问题反馈：[GitHub Issues](https://github.com/itcuihao/chunzen/issues)
- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)

## 许可证

MIT License

---

### 可选：国内服务商新用户邀请（非必需）

以下邀请链接仅作为国内用户注册智谱 / 硅基流动时的可选福利，与本项目无商业合作，不构成任何推荐；不通过邀请链接也可正常使用全部功能。

- 智谱 BigModel 邀请链接：<https://www.bigmodel.cn/invite?icode=PJ048yz3Fl63Urk70glapiUjscDI85ErLfUl7XNb00w%3D>（邀请码：`PJ048yz3Fl63Urk70glapiUjscDI85ErLfUl7XNb00w=`）
- 硅基流动 SiliconFlow 邀请链接：<https://cloud.siliconflow.cn/i/CZLEQUh5>（邀请码：`CZLEQUh5`）
