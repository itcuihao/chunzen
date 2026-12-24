# 春蝉（ChunZen）2026 产品战略与执行路线图（核验修正版）

> **归档日期**：2026-12-24  
> **适用范围**：`HaoC.chunzen`（VS Code / Open VSX 学术 PDF 阅读与双语精读工作台）  
> **状态**：已核验修正，作为 `v0.2.0` 至 `v0.4.1+` 迭代基准文档

---

## 一、现状快照与三大核心结论

### 1.1 现状快照（截至 2026-12）
- **市场位置**：VS Code Marketplace 安装量 **436**（新兴 AI 学术 PDF 阅读插件品类暂居首位），但 `0.1.9` 发布于 2026-06-22，**停更半年且为 0 评分**；同期 `Bilingual Paper Reader`（178，免 Key 翻译 + Zotero 只读 + Obsidian 导出）与 `Paper Viewer`（77，直连 Claude Code / Codex）已在核心留存闭环上抢跑。
- **本地积压能力**：`0.1.9` 之后主分支已沉淀 Paper Hub `0-Token` 图表初筛、低 Token 速览、三向引文与双向定位、国际期刊指标、独立双语 UI 与 `pt-BR` 等能力，亟需解冻发版。
- **头号安全阻断**：当前所有 API Key（翻译引擎 + 多 Profile + 学术数据源 BYOK）仍明文写入 `settings.json`（对应 CWE-256 / CVE-2025-61680，Settings Sync 云端留存 20 份备份），必须在公开宣发前解决。

### 1.2 三大战略结论
1. **安全与合规必须前置，切勿拿短板打长板**：将 `SecretStorage`、诚信文案中性化（四元组）、Token 估算与双商店认证全部前置到 `v0.2.0`；避免在未做跨学科访谈前盲目押注重型搜索。
2. **差异化空白象限清晰，但单数据源有硬伤**：春蝉的目标生态位是**「轻量技术词摘要追新 + 0-Token 图表初筛 + VS Code 精读与 IDE 编程协同」**。OpenAlex 约 40% 标准记录缺摘要且 2026 年改按量计费（免费 Key 仅 `$1/天`，无 Key `$0.10/天`），Semantic Scholar 明确禁止商用嵌入与共享 Key；因此采用 **OpenAlex + arXiv 双主源（本机直连、零共享 Key）+ 本地 Retraction Watch 静态索引**。
3. **Cloud Key 托管 ¥19/月控量可行，但过早自建不划算**：典型博士生月算力成本约 ¥3.41–4.54，但若只卡“5M 总 Token 上限”会在高输出比例/高峰时段击穿毛利（国内季付 `-15.0%`、年付 `-49.4%`）；必须改用 **LiteLLM `max_budget` 金额硬封顶**（国内 ¥8–¥10 / 海外 `$1.50`）。同时国内面向公众托管需营业执照 + 属地网信办生成式 AI 服务登记，**MAU 达 3,000–5,000 前不建议重资产自建**。

---

## 二、竞品定位与获客策略

### 2.1 目标生态位
- **外部主流工具**：Scholar Inbox 擅长纯摘要零引用每日追新，但不做本地精读；Zotero + 插件擅长文献库与笔记，但配置门槛高且缺跨库语义追新；Elicit / Consensus 偏重综述抽取且价格墙高。
- **VS Code 直接竞品**：`Bilingual Paper Reader`（178）、`Researcherz`（82，已用 `SecretStorage`）、`Paper Viewer`（77，一键送 Claude Code / Codex）、`Research Link`（52）。
- **春蝉护城河**：**编辑器内零切换（边读论文边改代码/LaTeX）+ 0-Token 图表初筛 + 透明低成本 BYOK + 可审计开源**。

### 2.2 自然流量止血与分层冷启动
1. **双商店与信任建设**：补齐 Open VSX（覆盖 Cursor、Devin Desktop 原 Windsurf、VSCodium、海外版 Trae、Antigravity 等；注意 Trae CN 为自有市场）；使用已有域名 `chunzen.haocit.com`（[docs/CNAME](../CNAME)）配置 DNS TXT 申请微软 Verified Publisher 蓝标。
2. **ASO 元数据拉满**：`package.json` 扩展至 5 个分类（`Education`、`Machine Learning`、`Data Science`、`Visualization`、`Other`）与满额 30 个中英文 `keywords`；README 首屏替换为 15 秒真实分屏 GIF 与诚实对比表。
3. **4 阶段分层渠道**：
   - 第一波（`v0.2.0` 安全迁移后）：V2EX、小众软件、阮一峰科技爱好者周刊、GitHubDaily、少数派。
   - 第二波（诚信文案合规改造后）：小红书 / B站 45 秒真实工作流录屏、知乎对比长文。
   - 第三波（英文文档与 GIF 就绪后）：Show HN、`r/vscode`、`r/PhD`、`r/LaTeX`、`awesome-research-tools` PR。**红线：严禁在 `r/MachineLearning` 发单独推广帖。**
   - 第四波（中长期学术背书）：效仿 PDFMathTranslate，整理 0-Token 初筛与低 Token 速览实证投稿 JOSS 或 ACL/EMNLP System Demonstration。

---

## 三、学术数据源架构与论文诚信合规红线

### 3.1 客户端直连双主源架构（零代下、零共享 Key）
| 数据源 | 角色 | 2026 限流与计费 | 关键避坑规则 |
| :--- | :--- | :--- | :--- |
| **OpenAlex (CC0)** | 第一主源（全学科 + Unpaywall OA 链接） | 免费 Key `$1/天`（30 req/s）；无 Key `$0.10/天` | 内置 `POST /api-keys` 30s 自助领 Key 引导；禁调付费 `from_created_date`，改用 `from_publication_date` + `publication_date_precision:!year` + `include_pulled=true`；客户端重组倒排摘要并过滤 `<80` 字符、纯 DOI、`Abstract not available`、Cookie 爬噪 |
| **arXiv (CC0 1.0)** | 并行主源（CS/AI/物理/数学预印本） | 每 3 秒最多 1 请求，单连接 | 本机严格 **3 秒串行队列 + 24h 磁盘缓存**；只跳转官方/OA PDF 链接，严禁镜像或代下 |
| **Crossref Polite** | DOI 规范化与撤稿底座 | 带有效 `mailto=`（单 DOI 10 req/s） | 专注 DOI 规范化与 `updated-by` 核验 |
| **Semantic Scholar** | 可选 BYOK 相似推荐 | 免费 Key 1 req/s（全端点共享） | **商用红线**：仅允许用户自填个人 Key 并带 `utm_source=api` 回链，严禁打包开发者共享 Key |

### 3.2 论文诚信信号与《民法典》合规红线
- **底层架构**：绝不单独依赖 `OpenAlex is_retracted`（历史误标与 7.54% 漏标并存）。通过 GitHub Actions 每日拉取 Retraction Watch GitLab CSV（~64MiB），裁剪仅保留 `DOI + Nature + Date + RecordID` 生成轻量静态索引，客户端每周静默增量同步并本机离线比对，精准区分 **撤稿（Retraction）/ 关注声明（Expression of concern）/ 勘误 / 恢复（Reinstatement）**。
- **展示合规四元组（依据《民法典》第 1024–1026 条 & COPE 指南第 2 版）**：
  1. **明确数据来源**（如 `Crossref / Retraction Watch`、`《新锐期刊分区表》`）；
  2. **忠实引用原始术语**（禁自主定性为“造假”“黑名单”“掠夺性水刊”）；
  3. **标注数据更新/发布日期**（严禁累计往年预警名单）；
  4. **附官方原文链接 + 纠错反馈入口**；期刊状态须附隔离声明：“期刊监测状态不否定单篇论文学术价值，请以所在单位认定口径为准”。PubPeer 仅做灰蓝中性外链并声明未经同行评审核实。

---

## 四、商业化压力测试与风控基线

### 4.1 算力定价与 5M Token 穿仓教训
- **基准口径**：12 页顶会完整精读 ≈ `64K Tokens`（25K 未缓存 + 15.5K 缓存 + 23.5K 输出）；轻量速览 ≈ `10.5K Tokens`。典型博士生（15 精读 + 30 速览 = `1.275M Tokens`）在 DeepSeek V4.1 Flash 下月算力约 `¥3.41`（混合）–`¥4.54`（高峰），在 GLM-5.3-Flash 下约 `¥1.71`。
- **两大陷阱**：
  1. **默认思考模式陷阱**：DeepSeek 若未显式关闭 `thinking`，单篇精读成本由约 `¥0.18` 跳涨至 `¥0.46`（高峰 `¥0.61`）。
  2. **总 Token 上限漏洞**：5M 总 Tokens 无法限制高输出占比（60%–80% 输出下账单可达 `¥21–¥34`），直接导致国内季付（`-15.0%`）与年付（`-49.4%`）穿仓。

### 4.2 Cloud Key 网关与收款合规基线
- **网关硬封顶**：采用 Cloudflare Worker / LiteLLM 虚拟 Key，绑定 **`max_budget`（国内 ¥8–¥10 / 海外 `$1.50`）+ `budget_duration: 30d` + Redis 预算同步 + `rpm/tpm` 限流 + 强制禁用 `thinking`**。在此约束下，最坏毛利率全部为正（国内月/季/年付分别 `≥41.4% / 32.8% / 13.5%`，海外全档位 `≥48.9%`）。
- **渠道选择**：
  - **海外优先**：Creem（`3.9% + $0.40`，注意银行提现 `$7` 或 `1%`、`$50` 门槛、7–12 天账期、`$25` 拒付费）；备用 Paddle；**避开 Lemon Squeezy**（2026-11-16 已停新注册，2027-03-31 停止收款）。
  - **国内双闸门**：个人阶段爱发电（6%）仅限小范围邀请制灰度；面向境内公众发售前须同时满足 **MAU 3,000–5,000 + 营业执照/特约商户 + 属地网信办生成式 AI 服务登记**。

---

## 五、统一版本演进总表与决策闸门

> **核心原则**：① 安全、合规与探针前置；② 源文件只读 + 双通道导出（纯文本 Markdown 优先，绝不破坏 `pdfFingerprint`）；③ 数据与合规双闸门驱动。

| 版本 | 周期 | 核心目标 | 关键交付物 | 验收信号（Gate） |
| :--- | :--- | :--- | :--- | :--- |
| **`v0.2.0`** | 本周优先（精简速发） | 安全止血 + 合规前置 + 积压发版 | ① `SecretStorage` 7 处明文密钥迁移；② 诚信展示四元组中性化；③ DeepSeek 默认显式关 `thinking`（含 400 自动降级）；④ `package.json` 5 分类 + 30 词 ASO、Open VSX 同步上架与积压功能打包（微软蓝标异步提交不阻塞） | 2 篇真实 PDF F5 回归通过；明文配置自动清理；诚信文案 100% 合规；Marketplace + Open VSX 双端发布 |
| **`v0.2.1`** | 发版后 1–2 周 | 成本透明 + 体验精修 + 冷启动与访谈闸门 | 极简 Token/人民币预估展示；UI P0/P1/P2 精修；静态候补登记表探针与第 3 篇软评分引导；15s 真实分屏 GIF + 对比表；分层冷启动宣发；GitHub Discussions 投票；**深度访谈 5–10 位跨学科（CS + 非 CS）博士** | 评分破 0 并站稳 `4.5+`；产出 `≥5` 份跨学科访谈结论，正式拍板 `v0.3/v0.4` 模块顺序 |
| **`v0.3.0` / `v0.4.0`** | 由闸门定先后 | **模块 A（技术词追踪 + RW 静态索引）** 与 **模块 B（MD 导出 + IDE 协同）** 可切换交付 | **模块 A**：OpenAlex + arXiv 双主源、正则摘要清洗、S2 BYOK、RW GitLab CSV 离线四态分级索引<br>**模块 B**：结构化 MD 导出、Obsidian 回跳锚点、Zotero 7 桥接、Sidecar 同步、一键送 Claude Code/Codex/Cursor、Ollama 免 Key 向导 | 模块 A：次周复访、0 触发共享 429、四态分级准确<br>模块 B：Obsidian/Zotero 零报错渲染、原 PDF 缓存 100% 保持关联 |
| **`v0.4.1+`** | 按需推进 | 辅通道 PDF 副本 + Cloud Key 合规试点 | `pdf-lib` 另存 `_annotated.pdf` 副本（绝不覆写原件）；LiteLLM 金额封顶网关；海外 Creem 优先试点；国内凭执照与登记放量 | 副本在预览/Acrobat/Zotero 7 正常识别；DS 毛利 `>65%`（或 GLM `>80%`）且最坏值均正 |

---

## 六、核验修正记录（相比旧版草案）

1. **财务风控修正**：以 LiteLLM `max_budget` 金额封顶替代 5M 总 Token 上限，修复季付/年付穿仓风险。
2. **合规时序前置**：诚信文案四元组改造从 `v0.3.0` 前置至 `v0.2.0`，在社媒录屏推广前消除名誉侵权隐患。
3. **监管与隐性成本补全**：补齐国内生成式 AI 服务登记前置闸门，以及 Creem 提现/账期/拒付隐性费用。
4. **生态与证据口径严谨化**：区分 Trae CN 自有市场与海外 Open VSX（Devin Desktop 原 Windsurf）；未独立复核的第三方下载数据不混入决策基线。
5. **决策闸门弹性化**：`v0.3.0` 与 `v0.4.0` 改为由 `v0.2.1` 跨学科访谈拍板先后顺序，防范 N=1 单样本过拟合。
