# 自媒体 AI 团队 · 右侧面板工具（Panel Tool）架构设计

> 分支 `feat/media-ai-team` 的架构设计文档。回答一个问题：**怎么把「线索采集」这类工具做成斗斗右侧侧边栏的一个 tab，同时保持：① 只对特定助手可见；② 一个助手可有多个；③ 有管理界面可注册/开启；④ 能力字典让助手彼此知道能力；⑤ 与主应用解耦、可独立开发、可打包导入。**
>
> 状态：设计定稿，待实现。改动面涉及前端（bot panel tab 渲染）+ 后端（注册表 + bot 字段 + API），需要一次有边界的核心改动，落在 `DEVELOPMENT.md` 的 L2（新增独立文件）为主，少数 L3（动态 tab 渲染接入点）。

---

## 0. 一句话

**Panel Tool（面板工具）= 一个可独立开发、可打包导入、可按 bot 注册的可视化能力包。** 它同时带三样东西：

- 一个 **React 入口**（渲染成 bot panel 右侧的一个 tab）；
- 一份 **能力声明**（capabilities，进"能力字典"，让所有助手知道谁有这个能力）；
- 一份 **可选的 Skill / MCP 声明**（教 bot 何时用这个 tab、tab 背后依赖哪些工具）。

复用项目里已经成熟的 **Skill 导入/注册范式**（`manifest.json` + `installSkill` + `assignedSkills` + `enabled`），而不是另造一套。Panel Tool 与 Skill 的唯一本质区别：Skill 是"教 bot 怎么做"（纯文本指令），Panel Tool 是"给 bot 一个可视化操作界面"（React 组件）。

---

## 1. 目标与非目标

### 要做的

1. 斗斗的 bot panel 右侧多一个 **「线索采集」tab**，排在 `屏幕`/`例行任务`/`手机` 之前，只有斗斗有。
2. 一个助手可以有 **多个** 面板工具 tab。
3. 一个 **管理界面**：内置好一批面板工具，给某些助手开启/关闭；开启后该助手就拥有这个能力（并明确知道自己拥有）。
4. 一个 **能力字典**：所有助手知道「同事有哪些能力」，没这个能力的助手遇到相关需求时，能找有能力的同事求助。
5. **解耦 + 独立开发 + 打包导入**：能在独立环境开发一个面板工具 → 打包成工具包 → 导入本应用 → 管理界面注册给某助手 → 该助手拥有这个 tab。

### 不做的（避免走偏）

- 不把面板工具的**业务逻辑**写进主应用核心；主应用只提供「注册 + 渲染 + 按 bot 开启」的框架。
- 不做跨应用热更新（导入后的运行期热替换），第一版是「导入 → 重启/刷新 → 生效」。
- 不改现有 `details`/`library`/`computer` 三个内置 tab 的语义，只在其旁边**增量**插入动态 tab。

---

## 2. 核心概念与命名

| 名词 | 含义 | 载体 |
|---|---|---|
| **Panel Tool** | 一个可注册的可视化能力包 | `manifest.json` + `panel.tsx` + 可选 `SKILL.md` + 可选 MCP 声明 |
| **Capability（能力）** | Panel Tool 声明它提供什么能力（如 `content-harvest`、`lead-mining`） | `manifest.capabilities` |
| **能力字典（Capability Registry）** | 「哪个 bot 拥有哪些能力」的全局索引，助手通过一个工具查询 | 服务端从 bot 的已注册 Panel Tool 派生 |
| **工具包（Tool Package）** | 一个 Panel Tool 的独立构建产物（manifest + 一个前端 bundle） | 一个目录，可 zip 导入 |

命名：面板工具 id 用小写 kebab（`lead-harvest`），与 skill id / MCP name 约定一致。

---

## 3. 架构分层（三层 + 两个注册点）

```
┌───────────────────────────────────────────────────────────────┐
│ 主应用（OpenMausBot）                                          │
│                                                               │
│  · bot panel 右侧 tab 渲染框架（动态 tab 接入点）                │
│  · Panel Tool 注册表（类似 mcpServers / skills 的持久化）        │
│  · 管理界面（注册 / 按 bot 开启 / 关闭）                         │
│  · 能力字典查询工具（list_capabilities）                        │
└───────────────┬───────────────────────────────┬───────────────┘
                │ 注册（import）                 │ 渲染（import()）
                ▼                               ▼
┌───────────────────────────────┐   ┌─────────────────────────────┐
│ Panel Tool 注册表             │   │ Panel Tool 前端组件           │
│ ~/.openmausbot/panel-tools/   │   │ panel.tsx（独立 ESM bundle）  │
│  <id>/manifest.json           │   │ 只在开启给某 bot 时才 import   │
│  <id>/panel.js                │   └─────────────────────────────┘
└───────────────────────────────┘
                │ 依赖（可选）
                ▼
        ┌───────────────────────┐
        │ MCP 工具（复用现有）    │   tab 背后调用 media-harvest 等
        └───────────────────────┘
```

要点：

- **主应用不拥有 Panel Tool 的业务逻辑**，只拥有「注册表 + 渲染槽位 + 管理 + 能力字典」这套框架。
- **Panel Tool 的 React 代码独立打包**，主应用通过 `import()` 动态加载，实现解耦与独立升级。
- **依赖的 MCP** 沿用现有 `mcpServers` 机制，Panel Tool 只声明它需要哪些 MCP，不重复实现。

---

## 4. 数据模型（后端）

### 4.1 Panel Tool 注册表（服务端持久化）

新增文件 `~/.openmausbot/panel-tools.json`，结构与 `config.mcpServers` 平行：

```jsonc
{
  "lead-harvest": {
    "id": "lead-harvest",
    "name": "线索采集",
    "version": "1.0.0",
    "description": "按关键词/平台采集内容、检索内容库、做选题与榜单分析。",
    "capabilities": ["content-harvest", "lead-mining"],
    "entry": "panel.js",            // 前端 bundle 文件名（相对工具目录）
    "mcpServers": ["hctool-media-harvest"],  // 依赖的 MCP（复用现有）
    "defaultEnabled": false,        // 导入后默认关闭，需手动开启给某 bot
    "importedAt": "…",
    "source": "package:lead-harvest@1.0.0"
  }
}
```

- 服务端 `server/panel-tools.ts`（新增）负责：读/写注册表、校验 manifest、扫描工具目录、按 bot 解析开启列表。
- 校验沿用 skill 的安全规则：id 匹配目录名、version 三段式、capabilities 非空、entry 文件名安全、mcpServers 必须是已注册的 MCP 名。

### 4.2 bot 记录新增字段

`BotRecord` / `WireBot` 增加：

```ts
/** 该 bot 开启的面板工具 id 列表（按 tab 顺序）。 */
panelTools?: string[];
```

- 与 `mcpServers`（bot 选哪些 MCP）、`assignedSkills`（bot 分到哪些 skill）语义一致：**「bot 开启了哪些 Panel Tool」**。
- wire 层需透传（`request-auth.ts` 的 `BOT_PROFILE_SETTINGS` 加 `panelTools`，`EDITOR_BOT_PATCH_FIELDS` 同理）。
- 这是「只对特定助手可见」的落点：tab 渲染时只渲染 `bot.panelTools` 里的 id。

### 4.3 能力字典（派生，不单独存）

能力字典不是独立存储，而是从「bot 的 `panelTools` + Panel Tool 的 `capabilities`」**实时派生**：

```
bot A panelTools=[lead-harvest]  →  A 拥有 capabilities { content-harvest, lead-mining }
bot B panelTools=[]              →  B 无能力
```

助手通过新工具查询（见 §6）。

---

## 5. 前端渲染（解耦的关键）

### 5.1 现状

`src/components/bot-panel/page-registry.ts` 里 `PANEL_TABS = ["details", "library", "computer"]` 硬编码；`PanelShell.tsx` 用 `PANEL_TABS.map()` 渲染，`page === null` 时按 `tab === "details"|"library"|"computer"` 分别渲染 `DetailsTab`/`LibraryTab`/`ComputerTab`。

### 5.2 改造（最小侵入，L2 + 一个 L3 接入点）

1. **新增** `src/panel-tools/registry.tsx`：定义 `PanelToolEntry` 契约、`loadPanelTool(id)`（动态 `import()`）、`PanelToolTab` 渲染组件。
2. **L3 接入点**：在 `PanelShell.tsx` 的 tab 渲染处，把动态 tab 拼到内置 tab **之后**（或按顺序插入到指定位置——见 §7 的顺序设计）：

```tsx
const dynamicTabs = (bot.panelTools ?? []).map(id => ({ id, ...panelToolMeta(id) }));
const allTabs = [...PANEL_TABS, ...dynamicTabs];   // 或按 order 插入
```

3. **tab body 渲染**：`tab` 是动态 id 时，用 `<PanelToolTab id={tab} bot={bot} />` 懒加载渲染 `panel.tsx` 导出的组件。

### 5.3 动态加载与 React 实例共享（关键决策）

Panel Tool 是独立构建的 ESM bundle，必须和主应用共享同一个 React 实例，否则 hooks 会崩。方案：

- **约定 bundle 为 ESM**，把 `react`、`react-dom`、`lucide-react`、主应用现有组件标记为 **external**；
- 主应用在 `window.__OMB_RUNTIME__` 暴露这些运行时；
- Panel Tool 的 `panel.tsx` 默认导出 `(props) => JSX`，`props` 里带 `bot`、`api`（主应用的 fetch 封装）、`t`（i18n）。

```tsx
// panel.tsx（Panel Tool 作者写的入口）
export default function Panel({ bot, api, t }) {
  return <LeadHarvestView bot={bot} api={api} />;
}
```

### 5.4 组件可用能力（给 Panel Tool 作者的契约）

`PanelToolProps`：

```ts
interface PanelToolProps {
  bot: Bot;                 // 当前助手
  api: typeof api;          // 主应用 api 封装（打 /api）
  t: (key, params?) => string;
  dispatch: Dispatch;       // 可选，主应用 store dispatch
  showHtml: (html, opts) => Promise<{ app_id }>;  // 复用 show_html 可视化
}
```

这样 Panel Tool 既可以在 tab 内自己做交互，也可以复用主应用的 `show_html`/`publish_page` 可视化能力（呼应纲领 §7）。

---

## 6. 能力字典与助手感知

### 6.1 新工具 `list_capabilities`

在 `server/drivers/agents-catalog.ts` 增加一个只读工具：

```
list_capabilities
  列出每个可见 bot（含自己）拥有的能力（capabilities），以及背后对应的面板工具。
  无参调用返回：
  [ { botId, botName, capabilities: ["content-harvest"], panelTools: ["lead-harvest"] }, ... ]
```

- 只读、不启动任何 turn、不暴露对话历史，和 `list_bots` 同级。
- 让**所有助手**都知道「同事有哪些能力」，满足你的第 3 点「没注册的助手可以找有能力的同事求助」。

### 6.2 助手知道自己拥有什么

bot 的系统提示词里注入一段「你的面板工具能力」：

```
You have these panel tools: 线索采集（lead-harvest）— 按关键词/平台采集内容、检索内容库、做选题与榜单分析。
The bot panel shows them as tabs on your right. Use them when the person asks you to work inside a panel.
```

- 在 `server/system-prompt.ts` / `skillsSystemPrompt` 同级注入，来源是 `bot.panelTools` 解析出的清单。
- 这样开启某个 Panel Tool 后，助手**明确知道自己多了这个能力**。

### 6.3 求助路径（复用现有 coordinate_bots）

没能力的助手遇到需求时，用**现有的 `coordinate_bots`** 找有能力同事求助。`list_capabilities` 提供"谁有能力"的事实，`coordinate_bots` 提供"把活派过去"的动作。两者结合即可，不需要新造派发机制。

---

## 7. 管理界面

在 **Settings → Features**（或独立的 `Settings → Panel tools`）增加一个「面板工具」页：

| 区域 | 内容 |
|---|---|
| 已导入工具 | 列出 `panel-tools.json` 里的工具：名称、版本、能力、依赖 MCP、状态 |
| 按 bot 开启 | 每个 bot 一行，勾选它拥有哪些 Panel Tool（写入 `bot.panelTools`） |
| 导入工具包 | 上传 `.zip`（含 manifest + panel.js），或从目录导入 |
| 移除 | 移除未使用的工具包 |

- 复用现有 Settings 的 `SettingsGroup`/`SettingRow`/`Switch` 组件（`src/components/SettingsPrimitives.tsx`、`bot-panel/rows.tsx`）。
- 权限：仅 owner/admin 可改注册表与 bot 开启列表（与 MCP/skill 一致）。

### tab 顺序（你的明确要求）

你要「线索采集」排在 `屏幕`/`例行任务`/`手机` 前面。这需要一个**顺序**字段。设计：

- Panel Tool manifest 增加 `position: "before-computer"`（或通用 `order`），支持把 tab 插到内置 tab 的指定相对位置。
- 第一版支持 `"before-computer"`（插在 computer tab 前），满足斗斗需求；后续扩展通用 order 机制。

```ts
// manifest.json 里
"position": "before-computer"
```

---

## 8. 独立开发环境 + 工具包打包 + 导入

### 8.1 目录约定

```
panel-tools/                      # 独立开发仓库（可在主应用之外）
  lead-harvest/
    manifest.json                 # 元数据 + 能力 + 依赖 + 位置
    panel.tsx                     # 前端入口（默认导出组件）
    SKILL.md                      # 可选：教 bot 何时用这个 tab
    package.json                  # 独立依赖（react 等为 peer/external）
    vite.config.ts                # 独立打包（lib 模式，external react）
```

### 8.2 打包

- 用 Vite `build.lib` 模式，把 `panel.tsx` 打成 `panel.js`（ESM），`react`/`react-dom`/`lucide-react`/主应用运行时标为 external。
- 产物 = `manifest.json` + `panel.js`（+ 可选静态资源）= 一个 `.zip` 工具包。

### 8.3 导入

- 管理界面「导入工具包」上传 zip → 解压到 `~/.openmausbot/panel-tools/<id>/` → 校验 manifest → 写入注册表（默认 disabled）。
- 导入后**刷新页面**（或重启）生效；开启给某 bot 后，该 bot panel 立即多出 tab。

### 8.4 升级

- 覆盖同 id 目录 + 更新注册表 version。旧 tab 被新 bundle 替换，无需改主应用代码。
- 满足「单独对某些 tab 工具升级迭代」。

---

## 9. 与现有机制的关系（务必复用，不重复造）

| 现有机制 | 在本设计里的角色 |
|---|---|
| **Skill 系统**（`manifest.json`+`SKILL.md`+`installSkill`+`assignedSkills`） | 范式来源：Panel Tool 的 manifest 校验、按 bot 分配、导入流程照搬这套 |
| **MCP**（`config.mcpServers` + `bot.mcpServers`） | Panel Tool 依赖的底层工具，直接复用，不重新实现 |
| **assignedSkills / panelTools** | 同一个「按 bot 开启能力」的思想，Panel Tool 是可视化版本 |
| **list_bots / coordinate_bots** | 能力字典查询 + 求助派发，直接复用 |
| **show_html / publish_page** | Panel Tool 内部可视化，复用主应用现有能力 |
| **ProviderRegistry / sideJobs** | 工具声明 `hostCapabilities: ["model"]` 后，经宿主代理使用当前会话模型；复用预算、用量与超时，不暴露凭证 |

---

## 10. 分阶段落地（M0 → M5）

> 进度标记：**M0 已完成**、**M1 渲染已完成**、**M2 能力字典已完成**（`list_capabilities` 工具 + 系统提示注入，
> 已注入直接对话/房间 turn/预览三处）、**M3 首个真工具已落地**（`lead-harvest` 以 iframe 型面板工具嵌入
> media-harvest 自己的 Web UI，已开启给斗斗，集成进 ComputerPanel 屏幕面板）。
> **管理 UI 已完成**：Settings → 面板工具，工具为主列表 + 每工具一个「助手配置」弹窗（勾选哪些助手可用）+
> 右上角「导入工具」上传 zip（前端自研最小 unzip，无第三方依赖）。
> 保存时写 `bot.panelTools` 并回写 store，后端 `panelToolsSystemPrompt` 据此自动更新助手系统记忆。
> **M4 已完成**：`scripts/media-team/panel-tool-template/` 是可复制的独立开发环境，`create-panel-tool.ts`
> 生成新工具，`build-panel-tool.ts` 产出 zip；安装器原子升级，ESM 资源经 `/api/panel-tools/:id/assets/*`
> 加载，React 共享 `/panel-tools/runtime.js`，`codeHash` 驱动升级刷新。开发与验证详见
> [`../verification/panel-tools.md`](../verification/panel-tools.md)。
> **M5 模型宿主能力已完成**：React 工具通过 `model.generate()` 调用，iframe 工具通过受限 `postMessage` 桥调用；
> 服务端校验工具声明、bot 分配和调用者权限，使用当前会话模型并纳入预算/用量。GEOFlow 示例见开发手册。

| 阶段 | 目标 | 验收 |
|---|---|---|
| **M0 框架** ✅ | 后端注册表 + bot 字段 + wire 透传 + 空的管理接口 | 能导入/列出/移除一个空工具包，能写 `bot.panelTools` |
| **M1 渲染** ✅ | 动态 tab + `import()` 懒加载 + React 实例共享 | 开启给斗斗后，右侧出现「线索采集」tab，能渲染一个占位组件 |
| **M2 能力字典** 🔨 | `list_capabilities` 工具 + 系统提示注入 | 斗斗知道自己有线索采集能力；别的助手能查到斗斗有能力 |
| **M3 真工具** ✅ | 把 media-harvest 的检索/榜单/词云/导出界面做成 `lead-harvest` Panel Tool，接 MCP | 斗斗的「线索采集」tab 能真实采集/检索/看板 |
| **M4 独立开发 + 打包** ✅ | 独立 dev 环境 + zip 导入 + 升级 | 在 panel-tools/ 独立开发一个工具，打包导入，开启给某助手，tab 生效 |
| **M5 模型宿主能力** ✅ | 当前 bot 模型代理 + React/iframe 两种 SDK | 声明模型能力的工具可生成文本；未声明、未分配、跨源请求均被拒绝；调用有用量记录 |

---

## 11. 相关代码/文档索引

| 关注点 | 位置 |
|---|---|
| bot panel tab 现状 | `src/components/bot-panel/page-registry.ts`（`PANEL_TABS`）、`PanelShell.tsx`（tab 渲染） |
| bot panel 页面 | `src/components/bot-panel/pages.tsx`（`PageBody` switch）、`ComputerTab.tsx` |
| Settings 组件 | `src/components/SettingsPrimitives.tsx`、`src/components/bot-panel/rows.tsx` |
| bot 字段 / wire | `packages/phone-protocol/src/wire.ts`（`WireBot`）、`server/routes/bot-patch.ts` |
| bot 创建 / patch 校验 | `server/routes/bots-create.ts`、`server/request-auth.ts`（`BOT_PROFILE_SETTINGS`） |
| Skill 范式（照抄） | `server/skills.ts`、`server/skill-library.ts`、`server/routes/bot-skills.ts` |
| MCP 范式（复用） | `server/mcp-registry.ts`、`server/routes/mcp-servers.ts` |
| 能力字典工具接入 | `server/drivers/agents-catalog.ts`（`list_bots` 同级） |
| 助手感知注入 | `server/system-prompt.ts`、`server/skills.ts`（`skillsSystemPrompt`） |
| 可视化复用 | `server/chat-apps.ts`（`show_html`）、`server/drivers/agents-app-tools.ts` |
