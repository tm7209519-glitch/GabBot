// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, Bot, InstanceInfo } from "@/state/store";
import { setLocale, t } from "@/lib/i18n";

const fixture = vi.hoisted(() => ({
  advanced: true,
  android: false,
  browser: false,
  page: undefined as unknown,
  tools: [] as Array<{ id: string; name: string; version: string; description: string; capabilities: string[]; entry: string; webUrl?: string; position: "before-computer"; defaultEnabled: boolean }>,
}));

vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useCaptionChrome: () => ({ padClass: undefined }),
  useDesktopCapabilities: () => ({
    ready: true,
    capabilities: {
      host: { platform: "darwin", label: "Host", session: "unknown", packaged: true, homeDir: "/Users/me" },
      windowChrome: "native",
      screenPreview: { available: false, interaction: "none" },
      dictation: { available: false, engine: "none", onDevice: false },
      localComputer: { available: false, support: "unsupported", enabled: false, status: "unavailable" },
    },
  }),
}));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => fixture.advanced, setAdvancedMode: () => {} }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("./CloudScreenPreview", () => ({ CloudScreenPreview: () => null }));
vi.mock("./AndroidDevicePanel", () => ({ AndroidDevicePanel: () => null, useAndroidUsbDevices: () => ({ devices: fixture.android ? [{ serial: "p1" }] : [] }) }));
// The panel asks which phone this bot was given: the same switch decides both, so a case about the Android tab has one knob.
vi.mock("./PhysicalPhoneSection", async (importOriginal) => ({
  ...await importOriginal<typeof import("./PhysicalPhoneSection")>(),
  useBotPhone: () => ({ serial: fixture.android ? "p1" : null, known: true }),
}));
vi.mock("./BrowserPanel", () => ({ BrowserPanel: ({ page }: { page?: unknown }) => { fixture.page = page; return null; } }));
vi.mock("./CloudBackendPicker", () => ({ CloudBackendPicker: () => null }));
vi.mock("./bot-settings/RoutinesSection", () => ({ RoutinesSection: () => null }));
vi.mock("@/panel-tools/registry", () => ({
  loadPanelToolMeta: async () => fixture.tools,
  PanelToolTab: ({ id }: { id: string }) => createElement("div", { "data-testid": `panel-tool-${id}` }),
}));
vi.mock("./data/DataPanel", () => ({ DataPanel: () => createElement("div", { "data-testid": "data-panel" }) }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: async (path: string) => {
    if (path.startsWith("/api/bots/scout/computer/control")) return { held: false, helpReason: null };
    if (path.startsWith("/api/bots/scout/computer?")) return { surface: "cloud", backend: "box", configured: true, box: { boxId: "bx_23456789", state: "ready" } };
    return {};
  },
}));

const { ComputerPanel } = await import("./ComputerPanel");
const { requestPanelPage } = await import("@/lib/page-open");
const { BotEditorStore, initialState } = await import("@/state/store");

const engine = (instanceId: string) => ({
  instanceId, driverKind: "claudeAgent", displayName: instanceId, access: "subscription",
  snapshot: { state: "available", version: "1", authenticated: true },
  models: { default: "m", options: [{ id: "m", label: "M" }] },
  capabilities: { computerMcp: true, browserMcp: true },
}) as InstanceInfo;
const makeBot = (patch: Partial<Bot> = {}): Bot => ({
  id: "scout", threadId: "thread", name: "Scout", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: false, computer: "cloud", messages: [],
  modelSelection: { instanceId: "claude", model: "m" },
  tasks: [{ threadId: "thread", title: "Thread", createdAt: 1, approvalMode: "ask" }],
  ...patch,
}) as unknown as Bot;

let root: Root | null = null;
const value = (): Parameters<typeof BotEditorStore>[0]["value"] => ({
  state: { ...initialState, instances: [engine("claude"), engine("codex")], config: { box: { configured: true },
    ...(fixture.browser ? { features: { browser: true }, browserEngine: { kind: "engine" } } : {}) } as AppState["config"] } as AppState,
  dispatch: vi.fn(),
  flushBotPatches: async () => null,
  refreshInstances: async () => {},
  refreshModels: async () => {},
});
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const open = async (bot: Bot) => {
  if (!root) {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  flushSync(() => root!.render(createElement(BotEditorStore, { value: value(), children: createElement(ComputerPanel, { bot }) })));
  await settle();
};
const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="computer-tabs"] [role="tab"]')];
const tab = (label: string) => tabs().find((candidate) => candidate.textContent?.trim() === label)!;
const tabLabels = () => tabs().map((candidate) => candidate.textContent?.trim());
const selected = () => tabs().find((candidate) => candidate.getAttribute("aria-selected") === "true")?.textContent?.trim();
const tabStops = () => tabs().filter((candidate) => candidate.getAttribute("tabindex") === "0").map((candidate) => candidate.textContent?.trim());
const tabListName = () => document.querySelector('[data-testid="computer-tabs"]')?.getAttribute("aria-label");
const press = (label: string, key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  flushSync(() => tab(label).dispatchEvent(event));
  return event;
};

beforeAll(() => {
  vi.stubGlobal("ogb", undefined);
});
beforeEach(() => {
  // The panel remembers each conversation's tab, so one test's click must not choose the next test's tab.
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  });
  fixture.advanced = true;
  fixture.android = false;
  fixture.browser = false;
  fixture.page = undefined;
  fixture.tools = [];
});
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  setLocale("en");
});

describe("Computer panel tab", () => {
  it("names the tablist from the active catalog", async () => {
    setLocale("de");
    await open(makeBot());
    expect(document.querySelector('[data-testid="computer-tabs"]')?.getAttribute("role")).toBe("tablist");
    expect(tabListName()).toBe(t("computer.tabsAria"));
    expect(tabListName()).not.toBe("Bot panel view");
  });

  it("stays on Data through a model change and follows a conversation change", async () => {
    await open(makeBot());
    expect(selected()).toBe("Screen");
    flushSync(() => tab("Data").click());
    await settle();
    expect(selected()).toBe("Data");
    await vi.waitFor(() => expect(document.querySelector('[data-testid="data-panel"]')).not.toBeNull());

    await open(makeBot({ modelSelection: { instanceId: "codex", model: "m" } }));
    expect(selected()).toBe("Data");
    expect(document.querySelector('[data-testid="data-panel"]')).not.toBeNull();

    await open(makeBot({ threadId: "thread-2", tasks: [{ threadId: "thread-2", title: "Second", createdAt: 2, approvalMode: "ask" }] } as Partial<Bot>));
    expect(selected()).toBe("Screen");
  });

  it("shows the Browser tab with a published page's Open, and hands the page to the browser to open", async () => {
    fixture.browser = true;
    await open(makeBot());
    expect(selected()).toBe("Screen");
    const PAGE = "https://abcdefghijklmnopqrstuvwxyz.mausbot.page/";
    flushSync(() => requestPanelPage("scout", PAGE));
    await settle();
    expect(selected()).toBe("Browser");
    expect(fixture.page).toMatchObject({ botId: "scout", url: PAGE });
    flushSync(() => tab("Data").click());
    flushSync(() => requestPanelPage("another-bot", PAGE));
    await settle();
    expect(selected()).toBe("Data");
  });

  it("marks the selected trigger and only that one", async () => {
    await open(makeBot());
    expect(tabs().map((candidate) => candidate.getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false"]);

    flushSync(() => tab("Data").click());
    await settle();
    expect(tabs().map((candidate) => candidate.getAttribute("aria-selected"))).toEqual(["false", "false", "false", "true"]);
  });

  it("keeps one Tab stop and moves it with the arrow, Home and End keys", async () => {
    await open(makeBot());
    expect(tabStops()).toEqual(["Screen"]);

    press("Screen", "ArrowRight");
    await settle();
    expect(selected()).toBe("Routines");
    expect(tabStops()).toEqual(["Routines"]);
    expect(document.activeElement).toBe(tab("Routines"));

    press("Routines", "ArrowLeft");
    await settle();
    expect(selected()).toBe("Screen");
    expect(document.activeElement).toBe(tab("Screen"));

    // Wraps around the row's ends.
    press("Screen", "ArrowLeft");
    await settle();
    expect(selected()).toBe("Data");
    press("Data", "ArrowRight");
    await settle();
    expect(selected()).toBe("Screen");

    press("Screen", "End");
    await settle();
    expect(selected()).toBe("Data");
    expect(document.activeElement).toBe(tab("Data"));
    press("Data", "Home");
    await settle();
    expect(selected()).toBe("Screen");
    expect(document.activeElement).toBe(tab("Screen"));
  });

  it("leaves the vertical arrows to the page's scrolling", async () => {
    await open(makeBot());
    flushSync(() => tab("Screen").focus());
    expect(press("Screen", "ArrowDown").defaultPrevented).toBe(false);
    expect(press("Screen", "ArrowUp").defaultPrevented).toBe(false);
    await settle();
    expect(selected()).toBe("Screen");
    expect(document.activeElement).toBe(tab("Screen"));
  });

  it("moves over an Android tab that appeared", async () => {
    fixture.android = true;
    await open(makeBot());
    expect(tabLabels()).toEqual(["Screen", "Routines", "Phone", "Browser", "Data"]);
    press("Routines", "ArrowRight");
    await settle();
    expect(selected()).toBe("Phone");
  });

  it("keeps one selected tab when Android disconnects", async () => {
    fixture.android = true;
    await open(makeBot());
    flushSync(() => tab("Phone").click());
    await settle();
    expect(selected()).toBe("Phone");

    fixture.android = false;
    await open(makeBot());
    expect(tabLabels()).not.toContain("Phone");
    expect(selected()).toBe("Screen");
  });

  it("stops on the Files tab in Simple mode", async () => {
    fixture.advanced = false;
    await open(makeBot());
    expect(tabLabels()).toEqual(["Screen", "Browser", "Data", "Files"]);
    press("Screen", "End");
    await settle();
    expect(selected()).toBe("Files");
    expect(document.activeElement).toBe(tab("Files"));
  });

  it("points every selected trigger at its panel and the panel back", async () => {
    await open(makeBot());
    for (const label of ["Screen", "Routines", "Browser", "Data"]) {
      flushSync(() => tab(label).click());
      await settle();
      const trigger = tab(label);
      const panel = document.getElementById(trigger.getAttribute("aria-controls")!);
      expect(panel?.getAttribute("role")).toBe("tabpanel");
      expect(panel?.getAttribute("aria-labelledby")).toBe(trigger.id);
    }
  });

  it("puts every selected panel in the tab sequence", async () => {
    await open(makeBot());
    for (const label of ["Screen", "Routines", "Browser", "Data"]) {
      flushSync(() => tab(label).click());
      await settle();
      const panel = document.getElementById(tab(label).getAttribute("aria-controls")!);
      expect(panel?.getAttribute("tabindex"), label).toBe("0");
    }
  });

  it("shows only the available overflow arrows and pages the tab row", async () => {
    await open(makeBot());
    const row = document.querySelector<HTMLElement>('[data-testid="computer-tabs"]')!;
    let scrollLeft = 0;
    Object.defineProperties(row, {
      clientWidth: { configurable: true, value: 300 },
      scrollWidth: { configurable: true, value: 510 },
      scrollLeft: { configurable: true, get: () => scrollLeft, set: (value: number) => { scrollLeft = value; } },
    });
    const scrollBy = vi.fn(({ left }: ScrollToOptions) => {
      scrollLeft = Math.max(0, Math.min(210, scrollLeft + left!));
    });
    row.scrollBy = scrollBy as typeof row.scrollBy;

    flushSync(() => window.dispatchEvent(new Event("resize")));
    expect(document.querySelector('[data-tab-scroll="left"]')).toBeNull();
    flushSync(() => document.querySelector<HTMLButtonElement>('[data-tab-scroll="right"]')!.click());
    expect(scrollBy).toHaveBeenCalledWith({ left: 210, behavior: "smooth" });
    flushSync(() => row.dispatchEvent(new Event("scroll")));
    expect(document.querySelector('[data-tab-scroll="right"]')).toBeNull();
    expect(document.querySelector('[data-tab-scroll="left"]')).not.toBeNull();

    flushSync(() => document.querySelector<HTMLButtonElement>('[data-tab-scroll="left"]')!.click());
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -210, behavior: "smooth" });
    flushSync(() => row.dispatchEvent(new Event("scroll")));
    expect(document.querySelector('[data-tab-scroll="left"]')).toBeNull();
    expect(document.querySelector('[data-tab-scroll="right"]')).not.toBeNull();
  });

  it("centers a panel tool when its tab is clicked", async () => {
    fixture.tools = [{
      id: "geo-audit", name: "GEO diagnosis", version: "1.0.0", description: "", capabilities: [],
      entry: "panel.js", webUrl: "http://127.0.0.1:3220", position: "before-computer", defaultEnabled: true,
    }];
    await open(makeBot({ panelTools: ["geo-audit"] }));
    const row = document.querySelector<HTMLElement>('[data-testid="computer-tabs"]')!;
    Object.defineProperties(row, {
      clientWidth: { configurable: true, value: 300 },
      scrollWidth: { configurable: true, value: 800 },
      scrollLeft: { configurable: true, value: 100, writable: true },
    });
    row.getBoundingClientRect = () => ({ left: 0 }) as DOMRect;
    row.scrollTo = vi.fn();
    const trigger = tab("GEO diagnosis");
    trigger.getBoundingClientRect = () => ({ left: 260, width: 100 }) as DOMRect;

    flushSync(() => trigger.click());
    expect(row.scrollTo).toHaveBeenCalledWith({ left: 260, behavior: "smooth" });
    expect(selected()).toBe("GEO diagnosis");
  });

  it("keeps a panel tool's full-screen action outside the scrolling tabs and closes with Escape", async () => {
    fixture.tools = [{
      id: "geo-audit", name: "GEO diagnosis", version: "1.0.0", description: "", capabilities: [],
      entry: "panel.js", webUrl: "http://127.0.0.1:3220", position: "before-computer", defaultEnabled: true,
    }];
    await open(makeBot({ panelTools: ["geo-audit"] }));
    flushSync(() => tab("GEO diagnosis").click());
    await settle();

    const fullScreen = document.querySelector<HTMLButtonElement>("[data-panel-tool-full-screen]")!;
    expect(fullScreen).not.toBeNull();
    expect(document.querySelector('[data-testid="computer-tabs"]')!.contains(fullScreen)).toBe(false);
    flushSync(() => fullScreen.click());
    const overlay = document.querySelector("[data-panel-tool-full-screen-overlay]")!;
    expect(overlay.getAttribute("role")).toBe("dialog");
    expect(overlay.querySelector('[data-testid="panel-tool-geo-audit"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="panel-tool-geo-audit"]')).toHaveLength(1);

    flushSync(() => overlay.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector("[data-panel-tool-full-screen-overlay]")).toBeNull();
    expect(document.querySelector("[data-panel-tool-full-screen]")).not.toBeNull();
  });
});
