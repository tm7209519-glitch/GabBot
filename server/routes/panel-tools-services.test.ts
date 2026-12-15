// 面板工具的本地服务接口：面板据状态显示「启动中/就绪/失败」，人也能手动重试。
import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIR } from "../config.ts";
import { upsertPanelTool } from "../panel-tools.ts";
import type { PanelToolServiceState } from "../panel-tool-services.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createPanelToolRoutes, type PanelToolRouteDeps } from "./panel-tools.ts";
import type { RouteContext } from "./table.ts";

const admin = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;
const guest = { kind: "session", scopes: ["client"], session: { id: "s1" } } as unknown as RequestAuth;

function context(method: string, path: string, auth: RequestAuth = admin) {
  const sent: { status?: number; body?: unknown } = {};
  const ctx = {
    req: {}, res: { once: vi.fn(), off: vi.fn(), writableFinished: false, destroyed: false },
    url: new URL(`http://x${path}`), path, method, auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; }) as unknown as RouteContext["json"],
    readBody: (async () => ({})) as unknown as RouteContext["readBody"],
  } as unknown as RouteContext;
  return { ctx, sent };
}

const state = (patch: Partial<PanelToolServiceState> = {}): PanelToolServiceState => ({
  toolId: "project-hub", serviceId: "hub", status: "ready", attempts: 1, log: "panel-tools/project-hub.hub.log", ...patch,
});

function setup(overrides: Partial<PanelToolRouteDeps> = {}) {
  const running: PanelToolServiceState = state();
  const services = {
    sync: vi.fn(async () => {}),
    start: vi.fn(async () => running),
    stop: vi.fn(async () => true),
    restart: vi.fn(async () => running),
    states: vi.fn(() => [running]),
  };
  const route = createPanelToolRoutes({
    store: { bot: () => undefined, bots: [], patchBot: vi.fn() } as unknown as PanelToolRouteDeps["store"],
    wireBot: (bot) => bot,
    mayUse: () => true,
    invokeModel: async () => ({ ok: false as const, status: 409 as const, error: "unused" }),
    services,
    ...overrides,
  });
  return { route, services };
}

describe("面板工具本地服务接口", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    upsertPanelTool({
      id: "project-hub", name: "项目中枢", version: "0.2.2", description: "项目流程管理台。", capabilities: ["project-management"],
      entry: "panel.js", mcpServers: [], position: "before-computer", defaultEnabled: false, source: "fixture",
      services: [{
        id: "hub", command: "node", args: ["service/index.mjs"], cwd: "F:/project/project-hub", env: { PORT: "8791" },
        readyUrl: "http://127.0.0.1:8791/", readyTimeoutMs: 20_000, autoStart: true,
      }],
    });
  });

  it("列出宿主托管的服务状态", async () => {
    const { route } = setup();
    const { ctx, sent } = context("GET", "/api/panel-tools/services");
    await route(ctx);
    expect(sent).toEqual({ status: 200, body: { services: [state()] } });
  });

  it("只有主人或管理员能启动、停止与重启", async () => {
    const { route, services } = setup();
    for (const action of ["start", "stop", "restart"]) {
      const { ctx, sent } = context("POST", `/api/panel-tools/project-hub/services/hub/${action}`, guest);
      await route(ctx);
      expect(sent.status).toBe(403);
    }
    expect(services.start).not.toHaveBeenCalled();
  });

  it("按动作调用托管，回传该服务的状态", async () => {
    const { route, services } = setup();
    const started = context("POST", "/api/panel-tools/project-hub/services/hub/start");
    await route(started.ctx);
    expect(services.start).toHaveBeenCalledWith("project-hub", "hub");
    expect(started.sent).toEqual({ status: 200, body: { service: state() } });

    const stopped = context("POST", "/api/panel-tools/project-hub/services/hub/stop");
    await route(stopped.ctx);
    expect(services.stop).toHaveBeenCalledWith("project-hub", "hub");

    const restarted = context("POST", "/api/panel-tools/project-hub/services/hub/restart");
    await route(restarted.ctx);
    expect(services.restart).toHaveBeenCalledWith("project-hub", "hub");
  });

  it("未声明的工具或服务、以及不托管服务的宿主都拒绝", async () => {
    const { route } = setup();
    const unknownTool = context("POST", "/api/panel-tools/other-tool/services/hub/start");
    await route(unknownTool.ctx);
    expect(unknownTool.sent.status).toBe(404);

    const unknownService = context("POST", "/api/panel-tools/project-hub/services/other/start");
    await route(unknownService.ctx);
    expect(unknownService.sent.status).toBe(404);

    const noHost = setup({ services: undefined });
    const offline = context("POST", "/api/panel-tools/project-hub/services/hub/start");
    await noHost.route(offline.ctx);
    expect(offline.sent.status).toBe(503);
    const listing = context("GET", "/api/panel-tools/services");
    await noHost.route(listing.ctx);
    expect(listing.sent).toEqual({ status: 200, body: { services: [] } });
  });
});
