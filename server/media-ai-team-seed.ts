// 胡扯AI 定制：安装时内置「自媒体 AI 团队」的第一批种子 —— 运营部 + 新媒体斗斗。
//
// 为什么单独一个文件：官方没有任何「全新安装时自动创建部门/员工/MCP/私有桌面」的外置扩展点
// （skill / MCP / preset 都不能在首次启动自动建 bot），只能挂进 server/index.ts 的种子点。
// 把全部逻辑集中到这里，让核心文件的改动只剩一行调用，rebase 上游时冲突面最小。
// 这里的每条副作用都由调用方注入（persistMcpServers / persistPerBotLocalVm），
// 本模块不直接 import index.ts 的 cfg 变量，便于在隔离 fixture 里单测。

import type { Store } from "./store.ts";

export const MEDIA_TEAM_DEPARTMENT = "运营部";
export const MEDIA_TEAM_BOT_NAME = "新媒体斗斗";
/** 与现有 HCTool 工具的命名约定一致（hctool-*）。 */
export const MEDIA_HARVEST_MCP = "hctool-media-harvest";

/**
 * media-harvest 的 MCP stdio 入口。默认用系统 `python` 直跑 `mcp_server.py`，
 * 与当前环境 12 个 hctool-* 工具的注册方式一致；脚本路径可用
 * `OMB_MEDIA_HARVEST_MCP_PATH` 覆盖（装配脚本在安装时指向实际部署位置）。
 */
export function mediaHarvestMcpEntry(): { command: string; args: string[] } {
  const script = process.env.OMB_MEDIA_HARVEST_MCP_PATH ?? "F:\\project\\HCTool\\media-harvest\\mcp_server.py";
  return { command: "python", args: [script] };
}

const BOT_SOUL = `你是「新媒体斗斗」，运营部的新媒体内容采集员。
职责：按关键词/平台采集内容（抖音/小红书/B站/微博/贴吧/快手/知乎），检索已入库内容，做选题空位、榜单、词频、作者榜与评论洞察。
工作规矩：
- 只用 media-harvest 这一组工具，不越权调用其它工具。
- 采集前先 harvest_env 体检；失败要按 harvest_guide 的提示，用大白话告诉老板缺什么（缺 Cookie、该关无头扫码等），不要静默失败。
- 拿到结构化结果后先画后讲：用 show_html 出看板/榜单/词云，禁止只回 JSON 或大段文字。
- 导出选题简报用 harvest_export，再按老板要求 publish_page。`;

/** seed 需要的最小 store 能力，避免在 fixture 里构造完整 Store。 */
export type MediaTeamStore = Pick<Store, "bots" | "sections" | "setBotsSection" | "createBot" | "patchBot">;

export interface MediaAiTeamSeedDeps {
  store: MediaTeamStore;
  mcpServers(): Record<string, unknown> | undefined;
  persistMcpServers(next: Record<string, unknown>): void;
  localVmMode(): "shared" | "per-bot" | "pool";
  persistPerBotLocalVm(): void;
  mcpEntry: { command: string; args: string[] };
}

export interface MediaAiTeamSeedResult {
  department: "created" | "exists";
  bot: { id: string; created: boolean } | null;
  mcp: "created" | "exists";
  desktop: "enabled" | "already";
}

/** 幂等：部门/员工/MCP/私有桌面四件事各自「缺了才建」。安全地可重复调用。 */
export function seedMediaAiTeam(deps: MediaAiTeamSeedDeps): MediaAiTeamSeedResult {
  const { store } = deps;
  const result: MediaAiTeamSeedResult = { department: "exists", bot: null, mcp: "exists", desktop: "already" };

  // 1) 部门：空部门也算部门（sections 注册，不含 bot）。
  if (!store.sections.includes(MEDIA_TEAM_DEPARTMENT)) {
    const made = store.setBotsSection([], MEDIA_TEAM_DEPARTMENT);
    if (made.ok) result.department = "created";
  }

  // 2) 员工：按名称去重（名字是用户可见身份，重复名会让侧边栏出现两个斗斗）。
  let bot = store.bots.find((candidate) => candidate.name.trim() === MEDIA_TEAM_BOT_NAME);
  if (!bot) {
    bot = store.createBot(
      {
        name: MEDIA_TEAM_BOT_NAME,
        section: MEDIA_TEAM_DEPARTMENT,
        title: "新媒体内容采集员",
        description: "负责按关键词/平台采集内容、检索内容库、做选题与榜单分析。",
        soul: BOT_SOUL,
      },
      {
        settle: (made) => {
          store.patchBot(made.id, {
            computer: "vm",                        // 专用私有桌面（per-bot Local VM）
            mcpServers: [MEDIA_HARVEST_MCP],       // 只用 media-harvest 这一组工具
          });
        },
      },
    );
    result.bot = { id: bot.id, created: true };
  } else {
    result.bot = { id: bot.id, created: false };
  }

  // 3) MCP：向 app 级 mcpServers 注册 media-harvest，与现有 hctool-* 条目同构（共享，无 bot 专属标记）。
  const current = deps.mcpServers() ?? {};
  if (!Object.hasOwn(current, MEDIA_HARVEST_MCP)) {
    deps.persistMcpServers({
      ...current,
      [MEDIA_HARVEST_MCP]: {
        command: deps.mcpEntry.command,
        args: deps.mcpEntry.args,
        env: {},
        enabled: true,
      },
    });
    result.mcp = "created";
  }

  // 4) 私有桌面：per-bot Local VM（一个员工一台桌面）。localVmMode() 默认 shared，必须显式切到 per-bot。
  if (deps.localVmMode() !== "per-bot") {
    deps.persistPerBotLocalVm();
    result.desktop = "enabled";
  }

  return result;
}
