import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { Store } from "./store.ts";
import {
  MEDIA_HARVEST_MCP,
  MEDIA_TEAM_BOT_NAME,
  MEDIA_TEAM_DEPARTMENT,
  seedMediaAiTeam,
  type MediaAiTeamSeedDeps,
} from "./media-ai-team-seed.ts";

const selection = (): ModelSelection => ({ instanceId: "claude", model: "claude-sonnet-5" });

function makeDeps(store: Store) {
  const state: {
    mcp: Record<string, unknown>;
    localVmMode: "shared" | "per-bot" | "pool";
    persistedMcp: Record<string, unknown> | null;
    persistedVm: boolean;
  } = { mcp: {}, localVmMode: "shared", persistedMcp: null, persistedVm: false };

  const deps: MediaAiTeamSeedDeps = {
    store,
    mcpServers: () => state.mcp,
    persistMcpServers: (next) => { state.persistedMcp = next; state.mcp = next; },
    localVmMode: () => state.localVmMode,
    persistPerBotLocalVm: () => { state.persistedVm = true; state.localVmMode = "per-bot"; },
    mcpEntry: { command: "python", args: ["F:\\project\\HCTool\\media-harvest\\mcp_server.py"] },
  };
  return { state, deps };
}

describe("自媒体 AI 团队种子", () => {
  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  it("全新安装：创建运营部 + 新媒体斗斗 + media-harvest MCP + per-bot 私有桌面", () => {
    const store = new Store(selection);
    const { state, deps } = makeDeps(store);

    const result = seedMediaAiTeam(deps);

    expect(result.department).toBe("created");
    expect(result.bot?.created).toBe(true);
    expect(result.mcp).toBe("created");
    expect(result.desktop).toBe("enabled");

    expect(store.sections).toContain(MEDIA_TEAM_DEPARTMENT);

    const bot = store.bots.find((b) => b.name === MEDIA_TEAM_BOT_NAME)!;
    expect(bot).toBeTruthy();
    expect(bot.section).toBe(MEDIA_TEAM_DEPARTMENT);
    expect(bot.computer).toBe("vm");
    expect(bot.mcpServers).toEqual([MEDIA_HARVEST_MCP]);

    expect(state.mcp[MEDIA_HARVEST_MCP]).toMatchObject({
      command: "python",
      enabled: true,
    });
    expect((state.mcp[MEDIA_HARVEST_MCP] as { args: string[] }).args).toContain("F:\\project\\HCTool\\media-harvest\\mcp_server.py");
    expect(state.localVmMode).toBe("per-bot");
  });

  it("幂等：重复调用不产生第二个斗斗、不重复注册 MCP", () => {
    const store = new Store(selection);
    const { deps } = makeDeps(store);

    seedMediaAiTeam(deps);
    const second = seedMediaAiTeam(deps);

    expect(second.department).toBe("exists");
    expect(second.bot?.created).toBe(false);
    expect(second.mcp).toBe("exists");
    expect(second.desktop).toBe("already");
    expect(store.bots.filter((b) => b.name === MEDIA_TEAM_BOT_NAME)).toHaveLength(1);
    expect(Object.keys(deps.mcpServers()!)).toHaveLength(1);
  });

  it("已有同名员工时：归并到已有 bot，不覆盖其现有归属", () => {
    const store = new Store(selection);
    const { deps } = makeDeps(store);

    // 先造一个同名 bot（例如老用户自己建的），再跑 seed
    const existing = store.createBot({ name: MEDIA_TEAM_BOT_NAME });
    const result = seedMediaAiTeam(deps);

    expect(result.bot?.created).toBe(false);
    expect(result.bot?.id).toBe(existing.id);
    expect(store.bots.filter((b) => b.name === MEDIA_TEAM_BOT_NAME)).toHaveLength(1);
  });
});
