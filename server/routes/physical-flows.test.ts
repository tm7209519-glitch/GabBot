// The operation lane over HTTP: what the assistant's tool and the panel's list actually ask for.
//
// The phone is stubbed, so this pins the request shapes and the refusals without a device. What the engine does with an
// operation is proved in `server/physical/flows/engine.test.ts`; what the operations are is proved in
// `server/physical/operations/index.test.ts`; this file only proves the door, and that no door for editing exists.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { FlowRunReport, FlowsAnswer } from "../../shared/phone-flows.ts";
import { createSheets } from "../physical/flows/sheets.ts";
import { OPERATIONS } from "../physical/operations/index.ts";
import { dispatchRoutes } from "./table.ts";
import { createPhysicalFlowRoutes, type PhysicalFlowDeps } from "./physical-flows.ts";

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SERIAL = "MZR8QOEYWWGE9TNJ";
const SEND = "wechat.send_message";

function rig(overrides: PhysicalFlowDeps = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omb-operation-routes-"));
  dirs.push(dir);
  const sheets = createSheets({ dir: join(dir, "sheets") });
  const adb = async (args: string[]): Promise<Buffer> => {
    const line = args.join(" ");
    if (line.includes("pm list packages")) return Buffer.from("package:com.tencent.mm\n");
    if (line.includes("dumpsys window")) return Buffer.from("  mCurrentFocus=Window{1 u0 com.tencent.mm/com.tencent.mm.ui.LauncherUI}\n");
    if (line.includes("wm size")) return Buffer.from("Physical size: 1080x2400\n");
    return Buffer.alloc(0);
  };
  return {
    dir,
    sheets,
    deps: {
      sheets,
      adb,
      known: (serial: string) => serial === SERIAL,
      player: () => async () => undefined,
      ...overrides,
    } satisfies PhysicalFlowDeps,
  };
}

async function serve(deps: PhysicalFlowDeps, auth: unknown = { kind: "loopback", scopes: ["admin", "client"] }) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    await dispatchRoutes([createPhysicalFlowRoutes(deps)], {
      req, res, url, path: url.pathname, method: req.method ?? "GET", auth: auth as never, json, readBody,
    });
    if (!res.writableEnded) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    get: (path: string) => fetch(`${base}${path}`),
    post: (path: string, body: unknown) => fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  };
}

describe("the operation routes", () => {
  it("answers only this computer", async () => {
    const { deps } = rig();
    expect((await (await serve(deps, { kind: "session", trust: "service" })).get("/api/physical-flows")).status).toBe(403);
  });

  it("lists every operation this build defines, with the arguments it takes", async () => {
    const { deps } = rig();
    const answer = (await (await serve(deps)).get("/api/physical-flows")).json() as Promise<FlowsAnswer>;
    const body = await answer;
    expect(body.available).toBe(true);
    expect(body.flows.map((flow) => flow.id)).toEqual(OPERATIONS.map((operation) => operation.id));
    const send = body.flows.find((flow) => flow.id === SEND)!;
    expect(send.app).toBe("com.tencent.mm");
    expect(send.appName).toBe("wechat");
    expect(send.args.map((arg) => arg.name)).toEqual(["to", "text"]);
    expect(send.args.every((arg) => arg.required)).toBe(true);
  });

  it("refuses a run that names no phone, or a phone that is not this computer's", async () => {
    const { deps } = rig();
    const door = await serve(deps);
    expect((await door.post(`/api/physical-flows/${SEND}/run`, { args: { to: "bata", text: "hi" } })).status).toBe(400);
    expect((await door.post(`/api/physical-flows/${SEND}/run`, { serial: "not-mine" })).status).toBe(403);
    expect((await door.post(`/api/physical-flows/wechat.nope/run`, { serial: SERIAL })).status).toBe(404);
  });

  it("runs an operation with the arguments the caller passed", async () => {
    const { deps } = rig({
      // A dry run asks the engine to check the arguments and report the pictures it would press, without a phone lane.
      player: () => null,
    });
    const door = await serve(deps);
    const report = (await (await door.post(`/api/physical-flows/${SEND}/run`, {
      serial: SERIAL,
      args: { to: "bata", text: "hi" },
      dryRun: true,
    })).json()) as FlowRunReport;
    expect(report.id).toBe(SEND);
    expect(report.dryRun).toBe(true);
  });

  it("keeps no door for editing an operation: defining one is editing its code", async () => {
    const { deps } = rig();
    const door = await serve(deps);
    for (const path of ["packs/wechat", "authoring/open"]) {
      expect((await door.get(`/api/physical-flows/${path}`)).status).toBe(404);
      expect((await door.post(`/api/physical-flows/${path}`, {})).status).toBe(404);
    }
    for (const action of ["learn", "capture", "points"]) {
      expect((await door.post(`/api/physical-flows/${SEND}/${action}`, { serial: SERIAL })).status).toBe(404);
      expect((await door.get(`/api/physical-flows/${SEND}/${action}?serial=${SERIAL}`)).status).toBe(404);
    }
  });
});
