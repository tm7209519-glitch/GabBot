import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { describeKinematics, fileLookup, resolveKinematics } from "./kinematics.ts";
import { DEFAULT_KINEMATICS } from "./types.ts";

const made: string[] = [];
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-kinematics-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const profile = { model: "22122RK93C", soc: "mt6895" };

describe("resolveKinematics", () => {
  it("uses this phone's own fit before the family's", () => {
    const lookup = (key: string) =>
      key === "22122rk93c" ? { gapMedianMs: 410, fitted: ["gapMedianMs"] } :
      key === "mt6895" ? { gapMedianMs: 300 } : null;

    const resolved = resolveKinematics(profile, lookup);
    expect(resolved.source).toBe("model");
    expect(resolved.key).toBe("22122rk93c");
    expect(resolved.kinematics.gapMedianMs).toBe(410);
  });

  it("falls back to the family when this model was never calibrated", () => {
    const resolved = resolveKinematics(profile, (key) => (key === "mt6895" ? { maxVel: 7_200, fitted: ["maxVel"] } : null));

    expect(resolved.source).toBe("soc");
    expect(resolved.kinematics.maxVel).toBe(7_200);
    // Everything the fit did not carry stays a prior.
    expect(resolved.kinematics.fittsA).toBe(DEFAULT_KINEMATICS.fittsA);
  });

  it("falls back to the priors when nothing was measured, and says so", () => {
    const resolved = resolveKinematics(profile, () => null);

    expect(resolved.source).toBe("default");
    expect(resolved.kinematics).toEqual(DEFAULT_KINEMATICS);
    expect(resolved.fitted).toEqual([]);
    expect(describeKinematics(resolved)).toMatch(/reference priors/);
  });

  it("ignores a file that carried nothing usable instead of claiming a calibration", () => {
    const resolved = resolveKinematics(profile, (key) => (key === "22122rk93c" ? { fitted: [] } : null));
    expect(resolved.source).toBe("default");
  });

  it("refuses values that cannot be kinetics, so a hand-edited file cannot divide by zero", () => {
    const resolved = resolveKinematics(profile, (key) =>
      key === "22122rk93c" ? { reportHz: 0, maxVel: -1, gapMedianMs: Number.NaN, pressMedianMs: 64 } : null);

    expect(resolved.kinematics.reportHz).toBe(DEFAULT_KINEMATICS.reportHz);
    expect(resolved.kinematics.maxVel).toBe(DEFAULT_KINEMATICS.maxVel);
    expect(resolved.kinematics.gapMedianMs).toBe(DEFAULT_KINEMATICS.gapMedianMs);
    expect(resolved.kinematics.pressMedianMs).toBe(64);
    expect(resolved.fitted).toEqual(["pressMedianMs"]);
  });

  it("refuses a number no hand could produce, and keeps the prior", () => {
    // A real capture on this phone produced maxVel = 2 697 248 px/s: two frames microseconds apart. It looked measured
    // and meant nothing; the plausible ranges are what keeps it out of the choreographer.
    const resolved = resolveKinematics(profile, (key) => (key === "22122rk93c" ? { maxVel: 2_697_248, reportHz: 118 } : null));

    expect(resolved.kinematics.maxVel).toBe(DEFAULT_KINEMATICS.maxVel);
    expect(resolved.kinematics.reportHz).toBe(118);
    expect(resolved.fitted).toEqual(["reportHz"]);
  });
  it("describes where the numbers came from, in a sentence a person reads", () => {
    const family = resolveKinematics(profile, (key) => (key === "mt6895" ? { maxVel: 7_000, fitted: ["maxVel"] } : null));
    expect(describeKinematics(family)).toBe("Calibrated from the mt6895 family: maxVel.");
  });
});

describe("fileLookup", () => {
  it("reads a stored fit and treats a missing file as no answer", () => {
    const dir = workspace();
    writeFileSync(join(dir, "kinematics.mt6895.json"), JSON.stringify({ maxVel: 6_800, fitted: ["maxVel"] }));

    const lookup = fileLookup(dir);
    expect(lookup("mt6895")).toMatchObject({ maxVel: 6_800 });
    expect(lookup("22122rk93c")).toBeNull();
  });

  it("treats a torn file as no answer rather than failing the session", () => {
    const dir = workspace();
    writeFileSync(join(dir, "kinematics.mt6895.json"), "{ not json");
    expect(fileLookup(dir)("mt6895")).toBeNull();
  });
});
