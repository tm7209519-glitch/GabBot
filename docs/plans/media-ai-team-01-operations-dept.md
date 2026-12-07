# 自媒体 AI 团队 · 第一期：运营部 + 新媒体斗斗

> 分支 `feat/media-ai-team` 的落地规划，从 [`media-ai-team.md`](../media-ai-team.md) 纲领的第一期具体化。
> 本文档回答三件事：**安装时内置什么团队、怎么内置、斗斗的私有桌面和工具怎么落地**。
> 状态：规划定稿，待执行（改核心 seed 前先跑隔离 fixture 验证，见 [`verification/README.md`](../verification/README.md)）。

---

## 1. 本期目标

安装后（全新安装）直接得到：

1. 一个内置部门：**运营部**。
2. 一个内置员工：**新媒体斗斗**（归属运营部）。
3. 斗斗有**专用私有桌面**，自媒体内容采集工具 `media-harvest` 装进这个桌面，并作为斗斗的 MCP 能力。

三者共同满足 [`media-ai-team.md`](../media-ai-team.md) 的三条铁律：工具不进主控台仓库、员工有专属运行环境、工作全程可视化。

---

## 2. 团队结构（本期）

| 对象 | 名称 | 说明 |
|---|---|---|
| 部门 | 运营部 | 内置部门，安装时创建，后续员工都归它 |
| 员工 | 新媒体斗斗 | 内置 bot，岗位 = 内容采集 / 选题，工具 = `media-harvest`，桌面 = per-bot Local VM |

斗斗人设（`soul` / standing instructions）要点：

- 它是「新媒体内容采集员」，负责按关键词/平台采集内容、检索内容库、做选题/榜单/词频分析。
- 只用 `media-harvest` 这一组工具，不越权碰别的工具。
- 拿到结构化结果后**先画后讲**：用 `show_html` 出仪表盘/榜单/词云，禁止只回 JSON。
- 采集前先 `harvest_env` 体检，失败要按 `harvest_guide` 的提示解释给老板（缺 Cookie、该关无头扫码等），而不是静默失败。

---

## 3. 「安装时内置」的实现方案

### 3.1 结论：必须有一次最小核心改动（L3）

「安装时内置」的本质是「在全新安装的种子阶段自动创建部门 + 员工 + 注册 MCP + 指定桌面」。项目的种子入口只有一个：

- `server/index.ts` 启动段，约 L2841：
  ```ts
  moveFreeze.hold(() => { if (!CLOUD_TEAM) ensureDefaultBot(store, { dataDir: DATA_DIR }); }, () => {});
  ```

官方没有「安装时自动建部门/员工」的外置机制（skill / MCP / preset 都不能在首次启动时自动创建 bot），所以本期需要**一次** L3 核心改动：在上述种子点后追加一行调用。其余逻辑全部放进**新增独立文件**（L2），把核心改动面压到「一行 + 一行注释」。

### 3.2 代码落点

| 文件 | 层 | 改动 |
|---|---|---|
| `server/media-ai-team-seed.ts` | **L2 新增** | 导出 `seedMediaAiTeam(store, cfg, dataDir)`，全部内置逻辑 |
| `server/index.ts` | **L3 最小** | 种子点追加一行调用 + 「胡扯AI 定制」注释 |

按 [`DEVELOPMENT.md`](../DEVELOPMENT.md) §6 纪律，核心改动必须加注释写明「改了什么 + 为什么」，因为它是插入官方代码的异质，rebase 冲突时靠注释判断归属。

### 3.3 seed 时机与幂等

- **只在全新安装执行**：在 `ensureDefaultBot` 之前先捕获 `const freshInstall = store.needsSeed()`（此时 `store.bots.length === 0`），`ensureDefaultBot` 之后再判断 `freshInstall && !CLOUD_TEAM` 才 seed。
  - 保证：全新安装 → 有运营部 + 斗斗；老用户升级（已有 bot）→ 不会被动塞入部门和员工。
- **幂等**：`freshInstall` 天然只在首次为真（第二次启动 bots 已非空）。再叠加「已存在同名部门/员工则跳过」的防御判断，双保险。
- **仅桌面安装，不碰 Team Cloud**：`!CLOUD_TEAM` 约束与 `ensureDefaultBot` 一致。

### 3.4 seed 逻辑骨架（`seedMediaAiTeam`）

```ts
export function seedMediaAiTeam(store: Pick<Store, "bots" | "setBotsSection" | "createBot" | "patchBot">, cfg: AppConfig, dataDir: string): void {
  const DEPT = "运营部";
  const BOT_NAME = "新媒体斗斗";
  const MCP_NAME = "media-harvest";

  // 1) 部门：已存在则跳过，否则创建空部门
  if (!store.sections.includes(DEPT)) store.setBotsSection([], DEPT);

  // 2) 员工：已存在则跳过，否则创建并归入运营部
  if (!store.bots.some((b) => b.name.trim() === BOT_NAME)) {
    const bot = store.createBot({
      name: BOT_NAME,
      section: DEPT,
      title: "新媒体内容采集员",
      description: "负责按关键词/平台采集内容、检索内容库、做选题与榜单分析。",
      soul: SOUL_TEXT,           // 见 §2 人设要点
      color: /* 斗斗专属色，非默认 chrome/silver */,
    }, {
      settle: (made) => store.patchBot(made.id, {
        computer: "vm",                       // 专用私有桌面（per-bot Local VM）
        mcpServers: [MCP_NAME],               // 只用 media-harvest 这一组工具
      }),
    });
  }

  // 3) MCP server + 私有桌面配置：写 config（见 §4、§5）
  registerMediaHarvestMcp(cfg, dataDir);      // 向 config.mcpServers 写入 stdio 条目
  enablePerBotLocalVm(cfg);                   // localVm.mode = "per-bot"
}
```

> 说明：`store.sections` / `store.setBotsSection` / `store.createBot({ section })` / `store.patchBot` 均为现有 API（见 `server/store.ts` `setBotsSection`、`createBot`、`patchBot`；`routes/sidebar-sections.ts` 的 POST 也是走 `setBotsSection`）。`computer: "vm"` 与 `mcpServers` 是 bot 现有字段（见 `server/routes/bots-create.ts` 与 `server/new-bot-defaults.ts` 的 `computer`、`mcpServers`）。

---

## 4. 斗斗的专用私有桌面

### 4.1 方案：per-bot Local VM

本项目里「桌面」= Local VM desktop（`computer: "vm"`）。「专用/私有」= per-bot 模式，一个 bot 一台独立桌面容器：

- 目标计算在 `server/container-computer.ts`：
  ```ts
  export function perBotLocalVmTarget(botId: string): LocalVmTarget {
    const digest = createHash("sha256").update(botId).digest("hex");
    const short = digest.slice(0, 16);
    return { key: `bot:${digest}`, containerName: `${CONTAINER}-${short}`,
             workspaceDir: join(DATA_DIR, "vm-homes", short), viewerPort: null, label: digest };
  }
  ```
- 目标选择在 `server/index.ts`：
  ```ts
  function localVmTargetForBot(botId: string): LocalVmTarget {
    return localVmMode(cfg) === "per-bot" ? perBotLocalVmTarget(botId) : SHARED_LOCAL_VM_TARGET;
  }
  ```
- 因此**必须把 `localVm.mode` 设为 `"per-bot"`**，否则所有 bot 共用一个 shared 桌面，不满足「专用」。

### 4.2 配置

```jsonc
// ~/.openmausbot/config.json
{
  "localVm": { "mode": "per-bot" }   // 默认 maxInstances=2，可后续按员工数调整
}
```

- schema 见 `server/local-vm-settings.ts`：`mode ∈ shared|per-bot|pool`，默认 `shared`；`maxInstances` 默认 2、上限 8。
- 副作用：per-bot 模式是所有 bot 各自一台桌面。本期只有斗斗一个员工，正好一台；后续每新增一个员工，就会各占一台桌面，符合「每个员工自己的电脑」产品定位，但要注意 `maxInstances` 上限。

### 4.3 桌面生命周期与可视化

- 桌面由斗斗的 Computer 面板 / 首个 computer 工具调用按需 provision（`containerComputerAction("run"/"start")`），复用现有 Local VM 全套：隔离、截图、VNC 实时视图、idle 回收。
- 斗斗干活时，老板可在其 Computer 面板看到桌面实时屏幕（`viewer_url`），满足「工作可视化」第一层。
- 前置依赖：宿主需装 Docker 或 Podman（Windows 走 Podman），见 `containerRuntimeStatus()`；未装时桌面显示「Install a supported container runtime first」。

---

## 5. 工具安装 + MCP 挂载

### 5.1 media-harvest 现状（已核实）

- 目录：`F:\project\HCTool\media-harvest\`
- MCP stdio 入口：`mcp.cmd` → `python mcp_server.py`（newline-delimited JSON-RPC 2.0，纯标准库，14 个工具：`harvest_env` / `harvest_platforms` / `harvest_start` / `harvest_status` / `harvest_jobs` / `harvest_cancel` / `harvest_probe` / `harvest_ingest` / `content_search` / `content_detail` / `comment_search` / `harvest_analytics` / `harvest_export` / `harvest_guide`）。
- 界面：`start.cmd` → `app.py --port 8790`（HTTP + 4 屏 Web UI）。
- 主体零第三方依赖，采集子进程才用 `.venv` 里的上游依赖（MediaCrawler）。

### 5.2 关键约束（必须理解，否则方案会错）

- **Local VM 是 Linux 容器，media-harvest 是 Windows Python + 本机 Chrome 采集**。把 Windows 工具复制进 Linux 桌面是跑不起来的（容器里没有 Windows Python，采集依赖宿主 Chrome 与登录态）。
- 所以本期的正确落法：**工具进程通过 MCP stdio 从主控台（Windows host）启动**，代码留在宿主目录；「装进斗斗的私有桌面」体现在**归属关系与数据落点**，而不是把进程塞进 Linux 容器。

### 5.3 MCP 注册

向 `config.json` 的 `mcpServers` 写入 stdio 条目（工具本体不复制进本仓库）：

```jsonc
{
  "mcpServers": {
    "media-harvest": {
      "command": "cmd",
      "args": ["/c", "F:\\project\\HCTool\\media-harvest\\mcp.cmd"],
      "env": { "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1" },
      "enabled": true
    }
  }
}
```

- 命名 `media-harvest`（kebab，与工具目录一致），不与保留名冲突（`computer`/`agents`/`browser`/`data`…）。
- 等价写法二：`command: "python", args: ["F:\\project\\HCTool\\media-harvest\\mcp_server.py"]`（前提是系统 `python` 在 PATH）。`mcp_server.py` 内部已 `sys.path.insert(0, dirname(__file__))`，cwd 不强求在工具目录。
- `mcpServers` 存的是 `StoredStdioMcpServer`（见 `server/mcp-registry.ts`），写入走现有 config 保存路径；斗斗的 `mcpServers: ["media-harvest"]` 表示它只启用这一组工具（见 `server/routes/bots-create.ts` 对 `settings.mcpServers` 的校验）。

### 5.4 「装进私有桌面」的落点

| 层面 | 落地 |
|---|---|
| 归属 | 斗斗的 `mcpServers` 只挂 `media-harvest`，工具只为斗斗工作 |
| 桌面 | `computer: "vm"` + `localVm.mode: "per-bot"`，斗斗有独立桌面 workspace（`vm-homes/<short>`） |
| 数据 | media-harvest 的 `data/` 与导出产物，本期默认在工具目录；后续把采集产物/导出目录指向斗斗桌面 workspace，形成「斗斗的桌面 = 它的数据盘」 |
| 进程 | 本期从主控台 stdio 启动（Windows 工具约束），见 §5.2 |

### 5.5 演进路径（后续）

当 media-harvest 需要「真隔离/真在桌面里跑」时：

1. 工具容器化（Linux 镜像 + 上游采集依赖），随 `perBotLocalVmTarget` 的 workspace 一起进桌面；
2. 或按 [`2026-11-16-per-bot-physical-computers.md`](../plans/2026-11-16-per-bot-physical-computers.md) §4.2 的 `ssh stdio` 形态，把工具放到每员工的物理机/VPS 上，MCP 命令换成 `ssh … mcp.cmd`。

这两种都属于「改 MCP 条目的 `command`，主控台其余零改动」，与纲领 §3 一致。

---

## 6. 可视化落地（呼应纲领 §7）

| 层 | 手段 | 用途 |
|---|---|---|
| 桌面实时屏幕 | Local VM viewer（`computer: "vm"`） | 老板看斗斗「在桌面上干活」的过程 |
| 对话内卡片 | `show_html` + 复用 `data-dashboards` skill | 内容榜单、词云、平台对比、作者榜 |
| 成品链接 | `publish_page` | 导出选题简报（`harvest_export` 出 Markdown/HTML）发给老板/客户 |

斗斗的岗位 skill（`skills/media-harvester/`，后续 L2 新增）负责教它：何时采、怎么调 MCP、结果怎么用 `show_html` 画出来。skill 只放 playbook + 可视化模板，不放工具代码。

---

## 7. 实现清单（执行顺序）

1. **L2** 新增 `server/media-ai-team-seed.ts`（部门 + 员工 + 注册逻辑，见 §3.4）。
2. **L3** 在 `server/index.ts` 种子点追加一行调用 + 「胡扯AI 定制」注释。
3. **验证**（隔离 fixture，不碰用户真实数据）：全新安装启动 → 出现运营部 + 斗斗 + `localVm.mode=per-bot` + `mcpServers.media-harvest`；斗斗 `tools/list` 能列出 14 个 media-harvest 工具；跑一次 `harvest_env` / `harvest_start`（演示语料）→ `show_html` 出看板。
4. **L2** 新增 `skills/media-harvester/`（岗位 skill + 可视化模板）。
5. **文档**：更新 [`media-ai-team.md`](../media-ai-team.md) 的员工名册，把「新媒体斗斗 → media-harvest → 运营部」标记为已规划。

---

## 8. 相关代码/文档索引

| 关注点 | 位置 |
|---|---|
| 种子入口 | `server/index.ts` L2841 `ensureDefaultBot` |
| 默认 bot / seed | `server/default-bot.ts`、`server/store.ts` `seedIfEmpty`/`needsSeed` |
| 部门注册/移动 | `server/store.ts` `setBotsSection`/`updateTeamMembers`、`server/routes/sidebar-sections.ts` |
| bot 创建字段 | `server/routes/bots-create.ts`、`server/new-bot-defaults.ts`（`computer`/`mcpServers`/`section`） |
| 私有桌面 | `server/container-computer.ts` `perBotLocalVmTarget`、`server/local-vm-settings.ts` |
| MCP 注册 | `server/mcp-registry.ts`、`server/custom-mcp-servers.md`（docs） |
| 工具 MCP | `F:\project\HCTool\media-harvest\mcp_server.py`（14 工具）、`mcp.cmd` |
| 纲领 | [`media-ai-team.md`](../media-ai-team.md) |
