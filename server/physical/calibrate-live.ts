// Measuring one phone's own touch rhythm, from the panel.
//
// `scripts/calibrate-touch.ts` does this from a log a person captured by hand. This does it on demand: start `getevent`,
// let the person swipe, stop, fit, store under the phone's model key. After that `resolveKinematics` finds this phone's
// own fit instead of the priors, and the panel's "reference priors" line becomes "calibrated".
//
// The capture is injected so the fitting path is testable without adb: a collector returns the log a real one would.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";

import { writeFileAtomic } from "../atomic.ts";
import { fitKinematics, parseGetevent, profileFile } from "./calibrate.ts";
import { kinematicsKeys, type DeviceProfile } from "./device-profile.ts";

/** Seconds of `getevent -lt` to keep. Thirty seconds is about thirty swipes at a person's pace. */
export const DEFAULT_CALIBRATION_SECONDS = 30;
/** Below this, the log cannot say anything trustworthy and the fit is refused rather than stored. */
export const MIN_SEGMENTS = 5;

export type Collector = (serial: string, node: string, seconds: number) => Promise<string>;

export type CalibrationResult = {
  /** The file written, named for the model. */
  file: string;
  model: string;
  /** Fields the fit carried; anything absent kept its prior. */
  fitted: string[];
  segments: number;
  frameHz: number;
  notes: string[];
};

/** `adb shell getevent -lt <node>` for a while, then stop it and keep what it said. */
export function adbCollector(adbPath: string): Collector {
  return (serial, node, seconds) => new Promise((resolve, reject) => {
    const child = spawn(adbPath, ["-s", serial, "shell", "getevent", "-lt", node], { windowsHide: true });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => child.kill(), seconds * 1_000);
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // Killing it is how the capture ends, so a non-zero exit after the timer is the normal path.
    child.on("close", () => {
      clearTimeout(timer);
      const log = Buffer.concat(chunks).toString("utf8");
      if (!log.trim()) reject(new Error("The phone sent no touch events; unlock it and swipe on the screen"));
      else resolve(log);
    });
  });
}

export type CalibrationDeps = {
  dataDir: string;
  collect: Collector;
  now?: () => number;
};

/**
 * Turns a log into `<data dir>/physical/profiles/kinematics.<model>.json`.
 *
 * Refuses a log with too few touches: storing a fit from two swipes would replace the priors with noise, and the panel
 * would then say "calibrated" about numbers that are worse than the ones it had.
 */
export function storeCalibration(
  profile: Pick<DeviceProfile, "model" | "soc">,
  log: string,
  deps: Omit<CalibrationDeps, "collect">,
): CalibrationResult {
  const parsed = parseGetevent(log);
  const usable = parsed.segments.filter((segment) => segment.kind === "swipe").length + parsed.segments.filter((segment) => segment.kind === "press").length;
  if (usable < MIN_SEGMENTS) {
    throw new Error(`Only ${usable} touch(es) in that capture; swipe around the screen a few more times and try again`);
  }
  const fit = fitKinematics(parsed);
  const key = kinematicsKeys(profile)[0] ?? "phone";
  const file = join(deps.dataDir, "physical", "profiles", `kinematics.${key}.json`);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, profileFile(profile.model, fit), { mode: 0o600 });
  return { file, model: profile.model, fitted: fit.fitted, segments: usable, frameHz: parsed.frameHz, notes: fit.notes };
}
