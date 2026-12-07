// Whether the operations on this computer still work.
//
// An app updates, one control moves, and nobody notices until a publish goes to the wrong place. Two answers here — a
// summary from what this computer already recorded (no phone call at all), and a check that runs every operation as a
// dry run (anchors only, nothing pressed) so a broken one is named before it is used.
import type { FlowReason } from "../../../shared/phone-flows.ts";
import { runFlow, type FlowDeps } from "./engine.ts";
import { OPERATIONS, packageOf, type Operation } from "../operations/index.ts";
import { flowPoints } from "./schema.ts";
import type { Sheets } from "./sheets.ts";

export type FlowHealth = {
  id: string;
  title: string;
  app: string;
  /** Controls this phone has a picture for. */
  known: string[];
  /** Controls the operation needs and this phone has no picture for: a dry run would stop on these. */
  missing: string[];
  runs: number;
  ok: number;
  last?: { at: string; ok: boolean; ms: number; reason?: string };
};

/** What the record already says. `sheetOf` gives the picture bucket for one app package. */
export function summarise(operations: readonly Operation[], sheets: Sheets, sheetOf: (app: string) => string): FlowHealth[] {
  return operations.map((operation) => {
    const sheet = sheetOf(packageOf(operation));
    const recorded = sheets.runs(sheet);
    const points = flowPoints(operation as never);
    const known = points.filter((name) => sheets.point(sheet, name));
    const runs = recorded[operation.id];
    return {
      id: operation.id,
      title: operation.title,
      app: packageOf(operation),
      known,
      missing: points.filter((name) => !known.includes(name)),
      runs: runs?.runs ?? 0,
      ok: runs?.ok ?? 0,
      ...(runs
        ? { last: { at: runs.at, ok: runs.ok > 0 && runs.reason === undefined, ms: runs.lastMs, ...(runs.reason ? { reason: runs.reason } : {}) } }
        : {}),
    };
  });
}

export type FlowCheck = { id: string; ok: boolean; reason?: FlowReason; message?: string; missing?: string[] };

/**
 * Runs every operation as a dry run on this phone: it checks the app is installed and every control has a picture, and
 * it never presses anything. `ids` narrows it to the operations a caller cares about.
 */
export async function checkFlows(
  ids: string[] | undefined,
  makeDeps: (flowId: string) => FlowDeps | Promise<FlowDeps>,
): Promise<FlowCheck[]> {
  const listed = OPERATIONS.map((operation) => operation.id);
  const wanted = ids?.length ? listed.filter((id) => ids.includes(id)) : listed;
  const checks: FlowCheck[] = [];
  for (const id of wanted) {
    const operation = OPERATIONS.find((one) => one.id === id);
    if (!operation) {
      checks.push({ id, ok: false, message: "the operations module lost this one between listing and checking" });
      continue;
    }
    try {
      const deps = await makeDeps(id);
      const report = await runFlow(operation as never, {}, { ...deps, dryRun: true });
      checks.push({
        id,
        ok: report.ok,
        ...(report.reason ? { reason: report.reason } : {}),
        ...(report.message ? { message: report.message } : {}),
        ...(report.ok ? {} : { missing: flowPoints(operation as never).filter((name) => !deps.sheets.point(deps.sheet, name)) }),
      });
    } catch (error) {
      checks.push({ id, ok: false, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return checks;
}
