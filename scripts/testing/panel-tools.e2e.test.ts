// 面板工具导入与升级：在隔离 fixture 里验证真实的 owner API、ESM 资源和助手能力注入。
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../control-omb.ts";
import type { PanelTool } from "../../server/panel-tools.ts";
import type { PanelToolServiceState } from "../../server/panel-tool-services.ts";

interface BotInfo { id: string; threadId: string; panelTools?: string[]; modelSelection: { instanceId: string; model: string } }
interface Capability { botId: string; capabilities: string[]; panelTools: string[] }
interface PromptSection { id: string; text: string }

function manifest(version: string): Record<string, unknown> {
  return {
    id: "demo-panel", name: "示例面板", version,
    description: "验证独立开发的面板工具。", capabilities: ["demo-capability"], entry: "panel.js", hostCapabilities: ["model"],
  };
}

function files(version: string, marker: string): Record<string, string> {
  return {
    "manifest.json": JSON.stringify(manifest(version)),
    "panel.js": `export default function Panel() { return "${marker}"; }`,
    "panel.css": ".demo { color: white; }",
  };
}

it("导入 ESM 工具包，按助手开启，升级保留分配并更新能力", async () => {
  const fixture = await launchVerificationServer();
  const url = fixture.info.url;
  const api = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, body: await response.json() as T };
  };
  try {
    const imported = await api<{ tool: PanelTool }>("POST", "/api/panel-tools/import", {
      id: "demo-panel", manifest: manifest("1.0.0"), files: files("1.0.0", "v1"),
    });
    expect(imported.status).toBe(201);
    expect(imported.body.tool.codeHash).toMatch(/^[a-f0-9]{64}$/);

    const asset = await fetch(`${url}/api/panel-tools/demo-panel/assets/panel.js?v=${imported.body.tool.codeHash}`, { headers: { origin: url } });
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain("text/javascript");
    expect(await asset.text()).toContain("v1");

    const { body: { bots } } = await api<{ bots: BotInfo[] }>("GET", "/api/bots");
    const assigned = await api("PUT", `/api/bots/${bots[0]!.id}/panel-tools`, { panelTools: ["demo-panel"] });
    expect(assigned.status).toBe(200);
    const { body: { capabilities } } = await api<{ capabilities: Capability[] }>("GET", "/api/panel-tools/capabilities");
    expect(capabilities).toHaveLength(1);
    expect(capabilities[0]?.botId).toBe(bots[0]!.id);
    expect(capabilities[0]?.capabilities).toEqual(["demo-capability"]);
    expect(capabilities[0]?.panelTools).toEqual(["demo-panel"]);
    const { body: { sections } } = await api<{ sections: PromptSection[] }>("GET", `/api/bots/${bots[0]!.id}/system-prompt`);
    const prompt = sections.find((section) => section.id === "panel-tools");
    expect(prompt?.text).toContain("示例面板");
    expect(prompt?.text).toContain("demo-capability");
    expect(prompt?.text).toContain("当前的大模型");

    const generated = await api<{ text: string; model: { instanceId: string; model: string } }>(
      "POST", `/api/bots/${bots[0]!.id}/panel-tools/demo-panel/model`,
      { prompt: "Reply with a short fixture result.", threadId: bots[0]!.threadId },
    );
    expect(generated.status).toBe(200);
    expect(generated.body.text.length).toBeGreaterThan(0);
    expect(generated.body.model).toEqual(bots[0]!.modelSelection);

    const upgraded = await api<{ tool: PanelTool }>("POST", "/api/panel-tools/import", {
      id: "demo-panel", manifest: manifest("1.1.0"), files: files("1.1.0", "v2"),
    });
    expect(upgraded.status).toBe(201);
    expect(upgraded.body.tool.codeHash).not.toBe(imported.body.tool.codeHash);
    const { body: { bot } } = await api<{ bot: BotInfo }>("GET", `/api/bots/${bots[0]!.id}`);
    expect(bot.panelTools).toEqual(["demo-panel"]);
    const updatedAsset = await fetch(`${url}/api/panel-tools/demo-panel/assets/panel.js?v=${upgraded.body.tool.codeHash}`, { headers: { origin: url } });
    expect(await updatedAsset.text()).toContain("v2");
    const traversal = await fetch(`${url}/api/panel-tools/demo-panel/assets/..%2Fmanifest.json`, { headers: { origin: url } });
    expect(traversal.status).toBe(404);
  } finally {
    await fixture.close();
  }
}, 180_000);

it("工具声明的本地服务随分配自动拉起，撤回分配后收掉", async () => {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const found = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(found));
    });
  });
  const cwd = mkdtempSync(join(tmpdir(), "panel-tool-service-e2e-"));
  const fixture = await launchVerificationServer();
  const url = fixture.info.url;
  const api = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, body: await response.json() as T };
  };
  const states = async (): Promise<PanelToolServiceState[]> =>
    (await api<{ services: PanelToolServiceState[] }>("GET", "/api/panel-tools/services")).body.services;
  const until = async (want: (state: PanelToolServiceState) => boolean): Promise<PanelToolServiceState> => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const found = (await states()).find((state) => state.toolId === "demo-panel" && want(state));
      if (found) return found;
      await new Promise((done) => setTimeout(done, 200));
    }
    throw new Error(`服务的状态没有到达预期：${JSON.stringify(await states())}`);
  };
  try {
    const declared = {
      ...manifest("1.0.0"),
      services: [{
        id: "hub", command: process.execPath,
        args: ["-e", "const http=require('node:http');http.createServer((q,s)=>{s.writeHead(200);s.end('ok')}).listen(Number(process.env.PORT),'127.0.0.1');"],
        cwd, env: { PORT: String(port) }, readyUrl: `http://127.0.0.1:${port}/`, readyTimeoutMs: 30_000,
      }],
    };
    const imported = await api<{ tool: PanelTool }>("POST", "/api/panel-tools/import", {
      id: "demo-panel", manifest: declared, files: { ...files("1.0.0", "v1"), "manifest.json": JSON.stringify(declared) },
    });
    expect(imported.status).toBe(201);
    expect(imported.body.tool.services).toMatchObject([{ id: "hub", command: process.execPath, readyUrl: `http://127.0.0.1:${port}/` }]);

    // 没有分配给任何助手时不启动：工具装了不代表有人在用。
    expect(await states()).toEqual([]);

    const { body: { bots } } = await api<{ bots: BotInfo[] }>("GET", "/api/bots");
    await api("PUT", `/api/bots/${bots[0]!.id}/panel-tools`, { panelTools: ["demo-panel"] });
    const ready = await until((state) => state.status === "ready" || state.status === "failed");
    expect(ready.status).toBe("ready");
    await expect(fetch(`http://127.0.0.1:${port}/`).then((response) => response.text())).resolves.toBe("ok");

    await api("PUT", `/api/bots/${bots[0]!.id}/panel-tools`, { panelTools: [] });
    await until((state) => state.status === "stopped");
    await expect(fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) })).rejects.toThrow();
  } finally {
    await fixture.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}, 180_000);
