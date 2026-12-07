// 自媒体 AI 团队 · 现有环境补装脚本（幂等）。
//
// 目标：把一个已经存在、非全新安装的 workspace，补齐「运营部 + 新媒体斗斗」。
// 只走 HTTP API 的正常持久化路径（POST /api/bots、POST /api/sidebar-sections），绝不手改 json。
// 前提：目标 server 是 self-hosted 的 owner-trust loopback（`pnpm dev:server` / `openmausbot serve`）。
//
// 用法（默认连本机 8799）：
//   node --experimental-strip-types scripts/media-team/install.ts
//   OMB_PORT=8799 node --experimental-strip-types scripts/media-team/install.ts
// 显式指定：
//   node --experimental-strip-types scripts/media-team/install.ts --url http://127.0.0.1:8799

const url = (() => {
  const flag = process.argv.find((arg) => arg.startsWith("--url="));
  if (flag) return flag.slice("--url=".length);
  const port = process.env.OMB_PORT ?? "8799";
  return `http://127.0.0.1:${port}`;
})();

const ORIGIN = url;
const DEPARTMENT = "运营部";
const BOT_NAME = "新媒体斗斗";
const MCP_NAME = "hctool-media-harvest";

const BOT_SOUL = `你是「新媒体斗斗」，运营部的新媒体内容采集员。
职责：按关键词/平台采集内容（抖音/小红书/B站/微博/贴吧/快手/知乎），检索已入库内容，做选题空位、榜单、词频、作者榜与评论洞察。
工作规矩：
- 只用 media-harvest 这一组工具，不越权调用其它工具。
- 采集前先 harvest_env 体检；失败要按 harvest_guide 的提示，用大白话告诉老板缺什么（缺 Cookie、该关无头扫码等），不要静默失败。
- 拿到结构化结果后先画后讲：用 show_html 出看板/榜单/词云，禁止只回 JSON 或大段文字。
- 导出选题简报用 harvest_export，再按老板要求 publish_page。`;

type BotWire = {
  id: string;
  name: string;
  section?: string;
  computer?: string;
  mcpServers?: string[];
};

async function request(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const response = await fetch(`${url}${path}`, {
    ...init,
    headers: { ...(init?.body ? { "content-type": "application/json" } : {}), origin: ORIGIN, ...init?.headers },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body };
}

async function main() {
  // 0) 现状
  const bots = (await request("/api/bots")).body?.bots as BotWire[] | undefined;
  const sections = (await request("/api/sidebar-sections")).body?.sections as string[] | undefined;
  if (!Array.isArray(bots)) throw new Error(`could not read bots from ${url}`);

  const existing = bots.find((bot) => bot.name.trim() === BOT_NAME);

  // 1) 部门：已存在则跳过，否则建空部门（再 PUT 挂 bot）。
  if (!sections?.includes(DEPARTMENT)) {
    const made = await request("/api/sidebar-sections", { method: "POST", body: JSON.stringify({ name: DEPARTMENT, botIds: [] }) });
    if (made.status !== 200) throw new Error(`create department failed: ${made.status} ${JSON.stringify(made.body)}`);
    console.log(`[install] 部门已创建: ${DEPARTMENT}`);
  } else {
    console.log(`[install] 部门已存在: ${DEPARTMENT}`);
  }

  // 2) 员工：已存在则确保其 section/computer/mcpServers 到位；否则创建。
  let botId: string;
  if (existing) {
    botId = existing.id;
    console.log(`[install] 员工已存在: ${BOT_NAME} (${botId})`);
    const patch: Record<string, unknown> = {};
    if (existing.section !== DEPARTMENT) patch.section = DEPARTMENT;
    if (existing.computer !== "vm") patch.computer = "vm";
    if (!existing.mcpServers?.includes(MCP_NAME)) patch.mcpServers = [MCP_NAME];
    if (Object.keys(patch).length) {
      const updated = await request(`/api/bots/${encodeURIComponent(botId)}`, { method: "PATCH", body: JSON.stringify(patch) });
      if (updated.status !== 200) throw new Error(`patch bot failed: ${updated.status} ${JSON.stringify(updated.body)}`);
      console.log(`[install] 员工已补齐: ${JSON.stringify(patch)}`);
    }
  } else {
    const created = await request("/api/bots", {
      method: "POST",
      body: JSON.stringify({
        name: BOT_NAME,
        section: DEPARTMENT,
        title: "新媒体内容采集员",
        description: "负责按关键词/平台采集内容、检索内容库、做选题与榜单分析。",
        soul: BOT_SOUL,
      }),
    });
    if (created.status !== 201) throw new Error(`create bot failed: ${created.status} ${JSON.stringify(created.body)}`);
    botId = created.body.bot.id;
    console.log(`[install] 员工已创建: ${BOT_NAME} (${botId})`);

    // 创建后再补 computer + mcpServers（这些在 POST /api/bots 里不直接接受）。
    const patched = await request(`/api/bots/${encodeURIComponent(botId)}`, {
      method: "PATCH",
      body: JSON.stringify({ computer: "vm", mcpServers: [MCP_NAME] }),
    });
    if (patched.status !== 200) throw new Error(`patch new bot failed: ${patched.status} ${JSON.stringify(patched.body)}`);
    console.log(`[install] 员工已配置 computer=vm, mcpServers=[${MCP_NAME}]`);
  }

  // 3) MCP：确认 hctool-media-harvest 已注册并启用（当前环境已有，此处只做校验）。
  const servers = (await request("/api/mcp/servers")).body?.servers as Array<{ name: string; enabled: boolean }> | undefined;
  const mcp = servers?.find((server) => server.name === MCP_NAME);
  if (!mcp) {
    throw new Error(`${MCP_NAME} 未注册；请先在 Plugins → MCP servers 添加（本脚本不代注册，避免覆盖已有条目）`);
  }
  console.log(`[install] MCP 已就绪: ${MCP_NAME} enabled=${mcp.enabled}`);

  // 4) 私有桌面：确认 per-bot。
  const cfg = (await request("/api/config")).body as { localVm?: { mode?: string } };
  if (cfg.localVm?.mode !== "per-bot") {
    const saved = await request("/api/config", { method: "PUT", body: JSON.stringify({ localVm: { mode: "per-bot" } }) });
    if (saved.status !== 200) throw new Error(`enable per-bot failed: ${saved.status} ${JSON.stringify(saved.body)}`);
    console.log(`[install] 私有桌面已启用: localVm.mode=per-bot`);
  } else {
    console.log(`[install] 私有桌面已就绪: localVm.mode=per-bot`);
  }

  console.log(`\n完成。运营部 → 新媒体斗斗（${botId}）已就绪。刷新界面即可看到。`);
}

main().catch((error) => {
  console.error(`[install] 失败: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
