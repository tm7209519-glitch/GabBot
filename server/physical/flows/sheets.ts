// What this computer has learned about one app on one phone.
//
// A sheet is a bucket: app version, model, panel size, dpi and locale all change where a control sits, so one file per
// combination. The hit counters are the point — `detect/ladder.ts` decides how to look at a control from them, so a
// coordinate that stopped working demotes itself to a template match instead of being trusted forever.
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "../../atomic.ts";

export type SheetPoint = {
  point: [number, number];
  /** The template crop this computer learned for the control, relative to the sheets directory. */
  template?: string;
  hits: number;
  misses: number;
};

export type SheetRun = { runs: number; ok: number; lastMs: number; at: string; reason?: string };

export type Sheet = {
  key: string;
  learnedAt: string;
  at: Record<string, SheetPoint>;
  flows: Record<string, SheetRun>;
};

export type SheetIdentity = {
  app: string;
  appVersion?: string;
  model?: string;
  size?: [number, number];
  dpi?: number;
  locale?: string;
};

const EMPTY = (key: string): Sheet => ({ key, learnedAt: new Date(0).toISOString(), at: {}, flows: {} });

/** One bucket name, stable across restarts and readable in a directory listing. */
export function sheetKeyFor(identity: SheetIdentity): string {
  const version = identity.appVersion ?? "0";
  const model = identity.model ?? "phone";
  const size = identity.size ? `${identity.size[0]}x${identity.size[1]}` : "unknown";
  const dpi = identity.dpi ? String(identity.dpi) : "auto";
  const locale = identity.locale ?? "default";
  return `${identity.app}@${version}|${model}|${size}|${dpi}|${locale}`;
}

export const sheetFileName = (key: string): string => `${key.replace(/[^A-Za-z0-9._-]+/g, "_")}.json`;

export function createSheets({ dir, now = Date.now }: { dir: string; now?: () => number }) {
  const path = (key: string) => join(dir, sheetFileName(key));

  const read = (key: string): Sheet => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path(key), "utf8"));
      if (!parsed || typeof parsed !== "object") return EMPTY(key);
      const sheet = parsed as Partial<Sheet>;
      const at: Record<string, SheetPoint> = {};
      for (const [name, value] of Object.entries(sheet.at ?? {})) {
        const one = value as Partial<SheetPoint>;
        if (!Array.isArray(one.point) || one.point.length !== 2) continue;
        const [x, y] = one.point;
        if (typeof x !== "number" || typeof y !== "number") continue;
        at[name] = {
          point: [x, y],
          ...(typeof one.template === "string" ? { template: one.template } : {}),
          hits: typeof one.hits === "number" ? one.hits : 0,
          misses: typeof one.misses === "number" ? one.misses : 0,
        };
      }
      return {
        // The file is named after its key with punctuation folded away, so the key inside the file is the real one and
        // the one lookups must match against.
        key: typeof sheet.key === "string" && sheet.key ? sheet.key : key,
        learnedAt: typeof sheet.learnedAt === "string" ? sheet.learnedAt : EMPTY(key).learnedAt,
        at,
        flows: sheet.flows && typeof sheet.flows === "object" ? (sheet.flows as Record<string, SheetRun>) : {},
      };
    } catch {
      return EMPTY(key);
    }
  };

  const write = (sheet: Sheet): void => {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileAtomic(path(sheet.key), `${JSON.stringify(sheet, null, 2)}\n`, { mode: 0o600 });
    } catch {}
  };

  const update = (key: string, change: (sheet: Sheet) => void): Sheet => {
    const sheet = read(key);
    change(sheet);
    write(sheet);
    return sheet;
  };

  return {
    read,
    write,
    /** The recorded coordinates for a control, or undefined when this bucket has not learned it yet. */
    point(key: string, name: string): SheetPoint | undefined {
      const found = read(key).at[name];
      return found && found.point.length === 2 ? found : undefined;
    },
    /** Records what a learning run measured. Points already known keep their counters. */
    learn(key: string, points: Record<string, [number, number]>, templates: Record<string, string> = {}): Sheet {
      return update(key, (sheet) => {
        sheet.learnedAt = new Date(now()).toISOString();
        for (const [name, point] of Object.entries(points)) {
          const existing = sheet.at[name];
          sheet.at[name] = {
            point,
            ...(templates[name] ? { template: templates[name] } : existing?.template ? { template: existing.template } : {}),
            hits: existing?.hits ?? 0,
            misses: existing?.misses ?? 0,
          };
        }
      });
    },
    /** One control landed, or did not: this is the only input the ladder trusts. */
    record(key: string, name: string, hit: boolean): void {
      update(key, (sheet) => {
        const one = sheet.at[name];
        if (!one) return;
        if (hit) one.hits += 1;
        else one.misses += 1;
      });
    },
    recordRun(key: string, flowId: string, run: { ok: boolean; ms: number; reason?: string }): void {
      update(key, (sheet) => {
        const previous = sheet.flows[flowId] ?? { runs: 0, ok: 0, lastMs: 0, at: sheet.learnedAt };
        sheet.flows[flowId] = {
          runs: previous.runs + 1,
          ok: previous.ok + (run.ok ? 1 : 0),
          lastMs: run.ms,
          at: new Date(now()).toISOString(),
          ...(run.reason ? { reason: run.reason } : {}),
        };
      });
    },
    /** Every flow this bucket has run, for the panel's health column. */
    runs(key: string): Record<string, SheetRun> {
      return read(key).flows;
    },
    /** The buckets this computer has, for `flows list` and the health report. */
    keys(): string[] {
      try {
        return readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
      } catch {
        return [];
      }
    },
  };
}

export type Sheets = ReturnType<typeof createSheets>;

/** The one coordinate of that name every bucket agrees on, when exactly one does. Reads the counter as a tie-break. */
export function bestPoint(sheets: Sheets, name: string): SheetPoint | undefined {
  let best: SheetPoint | undefined;
  for (const key of sheets.keys()) {
    const found = sheets.read(key).at[name];
    if (!found) continue;
    if (!best || found.hits > best.hits) best = found;
  }
  return best;
}
