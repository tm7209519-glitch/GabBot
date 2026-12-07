// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AndroidDeviceStatus, AndroidUsbDevice } from "@/types/ogb";
import type { AppState, Bot, InstanceInfo } from "@/state/store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => true, setAdvancedMode: () => {} }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("./CloudScreenPreview", () => ({ CloudScreenPreview: () => null }));
const androidPanel = vi.hoisted(() => ({ props: undefined as { status: AndroidDeviceStatus; botId?: string; serverPhones?: boolean } | undefined }));
vi.mock("./AndroidDevicePanel", async (importOriginal) => ({
  ...await importOriginal<typeof import("./AndroidDevicePanel")>(),
  AndroidDevicePanel: (props: NonNullable<typeof androidPanel.props>) => {
    androidPanel.props = props;
    return null;
  },
}));
vi.mock("./BrowserPanel", () => ({ BrowserPanel: () => null }));
vi.mock("./CloudBackendPicker", () => ({ CloudBackendPicker: () => null }));
vi.mock("./bot-settings/RoutinesSection", () => ({ RoutinesSection: () => null }));
vi.mock("./data/DataPanel", () => ({ DataPanel: () => createElement("div", { "data-testid": "data-panel" }) }));
const panelViewStore = vi.hoisted(() => ({ current: "computer" }));
// The panel keeps each bot's tab in localStorage and now prefers it over the automatic tab, so these cases seed it.
const storedViews = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/computer-panel-view", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/computer-panel-view")>(),
  hasStoredPanelView: (_botId: string) => storedViews.has(_botId),
  readComputerPanelView: () => panelViewStore.current,
  writeComputerPanelView: (_botId: string, view: string) => {
    panelViewStore.current = view;
    storedViews.set(_botId, view);
  },
}));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: async (path: string) => {
    if (path.startsWith("/api/bots/scout/computer/control")) return { held: false, helpReason: null };
    if (path.startsWith("/api/bots/scout/computer?")) return { surface: "cloud", backend: "box", configured: true, box: { boxId: "bx_23456789", state: "ready" } };
    return {};
  },
}));

const { ComputerPanel } = await import("./ComputerPanel");
const { BotEditorStore, initialState } = await import("@/state/store");

const PHONE: AndroidUsbDevice = { serial: "p1", state: "device", connection: "usb", model: "Pixel" };
const BOT_ID = "scout";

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
let features: NonNullable<AppState["config"]>["features"];
const value = (request?: AppState["computerViewRequest"]): Parameters<typeof BotEditorStore>[0]["value"] => ({
  state: { ...initialState, instances: [engine("claude"), engine("codex")], ...(request ? { computerViewRequest: request } : {}), config: { box: { configured: true }, features } as AppState["config"] } as AppState,
  dispatch: vi.fn(),
  flushBotPatches: async () => null,
  refreshInstances: async () => {},
  refreshModels: async () => {},
});
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const open = async (bot: Bot, request?: AppState["computerViewRequest"]) => {
  if (!root) {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  flushSync(() => root!.render(createElement(BotEditorStore, { value: value(request), children: createElement(ComputerPanel, { bot }) })));
  await settle();
};
/** Drops the panel, so the next case starts from a fresh mount. */
const close = () => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
};
const selectedTab = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="computer-tabs"] button')]
  .find((candidate) => candidate.getAttribute("aria-selected") === "true" || candidate.getAttribute("aria-pressed") === "true")?.textContent?.trim();

/** The desktop app's answer to an adb check, and the server's answer to its phone list. */
function hosts(serverPhones: AndroidDeviceStatus, desktopPhones: AndroidDeviceStatus = { available: true, devices: [] }) {
  const bridge = { status: vi.fn(async () => desktopPhones), frame: async () => ({ serial: "", dataUrl: "" }), input: async () => {} };
  // The bot's own phones, not the machine's: without this the phone tab is not this bot's to show.
  const assigned = Array.isArray(serverPhones.devices) && serverPhones.devices.length > 0
    ? { available: true, phones: serverPhones.devices.map((device) => ({ ...device, boundBotIds: [BOT_ID] })) }
    : { available: true, phones: [] };
  const fetch = vi.fn(async (_path: string) => {
    const body = _path.startsWith("/api/physical-phones") ? assigned
      : _path.includes("/physical-phone") ? { serial: assigned.phones[0]?.serial ?? null }
      : serverPhones;
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("ogb", { androidDevice: bridge });
  vi.stubGlobal("fetch", fetch);
  return { bridge, asked: () => fetch.mock.calls.map(([path]) => path) };
}

/** An adb check that never answers, leaving discovery unfinished. */
const pendingCheck = () => new Promise<AndroidDeviceStatus>(() => {});
/**
 * Points the native bridge at an answer and re-renders, restarting the poll.
 *
 * `serial` is what the server says this bot was assigned — the phone tab is the bot's own, so a case that expects the tab
 * passes it, and a case about adb alone leaves it null.
 */
async function check(bot: Bot, status: () => Promise<AndroidDeviceStatus>, serial: string | null = PHONE.serial) {
  vi.stubGlobal("ogb", {
    androidDevice: {
      status,
      frame: async () => ({ serial: "", dataUrl: "" }),
      input: async () => {},
    },
  });
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    const route = String(path);
    const body = route.startsWith("/api/physical-phones")
      ? { available: true, phones: serial ? [{ serial, link: "usb", state: "device", model: "Pixel", boundBotIds: [BOT_ID] }] : [] }
      : route.includes("/physical-phone")
        ? { serial }
        : {};
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }));
  await open(bot);
}

afterEach(() => {
  close();
  vi.unstubAllGlobals();
  panelViewStore.current = "computer";
  features = undefined;
  androidPanel.props = undefined;
});

describe("Computer panel Android tab", () => {
  it("keeps a stored Android view until device discovery completes", async () => {
    panelViewStore.current = "android";
    await check(makeBot(), pendingCheck);
    // Discovery pending: the render falls back, but nothing persists.
    expect(selectedTab()).toBe("Screen");
    expect(panelViewStore.current).toBe("android");

    // Discovery completed with no device: the fallback persists.
    await check(makeBot(), async () => ({ available: true, devices: [] }));
    expect(panelViewStore.current).toBe("computer");
  });

  it("does not persist the fallback from a failed or unavailable adb check", async () => {
    for (const reasonCode of ["adb-failed", "adb-unavailable"] as const) {
      panelViewStore.current = "android";
      await check(makeBot(), reasonCode === "adb-failed"
        ? async () => { throw new Error("adb exited 1"); }
        : async () => ({ available: false, reasonCode, devices: [] }));
      // An adb failure or a missing adb also yields an empty list, but
      // proves nothing: the stored "android" view survives.
      expect(panelViewStore.current).toBe("android");

      // A later successful poll really answers: the no-device result persists.
      await check(makeBot(), async () => ({ available: true, devices: [] }));
      expect(panelViewStore.current).toBe("computer");

      close();
    }
  });

  it("keeps the stored view through a failure after a successful device check", async () => {
    panelViewStore.current = "android";
    await check(makeBot(), async () => ({ available: true, devices: [PHONE] }));
    // Connected: nothing to fall back to, nothing persists.
    expect(selectedTab()).toBe("Phone");
    expect(panelViewStore.current).toBe("android");

    // A transient adb failure is not a disconnect, even after a success.
    await check(makeBot(), async () => { throw new Error("adb exited 1"); });
    expect(panelViewStore.current).toBe("android");

    // The unplug is confirmed once a check succeeds with an empty list.
    await check(makeBot(), async () => ({ available: true, devices: [] }));
    expect(panelViewStore.current).toBe("computer");
  });

  it("keeps the view a focus effect persisted when the check finishes in the same commit", async () => {
    panelViewStore.current = "android";
    let resolveScan: (status: AndroidDeviceStatus) => void = () => {};
    vi.stubGlobal("ogb", {
      androidDevice: {
        status: () => new Promise<AndroidDeviceStatus>((resolve) => { resolveScan = resolve; }),
        frame: async () => ({ serial: "", dataUrl: "" }),
        input: async () => {},
      },
    });
    const bot = makeBot();
    await open(bot);
    // The check is still unanswered, so nothing may persist yet.
    expect(panelViewStore.current).toBe("android");

    // The focus and the finished check land in one commit: the fallback must
    // read the newer persisted view, not the one this render was built with.
    await act(async () => {
      const focused = value();
      focused.state = { ...focused.state, dataResultFocus: { botId: bot.id, id: "card", requestId: 1, consumed: false } };
      root!.render(createElement(BotEditorStore, { value: focused, children: createElement(ComputerPanel, { bot }) }));
      resolveScan({ available: true, devices: [] });
    });
    expect(panelViewStore.current).toBe("data");
    expect(selectedTab()).toBe("Data");
  });

  it("shows the server's phones while features.usbPhoneTakeover is on", async () => {
    features = { skillAuthoring: true, usbPhoneTakeover: true };
    // This bot was left on its phone: the panel prefers a tab it has seen over the automatic one.
    panelViewStore.current = "android";
    storedViews.set("scout", "android");
    const { bridge, asked } = hosts({ available: true, devices: [PHONE] });
    await open(makeBot());

    expect(asked()).toContain("/api/usb-phones");
    expect(asked()).toContain("/api/bots/scout/physical-phone");
    expect(bridge.status).not.toHaveBeenCalled();
    expect(selectedTab()).toBe("Phone");
    expect(androidPanel.props).toEqual({ status: { available: true, devices: [PHONE], scanned: true }, botId: "scout", serverPhones: true });
  });

  it("keeps the stored Android view when the server's phone list fails, and leaves it once the server has no phone", async () => {
    features = { skillAuthoring: true, usbPhoneTakeover: true };
    panelViewStore.current = "android";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "adb timed out" }), { status: 500 })));
    await open(makeBot());
    expect(panelViewStore.current).toBe("android");

    close();

    hosts({ available: true, devices: [] });

    await open(makeBot());
    expect(panelViewStore.current).toBe("computer");
  });

  it("opens the phone when the map asks for the phone, even on a bot whose desktop is a browser", async () => {
    // The map names the tab its card stands for; a bot whose own computer setting is "browser" must not win over that.
    const bot = makeBot({ computer: "browser" } as Partial<Bot>);
    const { bridge } = hosts({ available: true, devices: [PHONE] }, { available: true, devices: [PHONE] });
    expect(bridge).toBeDefined();
    await check(bot, async () => ({ available: true, devices: [PHONE] }));
    await open(bot, { botId: bot.id, view: "android", requestId: 1, consumed: false });
    expect(selectedTab()).toBe("Phone");
  });
  it("comes back to the screen tab a bot was left on, not to its automatic browser", async () => {
    // The bot's own computer setting says browser; the person last left this bot on Screen. Coming back must land there.
    features = { skillAuthoring: true, usbPhoneTakeover: false };
    const bot = makeBot({ computer: "browser" } as Partial<Bot>);
    panelViewStore.current = "computer";
    storedViews.set(bot.id, "computer");
    await check(bot, async () => ({ available: true, devices: [PHONE] }));

    expect(selectedTab()).toBe("Screen");
  });
  it("offers no phone tab to a bot the person assigned no phone", async () => {
    // A cable is plugged in and adb answers, but this bot was given nothing: the tab is not its to show.
    panelViewStore.current = "android";
    await check(makeBot(), async () => ({ available: true, devices: [PHONE] }), null);

    expect(selectedTab()).toBe("Screen");
    expect(androidPanel.props).toBeUndefined();
    // A stored phone view is cleaned up, so the next visit starts where the bot can actually go.
    expect(panelViewStore.current).toBe("computer");
  });
  it("shows the desktop app's phones while features.usbPhoneTakeover is off", async () => {
    features = { skillAuthoring: true, usbPhoneTakeover: false };
    panelViewStore.current = "android";
    // This bot has a phone; the case is about which channel reads it, not about the assignment.
    const { bridge, asked } = hosts({ available: true, devices: [PHONE] }, { available: true, devices: [PHONE] });
    await open(makeBot());

    expect(asked()).toContain("/api/bots/scout/physical-phone");
    expect(bridge.status).toHaveBeenCalled();
    expect(androidPanel.props).toEqual({ status: { available: true, devices: [PHONE], scanned: true }, botId: "scout", serverPhones: false });
  });
});
