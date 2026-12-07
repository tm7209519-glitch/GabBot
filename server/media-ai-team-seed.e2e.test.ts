// 自媒体 AI 团队种子：在真实隔离 fixture 里验证全新安装（OMB_MEDIA_TEAM_SEED=1）会
// 内置运营部 + 新媒体斗斗 + hctool-media-harvest MCP + per-bot 私有桌面；默认（不设该开关）则保持
// 「恰好一个 starter bot」的基线。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";

it("全新安装默认不种入媒体团队（基线：恰好一个 starter bot）", async () => {
  const fixture = await launchVerificationServer();
  try {
    const res = await fetch(`${fixture.info.url}/api/bots`, { signal: AbortSignal.timeout(10_000) });
    const body = (await res.json()) as { bots?: Array<{ id: string }>; sections?: string[] };
    expect(body.bots).toHaveLength(1);
    expect(body.sections ?? []).toEqual([]);
  } finally {
    await fixture.close();
  }
}, 120_000);

it("OMB_MEDIA_TEAM_SEED=1 时内置运营部 + 新媒体斗斗 + media-harvest + per-bot 桌面", async () => {
  const fixture = await launchVerificationServer({ ...process.env, OMB_MEDIA_TEAM_SEED: "1" });
  try {
    const res = await fetch(`${fixture.info.url}/api/bots`, { signal: AbortSignal.timeout(10_000) });
    const body = (await res.json()) as {
      bots?: Array<{ id: string; name: string; section?: string; computer?: string; mcpServers?: string[] }>;
      sections?: string[];
    };
    const bots = body.bots ?? [];

    // 1 个 starter（MausBot / Fixture Starter）+ 1 个新媒体斗斗。
    // 注意：fixture 会把 seeded[0] 重命名为 Fixture Starter，而斗斗因 unshift 排在前，
    // 所以按「section + computer」识别斗斗，而不是按名字。
    expect(bots).toHaveLength(2);
    const doudou = bots.find((bot) => bot.section === "运营部" && bot.computer === "vm")!;
    expect(doudou).toBeTruthy();
    expect(doudou.mcpServers).toEqual(["hctool-media-harvest"]);
    expect(body.sections).toContain("运营部");

    // config.json 里已注册 media-harvest 且 localVm 为 per-bot。
    const cfgPath = join(fixture.info.dataDir, "config.json");
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as {
      mcpServers?: Record<string, unknown>;
      localVm?: { mode?: string };
    };
    expect(cfg.mcpServers?.["hctool-media-harvest"]).toMatchObject({ command: "python", enabled: true });
    expect(cfg.localVm?.mode).toBe("per-bot");
  } finally {
    await fixture.close();
  }
}, 120_000);
