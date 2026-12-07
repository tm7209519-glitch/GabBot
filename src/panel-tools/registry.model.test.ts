// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "@/state/store";
import { PANEL_TOOL_MODEL_REQUEST, PANEL_TOOL_MODEL_RESPONSE } from "../../shared/panel-tool-model";

vi.mock("@/state/api", () => ({ api: vi.fn(async (path: string) => path === "/api/panel-tools" ? {
  tools: [{
    id: "geoflow", name: "GEOFlow", version: "1.0.0", description: "GEO", capabilities: ["geo"], entry: "panel.js",
    webUrl: "http://127.0.0.1:18080", position: "before-computer", defaultEnabled: true, hostCapabilities: ["model"],
  }],
} : { text: "GEO result", model: { instanceId: "claude", model: "sonnet" } }) }));

const { api } = await import("@/state/api");
const { PanelToolTab } = await import("./registry");
let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("iframe panel tool model bridge", () => {
  it("accepts only the installed frame and its declared origin, then answers that frame", async () => {
    const host = document.createElement("div");
    root = createRoot(host);
    flushSync(() => root!.render(createElement(PanelToolTab, { id: "geoflow", bot: { id: "geo", threadId: "current" } as Bot, dispatch: vi.fn() })));
    await vi.waitFor(() => expect(host.querySelector("iframe")).not.toBeNull());
    const frame = host.querySelector("iframe")!;
    const post = vi.fn();
    const source = { postMessage: post } as unknown as Window;
    Object.defineProperty(frame, "contentWindow", { configurable: true, value: source });
    const request = { type: PANEL_TOOL_MODEL_REQUEST, requestId: "request-1", prompt: "Audit this page" };

    window.dispatchEvent(new MessageEvent("message", { source, origin: "http://wrong.example", data: request }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api).not.toHaveBeenCalledWith(expect.stringContaining("/model"), expect.anything());

    window.dispatchEvent(new MessageEvent("message", { source, origin: "http://127.0.0.1:18080", data: request }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith({
      type: PANEL_TOOL_MODEL_RESPONSE, requestId: "request-1", ok: true,
      text: "GEO result", model: { instanceId: "claude", model: "sonnet" },
    }, "http://127.0.0.1:18080"));
    expect(api).toHaveBeenCalledWith("/api/bots/geo/panel-tools/geoflow/model", expect.objectContaining({
      method: "POST", body: JSON.stringify({ prompt: "Audit this page", threadId: "current" }),
    }));
  });
});
