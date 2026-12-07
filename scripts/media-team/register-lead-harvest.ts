// 胡扯AI 定制：注册「线索采集」面板工具（iframe 型，嵌入 media-harvest 自己的 Web UI）
// 并开启给「新媒体斗斗」。幂等：重复执行安全。
//
// 用法（默认连本机 8799）：
//   node --experimental-strip-types scripts/media-team/register-lead-harvest.ts
//   OMB_PORT=8799 node --experimental-strip-types scripts/media-team/register-lead-harvest.ts

const url = (() => {
  const flag = process.argv.find((arg) => arg.startsWith("--url="));
  if (flag) return flag.slice("--url=".length);
  const port = process.env.OMB_PORT ?? "8799";
  return `http://127.0.0.1:${port}`;
})();

const ORIGIN = url;
const TOOL_ID = "lead-harvest";
const BOT_NAME = "新媒体斗斗";
// media-harvest 的 Web UI 地址（工具自己的界面，独立运行）。
const TOOL_WEB_URL = process.env.OMB_MEDIA_HARVEST_URL ?? "http://127.0.0.1:8790";

const MANIFEST = {
  name: "线索采集",
  version: "1.0.0",
  description: "按关键词/平台采集内容、检索内容库、做选题与榜单分析。",
  capabilities: ["content-harvest", "lead-mining"],
  entry: "panel.js",
  webUrl: TOOL_WEB_URL,
  mcpServers: ["hctool-media-harvest"],
  position: "before-computer",
  defaultEnabled: false,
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
  // 1) 导入/注册面板工具（幂等：import 覆盖同 id）。
  const files: Record<string, string> = {
    "manifest.json": JSON.stringify({ ...MANIFEST, id: TOOL_ID }, null, 2),
    // webUrl 型工具不需要真实的 panel.js 组件，占位即可；entry 文件仍按 schema 要求存在。
    "panel.js": "// lead-harvest 是 iframe 型面板工具：直接嵌入 media-harvest 自己的 Web UI。\nexport default function LeadHarvest() { return null; }\n",
  };
  const imported = await request("/api/panel-tools/import", {
    method: "POST",
    body: JSON.stringify({ id: TOOL_ID, manifest: { ...MANIFEST, id: TOOL_ID }, files }),
  });
  if (imported.status !== 201) {
    throw new Error(`register panel tool failed: ${imported.status} ${JSON.stringify(imported.body)}`);
  }
  console.log(`[lead-harvest] 面板工具已注册: ${TOOL_ID} (webUrl=${TOOL_WEB_URL})`);

  // 2) 找到斗斗，开启这个面板工具。
  const bots = (await request("/api/bots")).body?.bots as Array<{ id: string; name: string; panelTools?: string[] }>;
  const doudou = bots?.find((bot) => bot.name.trim() === BOT_NAME);
  if (!doudou) throw new Error(`未找到助手「${BOT_NAME}」`);

  const existing = doudou.panelTools ?? [];
  const next = [...new Set([...existing, TOOL_ID])];
  const assigned = await request(`/api/bots/${encodeURIComponent(doudou.id)}/panel-tools`, {
    method: "PUT",
    body: JSON.stringify({ panelTools: next }),
  });
  if (assigned.status !== 200) {
    throw new Error(`assign panel tools failed: ${assigned.status} ${JSON.stringify(assigned.body)}`);
  }
  console.log(`[lead-harvest] 已开启给 ${BOT_NAME} (${doudou.id}): panelTools=[${next.join(", ")}]`);
  console.log("\n完成。刷新界面，斗斗右侧会多出「线索采集」tab（排在屏幕前面）。");
}

main().catch((error) => {
  console.error(`[lead-harvest] 失败: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
