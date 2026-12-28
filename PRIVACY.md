# ChunZen privacy · 春蝉隐私说明

## English

ChunZen sends anonymous usage statistics to its self-hosted endpoint at `https://api.chunzen.haocit.com/v1/events` to understand setup, translation and feature use. Telemetry works independently of ChunZen Cloud and requires both VS Code usage telemetry and the extension setting (enabled by default). To opt out, uncheck **ChunZen › Telemetry: Enabled** (`chunzen.telemetry.enabled: false`) or set `telemetry.telemetryLevel` to `off` in VS Code. Error-only and crash-only levels also exclude all these events. The first notice offers **Disable**. Collection can begin at activation, without waiting for a response. Disabling takes effect immediately, discards pending events and attempts to cancel in-flight uploads. It cannot retract data already received.

Every event includes its name (`event`), a random UUID saved in extension global state (`installId`), extension and editor versions (`extVersion`, `vscodeVersion`), extension host OS (`platform`), editor locale (`uiLanguage`), editor name (`appName`) and event time (`timestamp`, Unix milliseconds). The ID links events from the same installation across sessions. It is independent of your account and machine ID. The table below lists **all** additional fields.

Events are queued in memory and sent every 60 seconds, after 20 events or at shutdown. Failed batches are discarded. The self-hosted service stores events and receipt times in PostgreSQL. No automatic expiry is configured in this project. Network services can see source IPs.

Telemetry never includes file names or paths, PDFs or their contents, titles, DOIs, source or translated text, prompts, glossary entries, notes, subscription codes, order numbers, API keys, provider URLs, error messages or stack traces. Feature requests are separate. PDFs render locally. With your own key, the extension sends text and credentials directly to the configured provider. With Cloud, it sends a subscription code to the selected Cloud endpoint. Task text, matching glossary terms, questions, evidence excerpts or paper metadata go through that endpoint to a model provider. Another provider may process the request on failure. Usage records include a subscription ID, request ID, task, provider, model, usage, timing, status and a rotating IP hash. These records are separate from optional telemetry. Payments and code delivery take place on Afdian. The extension does not request order numbers. Enabled academic lookups can send identifiers to metadata services as described in the [README](README.md#privacy--data-flow).

## 中文

春蝉通过自托管端点 `https://api.chunzen.haocit.com/v1/events` 接收匿名使用统计，用于了解配置、翻译和功能使用情况。统计与春蝉云端服务独立，仅在 VS Code 和扩展均允许使用情况遥测时发送。扩展的统计开关默认开启。在设置中关闭 `chunzen.telemetry.enabled`，或将 VS Code 的 `telemetry.telemetryLevel` 设为 `off`，即可退出。仅错误、仅崩溃模式也不会发送这些事件。首次提示可直接选择“禁用”。统计可能从激活时开始，无需等待点击。关闭后立即清空待发送队列并尝试取消传输，已收到的数据无法撤回。

每条事件包含名称（`event`）、保存在扩展全局状态的随机 UUID（`installId`）、扩展与编辑器版本（`extVersion`、`vscodeVersion`）、扩展宿主操作系统（`platform`）、编辑器界面语言（`uiLanguage`）、宿主名称（`appName`）和事件时间（`timestamp`，Unix 毫秒）。随机 ID 可关联同一安装的多次会话，与账号和机器 ID 无关。下表列出全部额外字段。

事件在内存排队，每 60 秒、累计 20 条或扩展停用时发送，失败即丢弃。自托管服务将事件及接收时间存入 PostgreSQL，项目没有配置自动到期清理。网络服务可见来源 IP。

遥测不含文件名、路径、PDF 文件及内容、标题、DOI、原文、译文、提示词、术语、笔记、订阅码、订单号、密钥、服务地址、错误消息或堆栈。功能请求单独处理。PDF 在本地渲染，自备密钥时，文本和凭据直发配置的服务商。云端模式会将订阅码发送到选定的云端地址，由云端向模型服务商转发任务所需文本、匹配术语、问题、证据片段或文献元数据。失败时可能切换服务商。用量记录包含订阅和请求标识、任务、服务商、模型、用量、耗时、状态和定期轮换的 IP 摘要，独立于可选遥测。购买与自动发码在爱发电完成，扩展不收取订单号。启用学术查询后可能向数据源发送标识符，详见[中文说明](README.zh-CN.md#隐私与数据流向)。

## Events · 事件

| Event | Trigger · 触发条件 | Extra fields · 额外字段 |
| --- | --- | --- |
| `activate` | Extension activation · 扩展激活 | — |
| `pdf_open` | PDF document opened · 打开 PDF 文档 | — |
| `key_config_open` | Switch to Settings in the panel · 切换到面板设置页 | — |
| `key_config_success` | Save a configured engine or pass a connection test · 保存后引擎已配置，或连接测试成功 | `engine` = `openai` (including DeepSeek · 含 DeepSeek), `baidu`, `deepl`, `custom` |
| `translate_first_success` | First completed translation using an engine, excluding tests and pure cache hits · 首次通过引擎完成翻译，不含测试及纯缓存命中 | — |
| `translate_error` | Failed translation engine attempt, even if fallback succeeds · 翻译引擎调用失败，含后续降级成功的情况 | `errorType` = `auth`, `rate_limit`, `network`, `timeout`, `bad_request`, `other` |
| `cloud_cta_click` | Open purchase instructions · 展开购卡说明 | — |
| `cloud_key_saved` | Verify and save a subscription code · 验证并保存订阅码 | — |
| `feature_use` | Switch to journal or glossary, update screening, request export, call figure analysis, paper Q&A or related paper recommendations, or open topic tracking from paper keywords · 切换到期刊或术语表、更新初筛、请求导出、调用图表分析、论文问答或相关论文推荐，或从论文关键词打开词条追踪 | `feature` = `journal_metrics`, `glossary`, `zero_token_screen`, `export`, `figure_analyze`, `paper_qa`, `related_recommend`, `topic_tracker` |
| `waitlist_click` | Reserved, no link yet and no events sent · 预留，暂无链接，未上报 | — |

[Extension · 扩展](https://github.com/itcuihao/chunzen/tree/main/src/telemetry) · [Schema · 字段校验](https://github.com/itcuihao/chunzen/blob/main/src/telemetry/schema.ts) · [Worker · 服务端](https://github.com/itcuihao/chunzen/tree/main/workers/telemetry)
