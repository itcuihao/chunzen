# ChunZen privacy · 春蝉隐私说明

## English

ChunZen sends anonymous usage statistics to its self-hosted endpoint at `https://api.chunzen.haocit.com/v1/events` to understand setup, translation and feature use. Telemetry works independently of ChunZen Cloud and requires both VS Code usage telemetry and the extension setting (enabled by default). To opt out, uncheck **ChunZen › Telemetry: Enabled** (`chunzen.telemetry.enabled: false`) or set `telemetry.telemetryLevel` to `off` in VS Code. Error-only and crash-only levels also exclude all these events. The first notice offers **Disable**. Collection can begin at activation, without waiting for a response. Disabling takes effect immediately, discards pending events and attempts to cancel in-flight uploads. It cannot retract data already received.

Every event includes its name (`event`), a random UUID saved in extension global state (`installId`), extension and editor versions (`extVersion`, `vscodeVersion`), extension host OS (`platform`), editor locale (`uiLanguage`), editor name (`appName`) and event time (`timestamp`, Unix milliseconds). The ID links events from the same installation across sessions. It is independent of your account and machine ID. The table below lists **all** additional fields.

Events are buffered in memory and sent to the configured Cloudflare Worker every 60 seconds, at 20 events or on shutdown. Failed batches are discarded. The Worker records receipt time through Workers Analytics Engine, which [retains data for three months](https://developers.cloudflare.com/analytics/analytics-engine/limits/). Network delivery exposes the source IP to Cloudflare. ChunZen does not log or store IP addresses or request headers.

Telemetry never includes file names or paths, PDFs or their contents, titles, DOIs, source or translated text, prompts, glossary entries, notes, subscription codes, order numbers, API keys, provider URLs, error messages or stack traces. Feature requests are separate. PDFs render locally. Translation and explanation send text and credentials directly to your configured provider. Enabled academic lookups can send identifiers to metadata services as described in the [README](README.md#privacy--data-flow).

## 中文

春蝉通过自托管端点 `https://api.chunzen.haocit.com/v1/events` 接收匿名使用统计，用于了解配置、翻译和功能使用情况。统计与春蝉云端服务独立，仅在 VS Code 和扩展均允许使用情况遥测时发送。扩展的统计开关默认开启。在设置中关闭 `chunzen.telemetry.enabled`，或将 VS Code 的 `telemetry.telemetryLevel` 设为 `off`，即可退出。仅错误、仅崩溃模式也不会发送这些事件。首次提示可直接选择“禁用”。统计可能从激活时开始，无需等待点击。关闭后立即清空待发送队列并尝试取消传输，已收到的数据无法撤回。

每条事件包含名称（`event`）、保存在扩展全局状态的随机 UUID（`installId`）、扩展与编辑器版本（`extVersion`、`vscodeVersion`）、扩展宿主操作系统（`platform`）、编辑器界面语言（`uiLanguage`）、宿主名称（`appName`）和事件时间（`timestamp`，Unix 毫秒）。随机 ID 可关联同一安装的多次会话，与账号和机器 ID 无关。下表列出全部额外字段。

事件仅在内存排队，每 60 秒、累计 20 条或扩展停用时发送至已配置的 Cloudflare Worker，失败即丢弃。Cloudflare Worker 将事件写入 Workers Analytics Engine，平台记录接收时间并[保留约三个月](https://developers.cloudflare.com/analytics/analytics-engine/limits/)。网络传输时 Cloudflare 可见来源 IP，春蝉不记录或存储 IP 地址及请求头。

遥测不含文件名、路径、PDF 文件及内容、标题、DOI、原文、译文、提示词、术语、笔记、订阅码、订单号、密钥、服务地址、错误消息或堆栈。功能请求单独处理。PDF 在本地渲染，翻译和释义会将文本及凭据直接发送到你配置的服务。启用学术查询后可能向数据源发送标识符，详见[中文说明](README.zh-CN.md#隐私与数据流向)。

## Events · 事件

| Event | Trigger · 触发条件 | Extra fields · 额外字段 |
| --- | --- | --- |
| `activate` | Extension activation · 扩展激活 | — |
| `pdf_open` | PDF document opened · 打开 PDF 文档 | — |
| `key_config_open` | Switch to Settings in the panel · 切换到面板设置页 | — |
| `key_config_success` | Save a configured engine or pass a connection test · 保存后引擎已配置，或连接测试成功 | `engine` = `openai` (including DeepSeek · 含 DeepSeek), `baidu`, `deepl`, `custom` |
| `translate_first_success` | First completed translation using an engine, excluding tests and pure cache hits · 首次通过引擎完成翻译，不含测试及纯缓存命中 | — |
| `translate_error` | Failed translation engine attempt, even if fallback succeeds · 翻译引擎调用失败，含后续降级成功的情况 | `errorType` = `auth`, `rate_limit`, `network`, `timeout`, `bad_request`, `other` |
| `cloud_cta_click` | Click the Cloud pilot or renewal link · 点击“获取内测名额”或“续期” | — |
| `cloud_key_saved` | Save a subscription code or successfully redeem an order · 保存订阅码或成功兑换订单 | — |
| `feature_use` | Switch to journal or glossary, update screening, request export, call figure analysis, paper Q&A or related paper recommendations, or open topic tracking from paper keywords · 切换到期刊或术语表、更新初筛、请求导出、调用图表分析、论文问答或相关论文推荐，或从论文关键词打开词条追踪 | `feature` = `journal_metrics`, `glossary`, `zero_token_screen`, `export`, `figure_analyze`, `paper_qa`, `related_recommend`, `topic_tracker` |
| `waitlist_click` | Reserved, no link yet and no events sent · 预留，暂无链接，未上报 | — |

[Extension · 扩展](https://github.com/itcuihao/chunzen/tree/main/src/telemetry) · [Schema · 字段校验](https://github.com/itcuihao/chunzen/blob/main/src/telemetry/schema.ts) · [Worker · 服务端](https://github.com/itcuihao/chunzen/tree/main/workers/telemetry)
