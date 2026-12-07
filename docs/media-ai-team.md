# 自媒体 AI 团队（media-ai-team）产品化设计

> 分支 `feat/media-ai-team` 的纲领文档。本分支所有开发以此为出发点，后续改动若与本文件冲突，先改本文件并说明原因，再动代码。
>
> 前提纪律见 [`DEVELOPMENT.md`](DEVELOPMENT.md)（fork 分层、rebase 上游）与 [`DESIGN.md`](DESIGN.md)（UI 规则）。本文件只回答一个问题的「架构与产品侧」答案：**怎么把一堆工具组装成一个可以拿去卖的自媒体 AI 团队，同时保持主项目干净、工具解耦、每个员工工作可视化。**

---

## 0. 一句话

把 **OpenMausBot（本项目）** 做成一个「自媒体 AI 团队」的**主控台**：每个 AI 员工是一个 bot（特定角色 + 能力 + 工具 + 自己的一台电脑），员工用的工具全部来自 HCTool，但工具**不硬编码进本项目**，而是装进员工自己的电脑，通过 **MCP（stdio）** 这条唯一契约连回主控台；员工干活全程用主控台自带的 `show_html` / `publish_page` / `data_*` 以及工具自己的 Web UI 可视化。

---

## 1. 目标与产品定位

### 1.1 卖什么

卖的是**一套能直接上岗的自媒体 AI 团队**，不是零散工具：

- 买方（MCN / 品牌方 / 本地商家 / 个人创作者）买到的是一个「团队」，里面每个员工有明确职责、会干活、过程看得见。
- 团队跑通的完整链路：**选题 → 内容生产 → 分发 → 获客 → 复盘/合规**。

### 1.2 三件东西必须分开

| 组成 | 归属 | 说明 |
|---|---|---|
| **主控台** | 本项目（OpenMausBot fork） | 团队中枢：定义员工、编排、可视化、对话 |
| **AI 员工** | 主控台里的 bot + 预设 | 角色/人设/指令/技能，纯配置，不写死工具 |
| **工具** | HCTool 独立目录 | 每个工具自带 Web UI + MCP，装进员工电脑 |

三者之间只有一条硬契约：**MCP stdio**。除此之外不共享代码、不共享目录、不互相 import。

### 1.3 非目标（避免走偏）

- 不把工具复制/移植/`vendor` 进本仓库（违者破坏解耦铁律）。
- 不在本项目里重写工具的业务逻辑；本项目的 skill 只做「教员工怎么用工具 + 怎么把结果画出来」。
- 不追求「一台机器跑所有员工」——需要身份/网络隔离的员工必须有自己的电脑。

---

## 2. 核心架构（三层 + 一条契约）

```
┌───────────────────────────────────────────────────────────────┐
│ 主控台（本项目 OpenMausBot）                                    │
│                                                                │
│  · bot 预设：每个 AI 员工的角色/人设/standing instructions        │
│  · skill：岗位 playbook，教员工「何时用哪个工具、结果怎么可视化」   │
│  · MCP 注册：一行 stdio 命令，指向员工电脑上工具的 mcp-server      │
│  · 可视化：show_html（对话卡片）/ publish_page（公开链接）         │
│            / data_sql·data_show（图表仪表盘）/ computer 实时屏幕  │
└───────────────────────────────┬───────────────────────────────┘
                                │ MCP (stdio) —— 唯一契约
                                ▼
┌───────────────────────────────────────────────────────────────┐
│ AI 员工（每个员工一台自己的电脑/环境）                            │
│                                                                │
│  · 员工电脑上只装它岗位需要的工具                                  │
│  · 工具以 MCP server 形式被员工调用（本地 stdio / ssh stdio）       │
│  · 工具运行时环境、身份、网络出口彼此隔离                          │
└───────────────────────────────┬───────────────────────────────┘
                                │ 工具自身的 MCP 工具集
                                ▼
┌───────────────────────────────────────────────────────────────┐
│ 工具（HCTool，独立目录，零耦合）                                  │
│                                                                │
│  · 每个工具：独立目录 + 自带 Web 展示界面 + MCP 能力              │
│  · 可单独开源引流、可单独售卖、可被多个员工复用                    │
└───────────────────────────────────────────────────────────────┘
```

要点：

- **主控台不"拥有"工具**，只"引用"工具。MCP 注册条目的本质是一个 `command + args + env`，命令在员工电脑上执行。
- **员工电脑 = 工具的运行时**。工具升级/换实现/换仓库，改的是员工电脑和 MCP 条目，主控台代码零改动。
- **可视化在主控台里完成**。工具返回结构化结果，员工用主控台的 `show_html`/`data_*` 画出来；或直接操作工具自己的 Web UI（屏幕实时可见）。

---

## 3. 解耦铁律（为什么工具不进仓库）

1. **工具绝不复制进本仓库**。HCTool 的 `server.js` / `mcp-server.js` / `lib/` / `public/` 一律留在 `F:\project\HCTool\<tool>\`（或员工电脑上的安装目录），一个字都不进本项目。
2. **本项目只新增三样"薄"东西**，全部落在 `DEVELOPMENT.md` 的 L0/L2 层（零改动或新增独立文件，不碰核心）：
   - **bot 预设**（角色定义，纯文本）；
   - **skill**（岗位 playbook，含可选的可视化 HTML 模板）；
   - **MCP 注册条目 + 装配脚本**（一条 stdio 命令指向工具安装路径）。
3. **契约只认 MCP stdio**。工具方只需要保证 `mcp-server.js`（或等价的 stdio server）能跑、能 `tools/list`、能 `tools/call`；主控台方只需要保证这个命令能被员工调用。两边各改各的。
4. **每改核心必须走 L3 并加「胡扯AI 定制」注释**（写明改了什么 + 为什么），否则 rebase 上游时无法分辨哪些行是自己加的。本设计的目标是**尽量一次核心都不改**。

---

## 4. AI 员工 = bot + 预设 + 电脑

一个 AI 员工在系统里由三样东西组成：

| 组成 | 载体 | 说明 |
|---|---|---|
| 角色/人设/指令 | bot 预设（`Templates` / org-library / team file） | 定义它"是谁、负责什么、怎么说话、边界在哪" |
| 能力/工具 | 预设挂的 skill + MCP server 选择 | skill 教它"怎么用工具"，MCP 决定它"能用哪些工具" |
| 电脑 | `select_computer` 可选目标 | 员工干活的运行环境，工具装在这里 |

### 4.1 电脑形态谱系（从轻到重，契约统一）

| 形态 | 现有实现 | 何时用 |
|---|---|---|
| **独立目录（本机）** | 工具装在自己目录，stdio MCP 本机直连 | 开发期 / 单机演示，最快跑通 |
| **Local VM（Docker 每员工一容器）** | `server/container-computer.ts` + `server/local-vm-seats.ts` | 生产期隔离，一台机器多员工 |
| **远程 VPS（每员工一台）** | `server/vps-computer.ts`，命令形如 `ssh bot@host <tool> mcp` | 需公网出口 / 独立 IP |
| **物理机 / 局域网设备** | 见 `docs/plans/2026-11-16-per-bot-physical-computers.md`（未实现） | 需操作真实软件（微信等风控严格客户端） |

关键设计：**无论哪种形态，对主控台都是同一条 stdio 命令**。开发期用「独立目录 + 本机 stdio」起步，之后把同一个工具迁到 VM/VPS，只改 MCP 条目的 `command`，主控台其余零改动。这正是 `2026-11-16-per-bot-physical-computers.md` §4.2 已证明的接线方式：

```jsonc
// 本机形态
{ "command": "node", "args": ["F:/project/HCTool/<tool>/mcp-server.js"], "env": {} }

// 远程形态（同一工具，只换 command）
{ "command": "ssh", "args": ["<employee>@<host>", "node", "/opt/<tool>/mcp-server.js"], "env": {} }
```

### 4.2 员工电脑上的安装内容

每台员工电脑只装它岗位需要的工具，不装全量。装配脚本（见 §9）负责把工具部署到电脑 + 生成对应 MCP 条目 + 挂到对应 bot 预设，全程不污染主控台仓库。

---

## 5. 员工名册（初版，随产品迭代增删）

> 最终角色由产品负责人逐个指定，下表是第一版起步映射。每个员工 = 1 个 bot 预设 + 1 组 MCP 工具 + 1~2 个岗位 skill。

| 员工（角色） | 职责 | 工具（HCTool MCP） | 可视化产物 |
|---|---|---|---|
| **选题策划师** | 找选题、竞品分析、热点/爆款归因、选题空位判断 | `media-harvest`（采集/词云/榜单）、`research` | 选题看板、话题词云、竞品雷达 |
| **内容制作师** | 文案→成片：数字人口播、剪映草稿、批量混剪 | `digital-human-studio`、`jianying-ai-studio` | 成片预览、草稿结构预览 |
| **分发运营师** | 多平台发布排期、导流、活码承接、私域 | `douyin2wx`（风控/承接/归因）、`wechat-ops`（待定）、skill `social-posts` | 发布日历、社媒预览、线索归因 |
| **线索挖掘师** | 本地商家/门店线索、三公里作战图、选址评估 | `poi-hunter`、`lbs-miner`、`landingsite` | 地图热力、作战图、选址评分卡 |
| **舆情洞察师** | 评论监控、白名单/竞品、差评归因、水军识别 | `comment-watch` | 事件流、差评归因、名单看板 |
| **合规审查师** | 广告法违禁词、话术风控、合同风险审查 | `contract-guard`、`douyin2wx`（风控引擎） | 逐条高亮 + 合规改写建议 |
| **数据分析师** | 采集数据归因、榜单、增长、复盘 | `media-harvest`（分析）、skill `data-dashboards` | 仪表盘、趋势图、复盘报告 |

未归类/待定工具（暂不分配员工，先观察）：`geo-auditor`、`geoflow`、`youtube-kol-finder`、`dm-hub`、`douyin-assistant`、`evidence`、`landedsite-research`、`_luogen`。

复用约束：一个工具可被多个员工引用（如 `media-harvest` 同时给选题策划师和数据分析师），但**同一台电脑只装该员工需要的子集**，避免员工之间能力串味。

---

## 6. 工具迁移规范（从 HCTool 迁入）

把 HCTool 的一个工具变成「某员工的岗位能力」，标准动作六步，顺序固定：

1. **体检**：确认工具满足 HCTool 约定——独立目录、自带 Web UI、有 MCP stdio 入口（`mcp-server.js` 或等价）。缺 MCP 先补。
2. **部署到员工电脑**：在目标电脑/目录安装工具本体（不是复制进本项目）。
3. **写 MCP 条目**：一条 stdio 命令，指向工具安装路径。
4. **写岗位 skill**：回答三个问题——*这个工具何时用？怎么调用（先 `tools/list` 再 `tools/call` 的典型流）？结果怎么画给老板看？* skill 只放「playbook + 可视化模板 HTML」，不放工具代码。
5. **建/挂 bot 预设**：新建员工预设，或在已有预设里挂这个 skill + 这个 MCP server。
6. **可视化验收**：让员工端到端跑一遍，用 `show_html`（或 `publish_page`、`data_show`、工具自身 UI）把结果呈现出来，确认"过程看得见"。

### 6.1 MCP 条目模板（写进 `~/.openmausbot/config.json` 或装配脚本）

```jsonc
{
  "mcpServers": {
    // 命名：<工具名>，小写字母/数字/_/-，禁用 computer/agents/browser/data 等保留名
    "lbs_miner": {
      "command": "node",
      "args": ["/opt/tools/lbs-miner/mcp-server.js"],
      "env": { /* 只放该工具需要的变量，绝不放 OMB_* / OGB_* */ }
    }
  }
}
```

### 6.2 岗位 skill 模板（放 `skills/<岗位>/`）

```markdown
---
name: media-lead-miner
description: "门店/商家线索挖掘：何时调用 poi-hunter、lbs-miner、landingsite 的 MCP 工具，并把结果画成地图/评分卡/作战图。"
---

# 线索挖掘（员工：线索挖掘师）

## 何时用
- 老板要"找某城市的商家线索""三公里作战图""给一个铺面打分"时。

## 调用流程
1. 先用 `tools/list` 确认目标电脑上装了哪些工具。
2. 按任务选工具：线索列表→poi-hunter；作战图→lbs-miner；选址评分→landingsite。
3. 拿到结构化结果后，用 `show_html`（或 `data_show`）画出来，不要只贴 JSON。

## 可视化
- 地图/热力/评分卡：复制 `map-dashboard.html` 模板，替换数据块，`show_html` 展示。
- 报告：`publish_page` 出公开链接给客户。
```

> 关键点：skill 是「教员工」的文档，不是「实现工具」的代码。工具逻辑永远在 HCTool 那边。

---

## 7. 可视化三层策略（员工工作尽量看得见）

| 层 | 手段 | 用途 |
|---|---|---|
| **对话内卡片** | `show_html`、`data_show`（表格/图表）、`data_dashboards` skill | 员工干活过程中的中间产物，老板在聊天里直接看 |
| **公开链接** | `publish_page`、`publish_app` | 成品交付：报告、看板、落地页，发给客户/对外 |
| **工作台屏幕** | `computer use` 实时屏幕、工具自带 Web UI | 员工操作工具的过程实时可见，需要"看它在点哪里"时用 |

原则：

1. **默认先画后讲**：员工拿到工具结果后，先 `show_html` 出卡片，再给结论；禁止只回一大段 JSON/文本。
2. **岗位专属模板**：每个岗位 skill 自带 1~2 个可视化 HTML 模板（复用现有 `data-dashboards` 的 `dashboard.html` 和 `social-posts` 的 `posts.html` 的写法：复制模板 + 只改数据块）。
3. **公开只在老板点头后**：`publish_page` 出的链接是公开的，员工只有在老板看过或明确要求发布时才 `publish`，且不把密钥/隐私放进页面。
4. **复用而非重造**：能画图用 `data_show`，能套仪表盘用 `data-dashboards`，能预览社媒用 `social-posts`，只在它们都不覆盖时才新增模板。

---

## 8. 目录与命名约定

本项目侧新增内容只落在这些位置（其余不动）：

| 内容 | 位置 | 层 |
|---|---|---|
| 岗位 skill + 可视化模板 | `skills/<岗位名>/`（`SKILL.md` + `*.html` + `manifest.json`） | L2 |
| 员工预设 | 通过 bot 预设机制（`Templates` / org-library / team file），不写死进核心 | L0 |
| 装配脚本（工具部署 + MCP 生成 + 预设挂载） | `scripts/media-team/`（新增独立目录） | L2 |
| 本设计及派生文档 | `docs/media-ai-team.md`、`docs/plans/media-ai-team-*.md` | — |

工具侧命名一律沿用 HCTool 原目录名（`lbs-miner`、`contract-guard`、`comment-watch`…），不在本项目里另起别名。

命名纪律：

- MCP server 名 = 工具目录名（kebab-case），员工一眼能对上。
- skill 名 = `<岗位>` 或 `<岗位>-<子能力>`（kebab-case），`manifest.json` 里写好 `triggerTerms`。
- 员工 bot 名用中文岗位名（如「线索挖掘师」），人设/指令里写清楚"你只用自己的工具，不越权"。

---

## 9. 装配与产品化

### 9.1 装配脚本（`scripts/media-team/`）职责

一条命令把「主控台 + 员工 + 工具」组装成可跑的团队，且不改仓库：

1. **部署工具**：按员工名册，把每个岗位需要的工具从 HCTool 装到目标电脑/目录（开发期：本机独立目录；生产期：VM/VPS）。
2. **生成 MCP 条目**：向 `~/.openmausbot/config.json` 的 `mcpServers` 写入 stdio 命令（指向实际安装路径）。
3. **挂载预设**：生成/更新 bot 预设与 skill。
4. **冒烟**：对每个员工跑一次 `tools/list` + 一个最小任务，确认 MCP 通、可视化能出。

脚本只写配置和部署，**不把工具源码带进仓库**。

### 9.2 售卖形态

- **主产品**：打包好的团队中枢 + 员工预设 + 装配清单（一个安装包，买家用它装配自己的团队）。
- **工具**：HCTool 工具保留独立售卖/开源引流的可能，二者不冲突——工具是"零件"，团队是"整机"。
- **许可证红线**：采集层上游 MediaCrawler 是 `NON-COMMERCIAL LEARNING LICENSE`，商用必须替换或取得授权（已记录在 `media-harvest` README 第 10 节）；任何进员工电脑的工具都要过一遍许可证检查。
- **品牌/更新源**：打包前必须处理商标与 `electron-updater` 更新源（见 `DEVELOPMENT.md` §6、§7 和 `publish-notes/RELEASE-CHECKLIST.md`）。

---

## 10. 里程碑（建议节奏）

| 阶段 | 目标 | 验收 |
|---|---|---|
| **M0 打通一条链** | 1 个员工（如选题策划师）+ 1 个工具（`media-harvest`）+ 1 个可视化（选题看板）端到端跑通 | 员工在对话里采数据→画看板→出结论，全程可视化 |
| **M1 装配全名册** | 按 §5 把 HCTool 工具逐个装配成员工能力，各岗位 skill 齐备 | 每个员工都能独立完成其岗位典型任务 |
| **M2 员工电脑落地** | 从"独立目录"迁到 VM/VPS 形态，验证隔离与远程 stdio | 一台机器多员工、或每员工一台，MCP 通、屏幕可见 |
| **M3 产品化** | 装配脚本 + 预设包 + 品牌/更新源/许可证处理 | 一个安装包能装出一套可交付的团队 |

面板工具的独立开发、zip 导入与升级已落地，见
[`plans/media-ai-team-02-panel-tools.md`](plans/media-ai-team-02-panel-tools.md) 与
[`verification/panel-tools.md`](verification/panel-tools.md)。

---

## 11. 相关文档索引

| 关注点 | 文档 |
|---|---|
| fork 分层 / 同步纪律 / 打包 | [`DEVELOPMENT.md`](DEVELOPMENT.md) |
| UI / 可视化规则 | [`DESIGN.md`](DESIGN.md) |
| 仪表盘可视化 skill | [`skills/data-dashboards/SKILL.md`](../skills/data-dashboards/SKILL.md) |
| 社媒预览可视化 skill | [`skills/social-posts/SKILL.md`](../skills/social-posts/SKILL.md) |
| 对话内页面 / 公开链接 | `server/chat-apps.ts`、`server/drivers/agents-app-tools.ts`（`show_html`/`publish_page`） |
| 数据图表工具 | `server/data/tools.ts`（`data_sql`/`data_show`/`data_export`） |
| 自定义 MCP | [`docs/custom-mcp-servers.md`](custom-mcp-servers.md) |
| bot 预设 | [`docs/presets.md`](presets.md) |
| 员工电脑（VM/VPS/物理机） | `server/container-computer.ts`、`server/vps-computer.ts`、[`docs/plans/2026-11-16-per-bot-physical-computers.md`](plans/2026-11-16-per-bot-physical-computers.md) |
| 工具候选池 / 已交付清单 | `F:\project\HCTool\TOOL-CANDIDATES.md` |
