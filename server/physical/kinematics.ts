// Which numbers the choreographer uses on this phone.
//
// One code path for every Android phone means the numbers are layered, never branched on the model:
//
//   kinematics.<model>.json   a person calibrated this exact phone (M0)
//   kinematics.<soc>.json     a sibling of the same SoC was calibrated, so its numbers carry over
//   DEFAULT_KINEMATICS        nobody measured anything: the reference design's priors
//
// A phone that has never been calibrated still runs — it just runs on priors, and the result says so out loud. That is
// what keeps "works on my phone" from becoming "works only on my phone".
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { kinematicsKeys, type DeviceProfile } from "./device-profile.ts";
import { DEFAULT_KINEMATICS, type Kinematics } from "./types.ts";

export type KinematicsSource = "model" | "soc" | "default";

export type ResolvedKinematics = {
  kinematics: Kinematics;
  source: KinematicsSource;
  /** The key that answered, e.g. "22122rk93c" or "mt6895". */
  key?: string;
  /** The fields the fit actually carried. Anything absent kept its prior. */
  fitted: string[];
};

const KINEMATIC_KEYS = Object.keys(DEFAULT_KINEMATICS) as Array<keyof Kinematics>;

/**
 * The range each number can plausibly have, learned from what a person can physically do.
 *
 * A calibration log with two frames eight microseconds apart yields a "peak velocity" in the millions; storing that
 * would put a number into the file that looks measured and is meaningless. Values outside these ranges are refused and
 * the prior stays, so a bad capture degrades to "not calibrated" rather than to "calibrated with nonsense".
 */
const PLAUSIBLE: Partial<Record<keyof Kinematics, readonly [number, number]>> = {
  fittsA: [10, 600],
  fittsB: [10, 900],
  tapSigmaK: [0.005, 0.5],
  pressMedianMs: [20, 600],
  pressLogSigma: [0.01, 1.5],
  gapMedianMs: [80, 8_000],
  gapSigma: [0.01, 2],
  gapTauMs: [10, 2_000],
  maxVel: [200, 20_000],
  dwellMedianMs: [200, 60_000],
  dwellSigma: [0.01, 2],
  reportHz: [30, 480],
};

/** A stored fit: any subset of the kinetics, plus what it claims to have measured. */
export type StoredKinematics = Partial<Kinematics> & { fitted?: string[]; model?: string; notes?: string[] };

export type KinematicsLookup = (key: string) => StoredKinematics | null;

/** Reads `profiles/kinematics.<key>.json`; a missing or unreadable file is simply no answer. */
export function fileLookup(dir: string): KinematicsLookup {
  return (key) => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(dir, `kinematics.${key}.json`), "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      return parsed as StoredKinematics;
    } catch {
      return null;
    }
  };
}

/**
 * The kinetics for this phone: its own fit, else its SoC's, else the priors. Only the fields a fit carried replace
 * the prior, so a partial fit (a person measured the tap gap and nothing else) still leaves a complete object.
 */
export function resolveKinematics(
  profile: Pick<DeviceProfile, "model" | "soc">,
  lookup: KinematicsLookup,
): ResolvedKinematics {
  for (const [index, key] of kinematicsKeys(profile).entries()) {
    const found = lookup(key);
    if (!found) continue;
    const kinematics = { ...DEFAULT_KINEMATICS };
    const carried: string[] = [];
    // A fit file carries the whole kinetics plus a list of what was actually measured; only the listed fields replace a
    // prior. Without this list every field in the file would look measured, including the ones copied from the priors.
    const claimed = Array.isArray(found.fitted) ? new Set<string>(found.fitted) : null;
    for (const field of KINEMATIC_KEYS) {
      if (claimed && !claimed.has(field)) continue;
      const value = found[field];
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
      const range = PLAUSIBLE[field];
      // A number outside what a hand can do came from a bad capture, not from this person.
      if (range && (value < range[0] || value > range[1])) continue;
      kinematics[field] = value;
      carried.push(field);
    }
    // A file that carried nothing usable is the same as no file: fall through rather than claim a calibration.
    if (!carried.length) continue;
    return {
      kinematics,
      source: index === 0 ? "model" : "soc",
      key,
      // What was actually adopted, not what the file claims: a refused field is still a prior.
      fitted: carried,
    };
  }
  return { kinematics: { ...DEFAULT_KINEMATICS }, source: "default", fitted: [] };
}

/** One line a person can read, for the panel and the logs. */
export function describeKinematics(resolved: ResolvedKinematics): string {
  if (resolved.source === "default") return "Using the reference priors: this phone has not been calibrated yet.";
  const what = resolved.source === "model" ? "this phone" : `the ${resolved.key} family`;
  return `Calibrated from ${what}: ${resolved.fitted.join(", ")}.`;
}
