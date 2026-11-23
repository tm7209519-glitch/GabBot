// The real-phone stream route's refusals: what happens before any WebSocket exists. The session itself (scrcpy, video,
// input) is the hub's business and is covered by server/routes/phone-screen.test.ts, which this lane reuses.
import { describe, expect, it, vi } from "vitest";

import { json } from "../harness/http.ts";
import { PASS } from "./table.ts";
import { createPhysicalScreenRoutes, parseGesture } from "./physical-screen.ts";

const state = vi.hoisted(() => ({ adb: "/usr/bin/adb" as string | null, deviceState: "device" as string, sameOrigin: true }));

vi.mock("../drivers/phone-proxy.ts", () => ({ resolveAdbPath: () => state.adb }));
vi.mock("../request-auth.ts", () => ({ isSameOrigin: () => state.sameOrigin }));
vi.mock("./android.ts", () => ({ androidAllowed: (auth: { kind: string }) => auth.kind === "loopback" }));
/** The bot lane: one bound bot whose phone never answers a profile, which is enough to exercise the route. */
vi.mock("../physical-phones.ts", () => ({
  isPhysicalSerial: (serial: string) => /^[A-Za-z0-9][\w.:-]{0,63}$/.test(serial),
  sharedPhysicalPhones: () => ({
    serialFor: (botId: string) => (botId === "bound" ? "SERIAL1" : null),
    profile: async () => null,
  }),
}));
vi.mock("../phone-screen/session.ts", () => ({ runAdb: async () => `${state.deviceState}\n` }));
vi.mock("../phone-screen/scrcpy-server-file.ts", () => ({ ensureScrcpyServer: async () => "/tmp/scrcpy-server" }));
vi.mock("../phone-screen/hold.ts", () => ({
  createPhoneHold: () => ({ held: false, take() {}, release() {}, used() {}, watched() {}, wait: async () => "free", stop() {} }),
}));
vi.mock("../phone-screen/hub.ts", () => ({
  ADB_MISSING: "adb was not found on the server.",
  createPhoneScreenHub: () => ({
    watch: () => () => {}, input: () => {}, liftAll: () => {}, sendRaw: () => true,
    videoSize: () => undefined, closeAll: async () => {},
  }),
}));

type Answer = { status?: number; body?: string; passed?: boolean };

function serve(options: { known?: (serial: string) => boolean; pending?: boolean; method?: string; path?: string; adbPath?: () => string | null; body?: unknown; auth?: { kind: string } } = {}) {
  const routes = createPhysicalScreenRoutes({
    upgrades: {
      route: () => {},
      pending: () => (options.pending === false ? undefined : { socket: { destroyed: false }, head: Buffer.alloc(0), release() {} }),
    } as never,
    known: options.known ?? (() => true),
    dataDir: "/tmp",
    ...(options.adbPath ? { adbPath: options.adbPath } : {}),
  });

  const answer: Answer = {};
  const res = {
    setHeader: () => res,
    writeHead(status: number) { answer.status = status; return res; },
    end(body?: string) { answer.body = body; return res; },
    detachSocket: () => {},
  };
  const ctx = {
    req: { headers: { "content-type": "application/json" } },
    res,
    url: new URL("http://localhost/"),
    path: options.path ?? "/api/physical-phones/R58M12ABCDE/stream",
    method: options.method ?? "GET",
    auth: options.auth ?? { kind: "loopback" },
    json,
    readBody: async () => options.body ?? {},
  };
  return { routes, ctx, answer };
}

describe("the bot gesture route", () => {
  const GESTURE = "/api/physical-gesture/bound";

  it("refuses a bot that has no real phone bound to it", async () => {
    const { routes, ctx, answer } = serve({ path: "/api/physical-gesture/loose", method: "POST", body: { type: "tap", x: 1, y: 2 } });
    await routes.route(ctx as never);
    expect(answer.status).toBe(404);
  });

  it("refuses a body that is not a gesture", async () => {
    const { routes, ctx, answer } = serve({ path: GESTURE, method: "POST", body: { type: "tap", x: "left" } });
    await routes.route(ctx as never);
    expect(answer.status).toBe(400);
  });

  it("takes only a POST, and only from this computer", async () => {
    const wrongMethod = serve({ path: GESTURE, method: "GET" });
    await wrongMethod.routes.route(wrongMethod.ctx as never);
    expect(wrongMethod.answer.status).toBe(405);

    const offMachine = serve({ path: GESTURE, method: "POST", body: { type: "tap", x: 1, y: 2 }, auth: { kind: "session" } });
    await offMachine.routes.route(offMachine.ctx as never);
    expect(offMachine.answer.status).toBe(403);
  });

  it("answers 409, not an error, when the phone cannot take the gesture: the driver then falls back to adb", async () => {
    // The mocked phone answers no profile, so the gesture cannot be planned — exactly the case that must not break a
    // bot's tools.
    const { routes, ctx, answer } = serve({ path: GESTURE, method: "POST", body: { type: "swipe", fromX: 1, fromY: 2, toX: 3, toY: 4 } });
    await routes.route(ctx as never);
    expect(answer.status).toBe(409);
  });
});

describe("parseGesture", () => {
  it("takes a tap and a swipe the way the driver sends them", () => {
    expect(parseGesture({ type: "tap", x: 540, y: 1_200 })).toEqual({ type: "tap", x: 540, y: 1_200 });
    expect(parseGesture({ type: "swipe", fromX: 1, fromY: 2, toX: 3, toY: 4 }))
      .toEqual({ type: "swipe", fromX: 1, fromY: 2, toX: 3, toY: 4 });
  });

  it("takes a batch of gestures, and refuses the shapes that would let one request run away", () => {
    const steps = [
      { type: "tap", x: 10, y: 20 },
      { type: "swipe", fromX: 1, fromY: 2, toX: 3, toY: 4 },
      { type: "text", text: "hi" },
    ];
    expect(parseGesture({ type: "batch", steps })).toEqual({ type: "batch", steps });

    expect(parseGesture({ type: "batch", steps: [] })).toBeNull();
    expect(parseGesture({ type: "batch", steps: Array.from({ length: 11 }, () => ({ type: "tap", x: 1, y: 1 })) })).toBeNull();
    // A nested batch would queue unbounded work behind a single await.
    expect(parseGesture({ type: "batch", steps: [{ type: "batch", steps }] })).toBeNull();
    expect(parseGesture({ type: "batch", steps: [{ type: "tap", x: "no" }] })).toBeNull();
  });
  it("refuses coordinates outside the panel, which adb used to reject too", () => {
    expect(parseGesture({ type: "tap", x: -1, y: 0 })).toBeNull();
    expect(parseGesture({ type: "tap", x: 20_000, y: 0 })).toBeNull();
    expect(parseGesture({ type: "swipe", fromX: 1 })).toBeNull();
    expect(parseGesture({ type: "jump" })).toBeNull();
    expect(parseGesture(null)).toBeNull();
  });
});

describe("the real-phone stream route", () => {

  it("ignores a path that is not this lane's", async () => {
    state.adb = "/usr/bin/adb";
    state.deviceState = "device";
    state.sameOrigin = true;
    const { routes, ctx } = serve({ path: "/api/usb-phones/p1/stream" });
    expect(await routes.route(ctx as never)).toBe(PASS);
  });

  it("refuses a serial this computer never paired", async () => {
    const { routes, ctx, answer } = serve({ known: () => false });
    await routes.route(ctx as never);
    expect(answer.status).toBe(404);
  });

  it("takes only a GET, because an upgrade is one", async () => {
    const { routes, ctx, answer } = serve({ method: "POST" });
    await routes.route(ctx as never);
    expect(answer.status).toBe(405);
  });

  it("answers a plain GET that is not an upgrade, rather than hanging", async () => {
    const { routes, ctx, answer } = serve({ pending: false });
    await routes.route(ctx as never);
    expect(answer.status).toBe(426);
  });

  it("falls back to the machine's own adb when it was given no path", async () => {
    // The handler used to read `deps.adbPath?.()` directly, so a caller that passed nothing got "adb was not found"
    // even though resolveAdbPath answers. Reaching the upgrade check means the adb check passed.
    state.adb = "/usr/bin/adb";
    state.deviceState = "device";
    const { routes, ctx, answer } = serve({ pending: false });
    await routes.route(ctx as never);
    expect(answer.status).toBe(426);
  });

  it("says adb is missing instead of pretending the phone is", async () => {
    const { routes, ctx, answer } = serve({ adbPath: () => null });
    await routes.route(ctx as never);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatch(/adb was not found/);
  });

  it("tells a locked phone apart from a missing one", async () => {
    state.deviceState = "unauthorized";
    const locked = serve({ adbPath: () => "/usr/bin/adb" });
    await locked.routes.route(locked.ctx as never);
    expect(locked.answer.status).toBe(409);
    expect(locked.answer.body).toMatch(/Allow USB debugging/);

    state.deviceState = "offline";
    const gone = serve({ adbPath: () => "/usr/bin/adb" });
    await gone.routes.route(gone.ctx as never);
    expect(gone.answer.body).toMatch(/offline/);
  });
});
