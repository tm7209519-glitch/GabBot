// The real-phone HTTP lane: who is plugged in, what a pairing asks for, and which bot owns which phone. adb is not
// involved here — the manager is injected — so this pins the boundary and the request shapes instead.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { PhysicalPhones } from "../physical-phones.ts";
import { dispatchRoutes } from "./table.ts";
import { createPhysicalPhoneRoutes } from "./physical-phones.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const PHONE = { serial: "R58M12ABCDE", link: "usb" as const, state: "device" as const, model: "Pixel 8" };

function manager(overrides: Partial<PhysicalPhones> = {}): PhysicalPhones {
  return {
    list: async () => ({ available: true, phones: [PHONE] }),
    rescan: async () => ({ available: true, phones: [PHONE] }),
    adopt: async (serial: string) => ({ ...PHONE, serial }),
    pair: async (request) => ({ ...PHONE, serial: `${request.host}:${request.port}`, link: "wifi" }),
    connect: async (address: string) => ({ ...PHONE, serial: address, link: "wifi" }),
    remove: async () => {},
    known: () => true,
    serialFor: () => null,
    bind: async () => {},
    bindBots: async (serial: string, botIds: readonly string[]) => ({ serial, link: "usb", boundBotIds: [...botIds], pairedAt: new Date(0).toISOString(), firstUsedAt: new Date(0).toISOString(), lastSeenAt: new Date(0).toISOString() }),
    suspend: async () => {},
    rename: async () => {},
    profile: async (serial: string) => ({
      profile: {
        serial, model: "22122RK93C", vendor: "Xiaomi", soc: "mt6895", sdk: 34,
        panel: { w: 1_080, h: 2_400, dpi: 420 },
        touch: { node: "/dev/input/event5", name: "fts", axes: { pressure: false, major: true, position: true, tracking: true }, deviceCount: 3 },
      },
      capability: {
        injectsPressure: true, injectsArea: false, calibratesPressure: false, calibratesArea: true,
        pressureSource: "prior" as const, areaNote: "channel" as const,
      },
      kinematics: { kinematics: { reportHz: 120 } as never, source: "default" as const, fitted: [] },
    }),
    forgetProfile: () => {},
    key: async () => {},
    calibrate: async (serial: string) => ({
      file: `/tmp/physical/profiles/kinematics.${serial}.json`,
      model: "22122RK93C",
      fitted: ["maxVel", "pressMedianMs"],
      segments: 8,
      frameHz: 120,
      notes: [],
    }),
    ...overrides,
  };
}

async function serve(made: PhysicalPhones = manager(), auth: unknown = { kind: "loopback", scopes: ["admin", "client"] }) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes([createPhysicalPhoneRoutes(made)], {
      req, res, url, path: url.pathname, method: req.method ?? "GET", auth: auth as never, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    get: (path: string) => fetch(`${base}${path}`),
    post: (path: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
      fetch(`${base}${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }),
    del: (path: string) => fetch(`${base}${path}`, { method: "DELETE" }),
    put: (path: string, body: unknown) =>
      fetch(`${base}${path}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  };
}

describe("the real-phone routes", () => {
  it("answers only this computer", async () => {
    const served = await serve(manager(), { kind: "session", trust: "service" });
    expect((await served.get("/api/physical-phones")).status).toBe(403);
  });

  it("lists what adb can see, and says so when adb is missing", async () => {
    expect(await (await serve()).get("/api/physical-phones").then((res) => res.json()))
      .toEqual({ available: true, phones: [PHONE] });

    const missing = await (await serve(manager({ list: async () => ({ available: false, reasonCode: "adb-unavailable", phones: [] }) })))
      .get("/api/physical-phones").then((res) => res.json());
    expect(missing).toEqual({ available: false, reasonCode: "adb-unavailable", phones: [] });
  });

  it("adopts a cable phone and connects a remembered wireless one", async () => {
    const served = await serve();
    expect(await (await served.post("/api/physical-phones/connect", { serial: "R58M12ABCDE" })).json())
      .toMatchObject({ ok: true, phone: { serial: "R58M12ABCDE", link: "usb" } });
    expect(await (await served.post("/api/physical-phones/connect", { address: "192.168.1.23:37123" })).json())
      .toMatchObject({ ok: true, phone: { serial: "192.168.1.23:37123", link: "wifi" } });
    expect((await served.post("/api/physical-phones/connect", {})).status).toBe(400);
  });

  it("starts adb's server over when the panel asks it to check again", async () => {
    let asked = 0;
    const served = await serve(manager({
      rescan: async () => {
        asked += 1;
        return { available: true, phones: [PHONE] };
      },
    }));
    expect(await (await served.post("/api/physical-phones/rescan", {})).json())
      .toEqual({ ok: true, available: true, phones: [PHONE] });
    expect(asked).toBe(1);
  });

  it("wants both ports and six digits before it pairs", async () => {
    const served = await serve();
    const good = await served.post("/api/physical-phones/pair", { host: "192.168.1.23", port: 37123, pairPort: 41234, code: "123456" });
    expect(await good.json()).toMatchObject({ ok: true, phone: { serial: "192.168.1.23:37123" } });

    for (const bad of [
      { host: "192.168.1.23", port: 37123, pairPort: 41234, code: "12345" },
      { host: "example.com", port: 37123, pairPort: 41234, code: "123456" },
      { host: "192.168.1.23", port: 0, pairPort: 41234, code: "123456" },
    ]) {
      expect((await served.post("/api/physical-phones/pair", bad)).status).toBe(400);
    }
  });

  it("passes adb's refusal back, and refuses a body that is not JSON", async () => {
    const failing = await serve(manager({ pair: async () => { throw new Error("Failed: Wrong password"); } }));
    expect(await (await failing.post("/api/physical-phones/pair", { host: "1.2.3.4", port: 5555, pairPort: 41234, code: "111111" })).json())
      .toEqual({ error: "Failed: Wrong password" });

    expect((await failing.post("/api/physical-phones/pair", { host: "1.2.3.4", port: 5555, pairPort: 41234, code: "111111" }, { "content-type": "text/plain" })).status)
      .toBe(400);
  });

  it("forgets a phone, suspends one, and stops at a path it does not own", async () => {
    const seen: string[] = [];
    const served = await serve(manager({
      remove: async (serial) => { seen.push(`remove:${serial}`); },
      suspend: async (serial, suspended) => { seen.push(`suspend:${serial}:${suspended}`); },
    }));
    expect((await served.del("/api/physical-phones/R58M12ABCDE")).status).toBe(200);
    expect((await served.post("/api/physical-phones/R58M12ABCDE/suspend", { suspended: true })).status).toBe(200);
    expect(seen).toEqual(["remove:R58M12ABCDE", "suspend:R58M12ABCDE:true"]);
    expect((await served.get("/api/physical-phones/R58M12ABCDE/nonsense")).status).toBe(404);
  });

  it("calibrates on request, and reports what the capture measured", async () => {
    const asked: Array<[string, number | undefined]> = [];
    const served = await serve(manager({
      calibrate: async (serial, seconds) => {
        asked.push([serial, seconds]);
        return { file: "/tmp/k.json", model: "22122RK93C", fitted: ["maxVel"], segments: 8, frameHz: 120, notes: [] };
      },
    }));

    const answer = await (await served.post("/api/physical-phones/R58M12ABCDE/calibrate", { seconds: 45 })).json() as {
      ok: boolean; fitted: string[]; frameHz: number;
    };
    expect(answer).toMatchObject({ ok: true, fitted: ["maxVel"], frameHz: 120 });
    expect(asked).toEqual([["R58M12ABCDE", 45]]);
  });

  it("passes a calibration that measured nothing back as a refusal", async () => {
    const served = await serve(manager({
      calibrate: async () => { throw new Error("Only 2 touch(es) in that capture; swipe around the screen a few more times and try again"); },
    }));
    const response = await served.post("/api/physical-phones/R58M12ABCDE/calibrate", { seconds: 30 });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/swipe around the screen/) });
  });

  it("says what a phone can do, and where its touch numbers come from", async () => {
    const served = await serve();
    const answer = await (await served.get("/api/physical-phones/R58M12ABCDE/profile")).json() as {
      capability: { injectsPressure: boolean; calibratesPressure: boolean; pressureSource: string };
      profile: { touch: { name: string; deviceCount: number } };
      kinematics: { source: string };
    };

    expect(answer.capability).toMatchObject({ injectsPressure: true, calibratesPressure: false, pressureSource: "prior" });
    expect(answer.profile.touch).toMatchObject({ name: "fts", deviceCount: 3 });
    expect(answer.kinematics.source).toBe("default");
  });

  it("answers 404 when the phone did not say anything about itself", async () => {
    const served = await serve(manager({ profile: async () => null }));
    expect((await served.get("/api/physical-phones/R58M12ABCDE/profile")).status).toBe(404);
  });

  it("leaves the screen stream to the module that owns it", async () => {
    // This handler runs before the stream's own in ROUTES, so claiming the path here would answer an upgrade with JSON
    // and the mirror would never open — the bug this pins down.
    const served = await serve();
    const answer = await (await served.get("/api/physical-phones/R58M12ABCDE/stream")).json();
    expect(answer).toEqual({ from: "inline routes" });
  });

  it("renames a phone, and clears the name with null", async () => {
    const seen: Array<[string, string | null]> = [];
    const served = await serve(manager({
      rename: async (serial, label) => { seen.push([serial, label]); },
    }));

    expect((await served.post("/api/physical-phones/R58M12ABCDE/label", { label: "工作号" })).status).toBe(200);
    expect((await served.post("/api/physical-phones/R58M12ABCDE/label", { label: null })).status).toBe(200);
    expect(seen).toEqual([["R58M12ABCDE", "工作号"], ["R58M12ABCDE", null]]);
  });

  it("binds a phone to a bot, and lets a second bot use the same phone", async () => {
    const bound: Array<[string, string | null]> = [];
    const served = await serve(manager({
      bind: async (botId, serial) => {
        bound.push([botId, serial]);
      },
    }));

    expect((await served.post("/api/bots/bot-7/physical-phone", { serial: "R58M12ABCDE" })).status).toBe(200);
    expect((await served.post("/api/bots/bot-8/physical-phone", { serial: "R58M12ABCDE" })).status).toBe(200);
    expect((await served.post("/api/bots/bot-7/physical-phone", { serial: null })).status).toBe(200);
    expect(bound).toEqual([["bot-7", "R58M12ABCDE"], ["bot-8", "R58M12ABCDE"], ["bot-7", null]]);
  });

  it("replaces one phone's whole bot list from the phone's own row", async () => {
    const calls: Array<[string, readonly string[]]> = [];
    const served = await serve(manager({
      bindBots: async (serial, botIds) => {
        calls.push([serial, botIds]);
        return { serial, link: "usb", boundBotIds: [...botIds], pairedAt: new Date(0).toISOString(), firstUsedAt: new Date(0).toISOString(), lastSeenAt: new Date(0).toISOString() };
      },
    }));

    const answer = await served.put("/api/physical-phones/R58M12ABCDE/bots", { bots: ["bot-7", "bot-8"] });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true, bots: ["bot-7", "bot-8"] });
    expect(calls).toEqual([["R58M12ABCDE", ["bot-7", "bot-8"]]]);

    // A serial adb could never report is refused before the manager is asked.
    expect((await served.put("/api/physical-phones/-bad/bots", { bots: [] })).status).toBe(400);
  });
});
