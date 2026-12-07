// The operations this build knows, and running one.
//
// Two endpoints, because there are two things to do with a phone operation: see what exists, and run it. Defining one
// is editing code in `server/physical/operations/` — the assistant reads the list, runs an operation, and changes the
// steps when a screen moves. A configuration form between those two steps is a form somebody has to keep filling in.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DATA_DIR } from "../config.ts";
import { runAdb, resolveAdbPath } from "../drivers/phone-proxy.ts";
import { flowPlayer } from "../physical/flows/port.ts";
import { sheetKeyFor } from "../physical/flows/sheets.ts";
import { createPolicy } from "../physical/flows/policy.ts";
import { createSheets } from "../physical/flows/sheets.ts";
import { runFlow, type FlowDeps } from "../physical/flows/engine.ts";
import { findOperation, OPERATIONS, packageOf } from "../physical/operations/index.ts";
import { sharedPhysicalPhones } from "../physical-phones.ts";
import { androidAllowed } from "./android.ts";
import type { FlowArg, FlowSummary } from "../../shared/phone-flows.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

const BASE = "/api/physical-flows";
const RUN = /^\/api\/physical-flows\/([\w.]+)\/run$/;
const MAX_BODY = 8_192;

const ONLY_THIS_COMPUTER = "Only OpenMausBot on this computer can drive a real phone.";

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export type PhysicalFlowDeps = {
  sheets?: ReturnType<typeof createSheets>;
  adb?: (args: string[], options?: { timeoutMs?: number }) => Promise<Buffer>;
  known?: (serial: string) => boolean;
  policy?: ReturnType<typeof createPolicy>;
  player?: () => ReturnType<typeof flowPlayer>;
};

/** The args an operation declares, as the wire type the panel and the bot both read. */
function describeArgs(args: Record<string, { required?: boolean; label?: string; type: string }>): FlowArg[] {
  return Object.entries(args).map(([name, spec]) => ({
    name,
    kind: spec.type as FlowArg["kind"],
    required: Boolean(spec.required),
    ...(spec.label ? { label: spec.label } : {}),
  }));
}

export function createPhysicalFlowRoutes(overrides: PhysicalFlowDeps = {}): RouteHandler {
  const sheets = overrides.sheets ?? createSheets({ dir: join(DATA_DIR, "physical", "flows", "sheets") });
  const policy = overrides.policy ?? createPolicy();
  const known = overrides.known ?? ((serial: string) => sharedPhysicalPhones().known(serial));
  const player = overrides.player ?? flowPlayer;
  const adb = overrides.adb ?? ((args: string[], options?: { timeoutMs?: number }) => runAdb(args, options));

  /** The bucket this phone keeps this app's pictures in: version, model, panel, dpi and locale all move a control. */
  const sheetFor = async (serial: string, packageName: string): Promise<string> => {
    const [version, model, size, dpi, locale] = await Promise.all([
      adb(["-s", serial, "shell", "dumpsys", "package", packageName], { timeoutMs: 8_000 })
        .then((out) => /versionName=(\S+)/.exec(out.toString("utf8"))?.[1])
        .catch(() => undefined),
      adb(["-s", serial, "shell", "getprop", "ro.product.model"], { timeoutMs: 4_000 })
        .then((out) => out.toString("utf8").trim())
        .catch(() => undefined),
      adb(["-s", serial, "shell", "wm", "size"], { timeoutMs: 4_000 })
        .then((out) => /(\d+)x(\d+)/.exec(out.toString("utf8")))
        .then((match) => (match ? ([Number(match[1]), Number(match[2])] as [number, number]) : undefined))
        .catch(() => undefined),
      adb(["-s", serial, "shell", "wm", "density"], { timeoutMs: 4_000 })
        .then((out) => Number(/(\d+)/.exec(out.toString("utf8"))?.[1] ?? 0) || undefined)
        .catch(() => undefined),
      adb(["-s", serial, "shell", "getprop", "persist.sys.locale"], { timeoutMs: 4_000 })
        .then((out) => out.toString("utf8").trim() || undefined)
        .catch(() => undefined),
    ]);
    return sheetKeyFor({
      app: packageName,
      ...(version ? { appVersion: version } : {}),
      ...(model ? { model } : {}),
      ...(size ? { size } : {}),
      ...(dpi ? { dpi } : {}),
      ...(locale ? { locale } : {}),
    });
  };

  const summaries = (): FlowSummary[] =>
    OPERATIONS.map((operation) => ({
      id: operation.id,
      title: operation.title,
      app: packageOf(operation),
      appName: operation.app,
      tier: operation.tier,
      args: describeArgs(operation.args ?? {}),
      origin: "builtin" as const,
    }));

  return async ({ req, res, path, method, auth, json, readBody }: RouteContext): Promise<typeof PASS | void> => {
    if (!path.startsWith(BASE)) return PASS;
    if (!androidAllowed(auth)) return json(res, 403, { error: ONLY_THIS_COMPUTER });
    res.setHeader("cache-control", "no-store");

    const body = async (): Promise<Record<string, unknown>> => {
      if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) throw new Error("JSON required");
      const parsed: unknown = await readBody(req, MAX_BODY);
      if (!isRecord(parsed)) throw new Error("Invalid request");
      return parsed;
    };

    if (path === BASE && method === "GET") {
      if (!resolveAdbPath()) return json(res, 200, { available: false, reasonCode: "adb-unavailable", flows: [] });
      return json(res, 200, { available: true, flows: summaries() });
    }

    const run = RUN.exec(path);
    if (run && method === "POST") {
      const operation = findOperation(decodeURIComponent(run[1]!));
      if (!operation) return json(res, 404, { error: "No unit operation by that name" });
      try {
        const payload = await body();
        const serial = typeof payload.serial === "string" ? payload.serial : "";
        if (!serial) return json(res, 400, { error: "Name the phone to run this on" });
        if (!known(serial)) return json(res, 403, { error: "That phone is not one of this computer's" });
        const play = player();
        if (!play && payload.dryRun !== true) {
          return json(res, 409, { error: "The phone lane is not open: mirror the phone in the panel once first" });
        }
        const profile = await sharedPhysicalPhones().profile(serial).catch(() => null);
        const firstUsed = (await sharedPhysicalPhones().list().catch(() => null))?.phones.find((one) => one.serial === serial)?.firstUsedAt;
        const deps: FlowDeps = {
          adb,
          serial,
          sheets,
          sheet: await sheetFor(serial, packageOf(operation)),
          app: { package: packageOf(operation) },
          play: play ?? (async () => undefined),
          policy,
          policyKey: `operation:${operation.id}:${serial}`,
          dataDir: DATA_DIR,
          ...(profile ? { kinematics: profile.kinematics.kinematics } : {}),
          ...(firstUsed ? { channelAgeMs: Date.now() - Date.parse(firstUsed) } : {}),
          ...(payload.dryRun === true ? { dryRun: true } : {}),
          ...(payload.confirm === true ? { confirm: true } : {}),
        };
        const args = isRecord(payload.args) ? payload.args : {};
        const report = await runFlow(operation as never, args, deps);
        if (!report.dryRun) {
          sheets.recordRun(deps.sheet, operation.id, { ok: report.ok, ms: report.ms, ...(report.reason ? { reason: report.reason } : {}) });
        }
        return json(res, 200, report);
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    return PASS;
  };
}

export const physicalFlowRoutes: RouteHandler = (ctx) => {
  const handler = createPhysicalFlowRoutes();
  return handler(ctx);
};

/** Kept for the scripts that print a control's picture path while repairing a flow. */
export function templatesDirectory(): string {
  return join(DATA_DIR, "physical", "flows", "templates");
}

export function readTemplate(name: string): Buffer | null {
  try {
    return readFileSync(join(templatesDirectory(), `${name}.png`));
  } catch {
    return null;
  }
}
