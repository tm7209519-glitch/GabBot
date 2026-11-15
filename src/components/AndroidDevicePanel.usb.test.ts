// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AndroidDeviceStatus, AndroidUsbDevice } from "@/types/ogb";
import { AndroidDevicePanel, androidChannel, useAndroidUsbDevices, resetAndroidChannelForTests, type AndroidUsbDevicesStatus } from "./AndroidDevicePanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/page-visible", () => ({ usePageVisible: () => true }));

const PHONE: AndroidUsbDevice = { serial: "p1", state: "device", connection: "usb", model: "Pixel" };

let root: Root | null = null;
let latest: AndroidUsbDevicesStatus;

function Probe() {
  latest = useAndroidUsbDevices();
  return null;
}

/** Mounts the hook and flushes its initial async refresh. */
async function draw() {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(Probe));
    await Promise.resolve();
    await Promise.resolve();
  });
}

function bridge(status: () => Promise<unknown>) {
  vi.stubGlobal("ogb", {
    androidDevice: {
      status,
      frame: async () => ({ serial: "", dataUrl: "" }),
      input: async () => {},
    },
  });
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  // The channel is cached per module, so a bridge stubbed by one test would otherwise be reused by the next.
  resetAndroidChannelForTests();
  vi.useRealTimers();
});

describe("useAndroidUsbDevices", () => {
  it("leaves the first check unscanned until it resolves", async () => {
    bridge(() => new Promise(() => {}));
    await draw();
    expect(latest).toMatchObject({ scanned: false, devices: [] });
    expect(latest.reasonCode).toBeUndefined();
  });

  it("falls back to the server over HTTP when there is no bridge", async () => {
    vi.stubGlobal("ogb", undefined);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      calls.push(input);
      return new Response(JSON.stringify({ available: true, devices: [PHONE] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    await draw();
    expect(calls).toEqual(["/api/android/status"]);
    expect(latest.scanned).toBe(true);
    expect(latest.reasonCode).toBeUndefined();
    expect(latest.devices.map((device) => device.serial)).toEqual(["p1"]);
  });

  it("keeps the failure reason when the server itself is unreachable", async () => {
    vi.stubGlobal("ogb", undefined);
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await draw();
    expect(latest).toMatchObject({ scanned: true, devices: [], reasonCode: "adb-failed" });
  });

  it("marks a failed check scanned but keeps the failure reason", async () => {
    bridge(async () => {
      throw new Error("adb exited 1");
    });
    await draw();
    expect(latest).toMatchObject({ scanned: true, devices: [], reasonCode: "adb-failed" });
  });

  it("passes a native adb-unavailable result through with its reason", async () => {
    bridge(async () => ({ available: false, reasonCode: "adb-unavailable", devices: [] }));
    await draw();
    expect(latest).toMatchObject({ scanned: true, devices: [], reasonCode: "adb-unavailable" });
  });

  it("confirms a successful check, devices or none", async () => {
    bridge(async () => ({ available: true, devices: [{ serial: "p1", state: "device", connection: "usb", model: "Pixel" }] }));
    await draw();
    expect(latest.scanned).toBe(true);
    expect(latest.reasonCode).toBeUndefined();
    expect(latest.devices.map((device) => device.serial)).toEqual(["p1"]);
  });

  it("keeps the newest answer when an older check answers late", async () => {    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const answers: Array<(status: unknown) => void> = [];
    bridge(() => new Promise((resolve) => answers.push(resolve)));
    await draw();
    expect(answers).toHaveLength(1);

    // The next poll starts while the first check is still unanswered.
    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(answers).toHaveLength(2);

    // The newer check lands first and finds the phone.
    await act(async () => {
      answers[1]({ available: true, devices: [PHONE] });
      await Promise.resolve();
    });
    expect(latest.devices.map((device) => device.serial)).toEqual(["p1"]);

    // The older, superseded answer must not erase it.
    await act(async () => {
      answers[0]({ available: true, devices: [] });
      await Promise.resolve();
    });
    expect(latest.devices.map((device) => device.serial)).toEqual(["p1"]);
  });
});

describe("androidChannel", () => {
  it("hands over to a bridge that appears after an HTTP read, and holds the same object while it stays", async () => {
    vi.stubGlobal("ogb", undefined);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      calls.push(input);
      return new Response(JSON.stringify({ available: true, devices: [PHONE] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const overHttp = androidChannel();
    await overHttp!.status();
    expect(calls).toEqual(["/api/android/status"]);

    // The desktop shell attaches: the module must stop talking to HTTP.
    const bridged: string[] = [];
    bridge(async () => {
      bridged.push("bridge");
      return { available: true, devices: [PHONE] };
    });
    const channel = androidChannel();
    expect(channel).not.toBe(overHttp);
    await channel!.status();
    expect(bridged).toEqual(["bridge"]);
    expect(calls).toEqual(["/api/android/status"]);

    // An unchanged read returns the identical object, so panel effects do not restart.
    expect(androidChannel()).toBe(channel);
  });

  it("posts input to the serial's encoded path", async () => {
    vi.stubGlobal("ogb", undefined);
    const seen: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      seen.push({ url: input, method: init?.method, body: init?.body as string });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    await androidChannel()!.input("127.0.0.1:5555", { type: "key", key: "home" });
    expect(seen[0]!.url).toBe("/api/android/input/127.0.0.1%3A5555");
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.body).toBe('{"type":"key","key":"home"}');
  });

  it("addresses one bot's own phone when given a bot id", async () => {
    vi.stubGlobal("ogb", undefined);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      calls.push(input);
      return new Response(JSON.stringify({ available: true, devices: [PHONE] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    await androidChannel("bot-7")!.status();
    await androidChannel("bot-7")!.input("172.31.0.2:5555", { type: "key", key: "home" });
    expect(calls).toEqual([
      "/api/bots/bot-7/android/status",
      "/api/bots/bot-7/android/input/172.31.0.2%3A5555",
    ]);
    // Each bot keeps its own channel; asking twice for the same bot reuses it.
    expect(androidChannel("bot-7")).toBe(androidChannel("bot-7"));
    expect(androidChannel("bot-8")).not.toBe(androidChannel("bot-7"));
  });

  it("surfaces the server's own error text", async () => {
    vi.stubGlobal("ogb", undefined);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "Unsupported Android key" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    }));
    await expect(androidChannel()!.input("p1", { type: "key", key: "nope" })).rejects.toThrow("Unsupported Android key");
  });

  it("starts a bot's own phone through that bot's route", async () => {
    vi.stubGlobal("ogb", undefined);
    const seen: Array<{ url: string; method?: string }> = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      seen.push({ url: input, method: init?.method });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    });
    await androidChannel("bot-7")!.start();
    expect(seen).toEqual([{ url: "/api/bots/bot-7/android/start", method: "POST" }]);
  });

  it("does not pretend the desktop shell can start a phone", async () => {
    bridge(async () => ({ available: true, devices: [PHONE] }));
    // Over the bridge the phone is a handset on a cable: there is no container for this side to start.
    await expect(androidChannel()!.start()).rejects.toThrow("Only a browser on this computer can start a phone");
  });
});

describe("AndroidDevicePanel", () => {
  /** The phone of a bot on this computer: a container, not a handset, so it answers offline until started. */
  const OWN_PHONE = (running: boolean, state: string): AndroidDeviceStatus => ({
    available: true,
    container: "omb-android-e1200819a449ab2e",
    running,
    devices: [{ serial: "172.31.226.34:5555", state, connection: "network", model: "ReDroid (this bot's phone)" }],
  });
  const draw = (status: AndroidDeviceStatus) =>
    renderToStaticMarkup(createElement(AndroidDevicePanel, { status, botId: "bot-7" }));

  it("offers to start a stopped phone instead of asking for a USB cable", () => {
    const html = draw(OWN_PHONE(false, "offline"));
    expect(html).toContain("Start phone");
    expect(html).toContain("This bot&#x27;s phone is stopped");
    // Nothing here can be fixed by re-plugging or enabling USB debugging.
    expect(html).not.toContain("USB cable");
    expect(html).not.toContain("USB debugging");
    expect(html).not.toContain("First-time USB setup");
  });

  it("waits for a phone that is booting rather than offering to start it twice", () => {
    const html = draw(OWN_PHONE(true, "offline"));
    expect(html).toContain("starting up");
    expect(html).not.toContain("Start phone");
  });

  it("keeps the USB guidance for a handset on a cable", () => {
    const html = draw({ available: true, devices: [{ serial: "USB123", state: "offline", connection: "usb", model: "Pixel 8" }] });
    expect(html).toContain("Reconnect the USB cable");
    expect(html).toContain("First-time USB setup");
    expect(html).not.toContain("Start phone");
  });
});
