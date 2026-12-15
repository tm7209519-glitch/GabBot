// 面板工具的本地服务：工具自己声明怎么启动，宿主管拉起、探活与收尾。
// 这里用真的子进程，因为要验证的正是「命令真的跑起来了、端口真的应答了、停的时候真的收掉了」。
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createPanelToolServices, panelToolServiceDirectory, type PanelToolServicesHost } from "./panel-tool-services.ts";
import type { PanelTool, PanelToolService } from "./panel-tools.ts";

const SERVER_SCRIPT = "const http=require('node:http');http.createServer((q,s)=>{s.writeHead(200);s.end('ok')}).listen(Number(process.env.PORT),'127.0.0.1');";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function fixture(service: Partial<PanelToolService> & { command: string; id?: string }, options: { enabled?: boolean; defaultEnabled?: boolean; cwd?: string } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "panel-tool-service-"));
  const tool: PanelTool = {
    id: "demo-panel",
    name: "示例面板",
    version: "1.0.0",
    description: "带本地服务的示例面板",
    capabilities: ["demo"],
    entry: "panel.js",
    mcpServers: [],
    services: [{
      id: service.id ?? "hub",
      command: service.command,
      args: service.args ?? [],
      env: service.env ?? {},
      readyTimeoutMs: service.readyTimeoutMs ?? 15_000,
      autoStart: service.autoStart ?? true,
      cwd: options.cwd ?? directory,
      ...(service.readyUrl ? { readyUrl: service.readyUrl } : {}),
    }],
    position: "before-computer",
    defaultEnabled: options.defaultEnabled ?? false,
    importedAt: new Date().toISOString(),
    source: "fixture",
  };
  const host: PanelToolServicesHost = createPanelToolServices({
    dataDir: directory,
    tools: () => [tool],
    enabled: () => new Set(options.enabled === false ? [] : [tool.id]),
    probeIntervalMs: 50,
    probeTimeoutMs: 500,
    log: () => {},
  });
  cleanups.push(async () => {
    await host.stopAll();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { host, directory, tool };
}

describe("面板工具本地服务托管", () => {
  it("按声明拉起服务，探活到就绪，停止时把进程收掉", async () => {
    const port = await freePort();
    const { host } = fixture({ command: process.execPath, args: ["-e", SERVER_SCRIPT], env: { PORT: String(port) }, readyUrl: `http://127.0.0.1:${port}/` });

    const started = await host.start("demo-panel", "hub");
    expect(started).toMatchObject({ toolId: "demo-panel", serviceId: "hub", status: "ready", url: `http://127.0.0.1:${port}/`, attempts: 1 });
    expect(started?.pid).toBeGreaterThan(0);
    await expect(fetch(`http://127.0.0.1:${port}/`).then((response) => response.text())).resolves.toBe("ok");

    await host.stop("demo-panel", "hub");
    expect(host.states()).toMatchObject([{ status: "stopped", pid: undefined }]);
    await expect(fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) })).rejects.toThrow();
  });

  it("sync 只为在用或默认开启的工具启动服务", async () => {
    const port = await freePort();
    const idle = fixture({ command: process.execPath, args: ["-e", SERVER_SCRIPT], env: { PORT: String(port) }, readyUrl: `http://127.0.0.1:${port}/` }, { enabled: false });
    await idle.host.sync();
    expect(idle.host.states()).toEqual([]);

    await idle.host.start("demo-panel", "hub").catch(() => null);
    expect(idle.host.states().length).toBe(1);
    await idle.host.sync();
    expect(idle.host.states()).toMatchObject([{ status: "stopped" }]);
  });

  it("启动命令不存在时报失败，并说明是命令的问题", async () => {
    const { host } = fixture({ command: "openmausbot-no-such-service-binary" });
    const state = await host.start("demo-panel", "hub");
    expect(state?.status).toBe("failed");
    expect(state?.detail).toContain("openmausbot-no-such-service-binary");
  });

  it("就绪超时会收掉半启动的进程", async () => {
    const port = await freePort();
    const { host } = fixture({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000);"],
      readyUrl: `http://127.0.0.1:${port}/`,
      readyTimeoutMs: 1_000,
    });
    const state = await host.start("demo-panel", "hub");
    expect(state?.status).toBe("failed");
    expect(state?.detail).toContain("就绪超时");
    expect(state?.pid).toBeUndefined();
  });

  it("没声明的工具或服务返回 null，不留下状态", async () => {
    const { host } = fixture({ command: process.execPath });
    expect(await host.start("demo-panel", "nope")).toBeNull();
    expect(await host.start("other-tool", "hub")).toBeNull();
    expect(host.states()).toEqual([]);
  });

  it("工作目录按工具安装目录解析，绝对路径照用", () => {
    const service = { id: "hub", command: "node", args: [], env: {}, readyTimeoutMs: 1_000, autoStart: true } as PanelToolService;
    const absolute = { ...service, cwd: join(tmpdir(), "panel-tool-project") };
    expect(panelToolServiceDirectory("demo-panel", absolute)).toBe(join(tmpdir(), "panel-tool-project"));
    expect(panelToolServiceDirectory("demo-panel", { ...service, cwd: "service" })).toMatch(/demo-panel[\\/]service$/);
  });
});
