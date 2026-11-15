// The browser's way into the Android panel: the same status/frame/input the desktop shell takes over its preload
// bridge, answered over HTTP from the adb work in server/drivers/phone-proxy.ts. What matters here is the boundary
// (this computer only) and the input checks, so adb itself is mocked.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { PASS, dispatchRoutes } from "./table.ts";
import { adbDeviceInput, androidAllowed, createAndroidRoutes } from "./android.ts";

const adb = vi.hoisted(() => ({
  devices: [] as Array<{ serial: string; state: string; model: string; connection: string }>,
  binary: "/fake/adb" as string | null,
  calls: [] as string[][],
  png: Buffer.alloc(0) as Buffer,
  ready: "redroid" as string,
  fail: null as Error | null,
}));

vi.mock("../drivers/phone-proxy.ts", () => ({
  KEYCODES: { back: "KEYCODE_BACK", home: "KEYCODE_HOME", recent: "KEYCODE_APP_SWITCH" },
  resolveAdbPath: () => adb.binary,
  connectedDevices: async () => {
    if (adb.fail) throw adb.fail;
    return adb.devices;
  },
  readySerial: async () => adb.ready,
  onDevice: async (_serial: string, args: string[]) => {
    adb.calls.push(args);
    return adb.png;
  },
}));

const servers: Server[] = [];
afterEach(async () => {
  adb.devices = [];
  adb.binary = "/fake/adb";
  adb.calls = [];
  adb.png = Buffer.alloc(0);
  adb.ready = "redroid";
  adb.fail = null;
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

/** A real 720x1280 frame is ~700KB; the route only checks the signature and a minimum length. */
function pngFrame(): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, Buffer.alloc(2_048, 7)]);
}

async function serve(auth: unknown = { kind: "loopback", scopes: ["admin", "client"] }) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes([createAndroidRoutes()], {
      req, res, url, path: url.pathname, method: req.method ?? "GET", auth: auth as never, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    get: (path: string) => fetch(`${base}${path}`),
    post: (path: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
      fetch(`${base}${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }),
  };
}

const SERIAL = "127.0.0.1:5555";
const encoded = encodeURIComponent(SERIAL);

describe("/api/android", () => {
  it("answers which Android devices adb sees", async () => {
    adb.devices = [{ serial: SERIAL, state: "device", model: "redroid14 x86 64 only", connection: "network" }];
    const { get } = await serve();
    expect(await (await get("/api/android/status")).json()).toEqual({
      available: true,
      devices: [{ serial: SERIAL, state: "device", model: "redroid14 x86 64 only", connection: "network" }],
    });
  });

  it("reports adb itself as missing rather than failing the request", async () => {
    adb.binary = null;
    const { get } = await serve();
    const body = await (await get("/api/android/status")).json() as { available: boolean; reasonCode: string };
    expect(body.available).toBe(false);
    expect(body.reasonCode).toBe("adb-unavailable");
  });

  it("reports a failing adb as adb-failed with its reason", async () => {
    adb.fail = new Error("adb server is out of date");
    const { get } = await serve();
    const body = await (await get("/api/android/status")).json() as { available: boolean; reasonCode: string; message: string };
    expect(body).toMatchObject({ available: false, reasonCode: "adb-failed" });
    expect(body.message).toContain("out of date");
  });

  it("serves the screen as a PNG", async () => {
    adb.png = pngFrame();
    const { get } = await serve();
    const response = await get(`/api/android/frame/${encoded}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(adb.calls).toEqual([["exec-out", "screencap", "-p"]]);
  });

  it("refuses a capture that is not a PNG", async () => {
    adb.png = Buffer.from("not a png at all");
    const { get } = await serve();
    const response = await get(`/api/android/frame/${encoded}`);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("invalid screen capture") });
  });

  it("turns unit coordinates into device pixels for a tap", async () => {
    const { post } = await serve();
    const response = await post(`/api/android/input/${encoded}`, { type: "tap", x: 0.5, y: 0.25, width: 720, height: 1280 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(adb.calls).toEqual([["shell", "input", "tap", "360", "320"]]);
  });

  it("swipes with a clamped duration", async () => {
    const { post } = await serve();
    await post(`/api/android/input/${encoded}`, {
      type: "swipe", fromX: 0.5, fromY: 0.8, toX: 0.5, toY: 0.2, durationMs: 9_000, width: 720, height: 1280,
    });
    expect(adb.calls).toEqual([["shell", "input", "swipe", "360", "1024", "360", "256", "1500"]]);
  });

  it("sends navigation keys by keycode", async () => {
    const { post } = await serve();
    await post(`/api/android/input/${encoded}`, { type: "key", key: "home" });
    expect(adb.calls).toEqual([["shell", "input", "keyevent", "KEYCODE_HOME"]]);
  });

  it("escapes spaces when typing text", async () => {
    const { post } = await serve();
    await post(`/api/android/input/${encoded}`, { type: "text", text: "hi there" });
    expect(adb.calls).toEqual([["shell", "input", "text", "hi%sthere"]]);
  });

  it("rejects input the panel should never send", async () => {
    const { post } = await serve();
    const cases: Array<[string, unknown]> = [
      ["coordinates outside 0..1", { type: "tap", x: 9, y: 0.5, width: 720, height: 1280 }],
      ["an absurd screen size", { type: "tap", x: 0.5, y: 0.5, width: 99, height: 1280 }],
      ["an unknown key", { type: "key", key: "boom" }],
      ["text with characters adb cannot type", { type: "text", text: "中文" }],
      ["empty text", { type: "text", text: "" }],
      ["an unknown input type", { type: "wiggle" }],
      ["no payload at all", null],
    ];
    for (const [label, body] of cases) {
      const response = await post(`/api/android/input/${encoded}`, body);
      expect(response.status, label).toBe(400);
      expect(adb.calls, label).toEqual([]);
    }
  });

  it("requires JSON on input", async () => {
    const { post } = await serve();
    const response = await post(`/api/android/input/${encoded}`, '{"type":"key","key":"home"}', {});
    expect(response.status).toBe(415);
    expect(adb.calls).toEqual([]);
  });

  it("keeps adb to this computer: a Cloud home, a signed-in browser elsewhere, and a hosted workspace never reach it", async () => {
    const auths: Array<[string, unknown]> = [
      ["a signed-in session", { kind: "session", session: {}, via: "cookie", scopes: ["admin", "client"] }],
      ["a MausBot Cloud home", { kind: "loopback", scopes: ["client"], trust: "service" }],
      ["a hosted workspace", { kind: "loopback", scopes: ["client"], trust: "service" }],
    ];
    for (const [label, auth] of auths) {
      const { get, post } = await serve(auth);
      for (const [name, response] of [
        ["status", await get("/api/android/status")],
        ["frame", await get(`/api/android/frame/${encoded}`)],
        ["input", await post(`/api/android/input/${encoded}`, { type: "key", key: "home" })],
      ] as const) {
        expect(response.status, `${label}: ${name}`).toBe(403);
      }
      expect(adb.calls, label).toEqual([]);
    }
  });

  it("passes every other path through untouched", async () => {
    const route = createAndroidRoutes();
    const out = await route({ path: "/api/bots", method: "GET" } as never);
    expect(out).toBe(PASS);
  });
});

describe("/api/bots/:id/android", () => {
  const BOT = "bot-1";
  const BOT_SERIAL = "172.31.0.2:5555";

  /** The per-bot manager as the route sees it: one phone per bot, started on demand. */
  function phones(overrides: Partial<Record<"state" | "ensure" | "stop", unknown>> = {}) {
    const started: string[] = [];
    const touched: string[] = [];
    return {
      started,
      touched,
      manager: {
        state: async () => ({
          botId: BOT, container: "omb-android-abc", network: "omb-android", serial: BOT_SERIAL,
          status: "running" as const, ready: true,
        }),
        ensure: async () => ({
          botId: BOT, container: "omb-android-abc", network: "omb-android", serial: BOT_SERIAL,
          status: "running" as const, ready: true,
        }),
        stop: async (botId: string) => { started.push(botId); },
        touch: (botId: string) => { touched.push(botId); },
        ...overrides,
      } as never,
    };
  }

  async function serveBot(manager: unknown, auth: unknown = { kind: "loopback", scopes: ["admin", "client"] }) {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const handled = await dispatchRoutes([createAndroidRoutes(manager as never)], {
        req, res, url, path: url.pathname, method: req.method ?? "GET", auth: auth as never, json, readBody,
      });
      if (!handled) json(res, 404, { from: "inline routes" });
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return {
      get: (path: string) => fetch(`${base}${path}`),
      post: (path: string, body: unknown = {}) =>
        fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    };
  }

  it("reports this bot's own phone, not whatever adb happens to hold", async () => {
    const { manager, touched } = phones();
    const { get } = await serveBot(manager);
    expect(await (await get(`/api/bots/${BOT}/android/status`)).json()).toEqual({
      available: true,
      devices: [{ serial: BOT_SERIAL, state: "device", connection: "network", model: "ReDroid (this bot's phone)" }],
      container: "omb-android-abc",
      running: true,
    });
    expect(touched).toEqual([BOT]);
  });

  it("starts the bot's phone on demand", async () => {
    const { manager } = phones();
    const { post } = await serveBot(manager);
    expect(await (await post(`/api/bots/${BOT}/android/start`)).json()).toEqual({ ok: true, serial: BOT_SERIAL, ready: true });
  });

  it("stops the bot's phone", async () => {
    const { manager, started } = phones();
    const { post } = await serveBot(manager);
    expect(await (await post(`/api/bots/${BOT}/android/stop`)).json()).toEqual({ ok: true });
    expect(started).toEqual([BOT]);
  });

  it("takes a frame and input through the bot's own serial", async () => {
    adb.png = pngFrame();
    const { manager } = phones();
    const server = await serveBot(manager);
    const frame = await server.get(`/api/bots/${BOT}/android/frame/${encodeURIComponent(BOT_SERIAL)}`);
    expect(frame.status).toBe(200);
    const input = await server.post(`/api/bots/${BOT}/android/input/${encodeURIComponent(BOT_SERIAL)}`, { type: "key", key: "home" });
    expect(input.status).toBe(200);
    expect(adb.calls).toEqual([["exec-out", "screencap", "-p"], ["shell", "input", "keyevent", "KEYCODE_HOME"]]);
  });

  it("refuses a per-bot request from anywhere but this computer", async () => {
    const { manager } = phones();
    const { get } = await serveBot(manager, { kind: "loopback", scopes: ["client"], trust: "service" });
    expect((await get(`/api/bots/${BOT}/android/status`)).status).toBe(403);
  });

  it("says the phone is unavailable when this server has no manager", async () => {
    const { get } = await serveBot(undefined);
    expect(await (await get(`/api/bots/${BOT}/android/status`)).json()).toMatchObject({
      available: false, reasonCode: "adb-unavailable", devices: [],
    });
  });
});

describe("androidAllowed", () => {
  it("takes an owner's browser on this machine and a paired phone's companion loopback", () => {
    expect(androidAllowed({ kind: "loopback", scopes: ["admin", "client"] })).toBe(true);
    expect(androidAllowed({ kind: "loopback", scopes: ["admin", "client"], companionDevice: "phone-1" })).toBe(true);
  });

  it("refuses a service-trust loopback and any session", () => {
    expect(androidAllowed({ kind: "loopback", scopes: ["client"], trust: "service" })).toBe(false);
    expect(androidAllowed({ kind: "session" } as never)).toBe(false);
  });
});

describe("adbDeviceInput", () => {
  it("refuses a tap with no unit coordinates", async () => {
    await expect(adbDeviceInput(SERIAL, { type: "tap" })).rejects.toThrow("Invalid Android coordinates");
  });
});
