// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "@/state/store";
import { PANEL_TOOL_THEME_CHANGED, PANEL_TOOL_THEME_READY, panelToolThemeSnapshot } from "../../shared/panel-tool-theme";

vi.mock("@/state/api", () => ({
  api: vi.fn(async () => ({
    tools: [{
      id: "geoflow", name: "GEOFlow", version: "1.0.0", description: "GEO", capabilities: ["geo"], entry: "panel.js",
      webUrl: "http://127.0.0.1:18080", position: "before-computer", defaultEnabled: true,
    }],
  })),
}));

const { PanelToolTab } = await import("./registry");
let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.skin;
  vi.clearAllMocks();
});

describe("iframe panel tool theme bridge", () => {
  it("sends the host snapshot on mount and again when the frame asks for it", async () => {
    const messageListeners: Array<(event: MessageEvent) => void> = [];
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener) => {
      if (type === "message") messageListeners.push(listener as (event: MessageEvent) => void);
    });
    document.documentElement.dataset.skin = "daylight";
    document.documentElement.style.setProperty("--color-app", "#fcfcfc");

    const host = document.createElement("div");
    root = createRoot(host);
    flushSync(() => root!.render(createElement(PanelToolTab, { id: "geoflow", bot: { id: "geo", threadId: "current" } as Bot, dispatch: vi.fn() })));
    await vi.waitFor(() => expect(host.querySelector("iframe")).not.toBeNull());
    const frame = host.querySelector("iframe")!;
    const post = vi.fn();
    const source = { postMessage: post } as unknown as Window;
    Object.defineProperty(frame, "contentWindow", { configurable: true, value: source });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(messageListeners).toHaveLength(2);
    post.mockClear();

    for (const listener of messageListeners) listener(new MessageEvent("message", {
      source,
      origin: "http://127.0.0.1:18080",
      data: { type: PANEL_TOOL_THEME_READY },
    }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ type: PANEL_TOOL_THEME_CHANGED, skin: "daylight" }),
      "http://127.0.0.1:18080",
    ));
    expect(post.mock.calls[0]?.[0].variables["--color-app"]).toBe("#fcfcfc");
  });

  it("keeps the bundled baseline for host tokens it does not define", () => {
    document.documentElement.removeAttribute("style");
    delete document.documentElement.dataset.skin;
    const theme = panelToolThemeSnapshot(document.documentElement);
    expect(theme.variables["--color-app"]).toBeUndefined();
  });
});
