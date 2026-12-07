import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIR } from "../config.ts";
import { upsertPanelTool } from "../panel-tools.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createPanelToolRoutes, type PanelToolRouteDeps } from "./panel-tools.ts";
import type { RouteContext } from "./table.ts";

const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;

function context(body: unknown) {
  const sent: { status?: number; body?: unknown } = {};
  const ctx = {
    req: {}, res: { once: vi.fn(), off: vi.fn(), writableFinished: false, destroyed: false },
    url: new URL("http://x/api/bots/geo/panel-tools/geoflow/model"),
    path: "/api/bots/geo/panel-tools/geoflow/model", method: "POST", auth,
    json: ((_res: unknown, status: number, value: unknown) => { sent.status = status; sent.body = value; }) as unknown as RouteContext["json"],
    readBody: (async () => body) as unknown as RouteContext["readBody"],
  } as unknown as RouteContext;
  return { ctx, sent };
}

function setup(overrides: Partial<PanelToolRouteDeps> = {}) {
  const invokeModel = vi.fn(async ({ prompt }: { prompt: string }) => ({
    ok: true as const, text: `answer: ${prompt}`, model: { instanceId: "claude", model: "sonnet" },
  }));
  const deps: PanelToolRouteDeps = {
    store: {
      bot: () => ({ id: "geo", panelTools: ["geoflow"] }),
      bots: [], patchBot: vi.fn(),
    } as unknown as PanelToolRouteDeps["store"],
    wireBot: (bot) => bot,
    mayUse: () => true,
    invokeModel,
    ...overrides,
  };
  return { route: createPanelToolRoutes(deps), invokeModel };
}

describe("panel tool model capability", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    upsertPanelTool({
      id: "geoflow", name: "GEOFlow", version: "1.0.0", description: "GEO workflow", capabilities: ["geo"],
      entry: "panel.js", mcpServers: [], hostCapabilities: ["model"], position: "before-computer", defaultEnabled: true,
      source: "fixture",
    });
  });

  it("passes only text and conversation context to the host invocation", async () => {
    const { route, invokeModel } = setup();
    const { ctx, sent } = context({ prompt: "Audit this page", system: "Return JSON", threadId: "thread-current" });
    await route(ctx);
    expect(sent).toEqual({ status: 200, body: { text: "answer: Audit this page", model: { instanceId: "claude", model: "sonnet" } } });
    expect(invokeModel).toHaveBeenCalledWith({
      botId: "geo", toolId: "geoflow", prompt: "Audit this page", system: "Return JSON", threadId: "thread-current", signal: expect.any(AbortSignal),
    });
  });

  it("does not run for a caller, assignment or manifest without the capability", async () => {
    const denied = setup({ mayUse: () => false });
    const caller = context({ prompt: "hello" });
    await denied.route(caller.ctx);
    expect(caller.sent.status).toBe(404);
    expect(denied.invokeModel).not.toHaveBeenCalled();

    upsertPanelTool({
      id: "geoflow", name: "GEOFlow", version: "1.0.0", description: "GEO workflow", capabilities: ["geo"],
      entry: "panel.js", mcpServers: [], hostCapabilities: [], position: "before-computer", defaultEnabled: true, source: "fixture",
    });
    const undeclared = setup();
    const call = context({ prompt: "hello" });
    await undeclared.route(call.ctx);
    expect(call.sent.status).toBe(403);
    expect(undeclared.invokeModel).not.toHaveBeenCalled();
  });

  it("rejects arbitrary model selection and oversized prompts", async () => {
    const { route, invokeModel } = setup();
    for (const body of [
      { prompt: "hello", model: "other-model" },
      { prompt: "x".repeat(64_001) },
      { prompt: "" },
    ]) {
      const { ctx, sent } = context(body);
      await route(ctx);
      expect(sent.status).toBe(400);
    }
    expect(invokeModel).not.toHaveBeenCalled();
  });
});
