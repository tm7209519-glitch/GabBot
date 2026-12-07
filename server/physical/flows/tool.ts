// The bot's side of phone operations: one tool, two actions.
//
// A bot that presses through a WeChat flow step by step costs a `read_screen` (2.3 s) and a model turn per step; `run`
// hands it the same work as one call. The operations themselves are code in `server/physical/operations/`, so when one
// stops working the assistant reads it, repairs it, and runs it again — there is nothing to fill in on a form first.
import { join } from "node:path";

import { DATA_DIR } from "../../config.ts";
import { phoneIdentity, type Adb } from "./device.ts";
import { checkArgs, runFlow, type FlowDeps } from "./engine.ts";
import { findOperation, OPERATIONS, packageOf } from "../operations/index.ts";
import { createPolicy, type Policy } from "./policy.ts";
import { flowPlayer } from "./port.ts";
import { createSheets, sheetKeyFor, type Sheets } from "./sheets.ts";

export type FlowToolDeps = {
  adb: Adb;
  readySerial: () => Promise<string>;
  /** Swapped by a test so a tool call never writes into the person's data directory. */
  sheets?: Sheets;
  policy?: Policy;
};

let shared: { sheets: Sheets; policy: Policy } | null = null;

/** Built on first use: importing this module must not read the data directory. */
function sharedParts() {
  shared ??= {
    sheets: createSheets({ dir: join(FLOW_ROOT, "sheets") }),
    policy: createPolicy(),
  };
  return shared;
}

const FLOW_ROOT = join(DATA_DIR, "physical", "flows");

const HARNESS = process.env.OMB_HARNESS_URL?.trim();
const TOKEN = process.env.OMB_PHONE_TOKEN?.trim();

/**
 * Calls the harness the same way the phone claim already does.
 *
 * The tools run in a per-turn MCP child process; the mirror session, the pictures and the quota live in the server.
 * Anything that must touch the phone therefore has to be asked of the server — doing it here would need a second
 * scrcpy session and would still fail with "the lane is not open".
 */
async function harnessCall(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const response = await fetch(new URL(path, HARNESS), {
    redirect: "error",
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(120_000),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const said = (body as { error?: unknown } | null)?.error;
    throw new Error(typeof said === "string" ? said : `the server answered ${response.status}`);
  }
  return (body ?? {}) as Record<string, unknown>;
}

const reportLine = (report: Record<string, unknown>): string => {
  const steps = Array.isArray(report.steps) ? (report.steps as { do: string }[]) : [];
  const listed = steps.map((step, index) => `${index + 1}.${step.do}`).join(" ");
  return [
    `${report.ok ? "Done" : "Stopped"} in ${Math.round(Number(report.ms ?? 0) / 100) / 10}s${report.reason ? ` (${String(report.reason)})` : ""}`,
    typeof report.message === "string" ? report.message : "",
    listed ? `Steps: ${listed}` : "",
    report.result !== undefined ? `Result:\n${JSON.stringify(report.result, null, 2)}` : "",
    report.evidence ? `Evidence: ${JSON.stringify(report.evidence)}` : "",
    report.ok ? "" : "Do not retry the same operation blindly: report what it says, and read the operation's source before changing it.",
  ].filter(Boolean).join("\n");
};

/** Operations are code, so the list shows where to edit one when a run says a screen moved. */
const describe = (): string => {
  const lines = OPERATIONS.map((operation) => {
    const args = Object.keys(operation.args ?? {});
    return `${operation.id} — ${operation.title}（${operation.app}）${args.length ? `，参数：${args.join(", ")}` : "，无参数"}`;
  });
  return [
    "Phone operations on this computer (run one with action=run and its id):",
    ...lines,
    "They are defined in server/physical/operations/<app>.ts — read that file before changing a step.",
  ].join("\n");
};

export async function flowTool(args: Record<string, unknown>, deps: FlowToolDeps): Promise<string> {
  const action = typeof args.action === "string" ? args.action : "list";

  // No player in this process means this is the MCP child: hand list/run to the server that owns the phone.
  if (!flowPlayer() && HARNESS && TOKEN) {
    const id = typeof args.id === "string" ? args.id : "";
    if (action === "list") {
      const answer = await harnessCall("/api/physical-flows");
      const flows = Array.isArray(answer.flows) ? (answer.flows as { id: string; title: string; app: string; tier: string }[]) : [];
      return flows.length ? describe() : "No phone operation is defined on this computer.";
    }
    if (action === "run") {
      const serial = typeof args.serial === "string" && args.serial ? args.serial : await deps.readySerial();
      const report = await harnessCall(`/api/physical-flows/${encodeURIComponent(id)}/run`, {
        method: "POST",
        body: JSON.stringify({ serial, args: args.args ?? {}, ...(args.dryRun === true ? { dryRun: true } : {}) }),
      });
      return `${id}: ${reportLine(report)}`;
    }
  }

  if (action === "list") return describe();

  if (action === "run") {
    const id = typeof args.id === "string" ? args.id : "";
    const operation = findOperation(id);
    if (!operation) return `There is no phone operation called ${id || "(none)"}. Call this tool with action=list first.`;
    const serial = typeof args.serial === "string" && args.serial ? args.serial : await deps.readySerial();
    const play = flowPlayer();
    if (!play) return "The real-phone lane is not open yet: open the phone panel on this computer once, then try again.";
    const { sheets, policy } = sharedParts();
    const settings: Record<string, unknown> = args.args && typeof args.args === "object" ? (args.args as Record<string, unknown>) : {};
    checkArgs(operation as never, settings);
    const identity = await phoneIdentity(deps.adb, serial, packageOf(operation));
    const runDeps: FlowDeps = {
      adb: deps.adb,
      serial,
      sheets: deps.sheets ?? sheets,
      sheet: sheetKeyFor(identity),
      app: { package: packageOf(operation) },
      play,
      policy: deps.policy ?? policy,
      policyKey: `operation:${operation.id}:${serial}`,
      dataDir: DATA_DIR,
      ...(args.dryRun === true ? { dryRun: true } : {}),
    };
    const report = await runFlow(operation as never, settings, runDeps);
    if (!report.dryRun) {
      runDeps.sheets.recordRun(runDeps.sheet, operation.id, { ok: report.ok, ms: report.ms, ...(report.reason ? { reason: report.reason } : {}) });
    }
    const steps = report.steps.map((step) => `${step.index + 1}. ${step.do} ${step.ms}ms${step.anchor ? ` (${step.anchor.kind} ${step.anchor.ok ? "ok" : "miss"})` : ""}`);
    return reportLine({ ...report, steps: steps.map((one) => ({ do: one })) });
  }

  return `Unknown action ${action}: use list or run.`;
}
