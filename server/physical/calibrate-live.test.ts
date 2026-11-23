import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MIN_SEGMENTS, storeCalibration } from "./calibrate-live.ts";
import { fileLookup, resolveKinematics } from "./kinematics.ts";

const made: string[] = [];
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-calibrate-live-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const stamp = (ms: number) => `[${(ms / 1_000).toFixed(6).padStart(12, " ")}]`;

/** `getevent -lt` lines for one finger: tracking id, one report per frame, then the lift. */
function finger(startAt: number, points: Array<[number, number]>, dtMs: number, tracking: number): string[] {
  const lines = [`${stamp(startAt)} EV_ABS       ABS_MT_TRACKING_ID   ${tracking.toString(16).padStart(8, "0")}`];
  points.forEach(([x, y], index) => {
    const at = startAt + index * dtMs;
    lines.push(`${stamp(at)} EV_ABS       ABS_MT_POSITION_X    ${x.toString(16).padStart(8, "0")}`);
    lines.push(`${stamp(at)} EV_ABS       ABS_MT_POSITION_Y    ${y.toString(16).padStart(8, "0")}`);
    lines.push(`${stamp(at)} EV_SYN       SYN_REPORT           00000000`);
  });
  return lines;
}

/** `swipes` swipes of `frames` frames each, 8.33 ms apart. */
function capture(swipes: number, frames = 12): string {
  const lines: string[] = [];
  let at = 1_000;
  for (let index = 0; index < swipes; index++) {
    lines.push(...finger(at, Array.from({ length: frames }, (_u, f) => [200 + f * 60, 400 + f * 100] as [number, number]), 8.33, index + 1));
    at += 120 + 400;
  }
  return lines.join("\n");
}

const profile = { model: "22122RK93C", soc: "mt6895" };

describe("storeCalibration", () => {
  it("writes a model-keyed profile that the resolver then prefers over the priors", () => {
    const dataDir = workspace();
    const result = storeCalibration(profile, capture(8), { dataDir });

    expect(result.model).toBe("22122RK93C");
    expect(result.file).toBe(join(dataDir, "physical", "profiles", "kinematics.22122rk93c.json"));
    expect(result.fitted.length).toBeGreaterThan(0);

    // The loop that matters: what the phone measured is what the choreographer will use.
    const resolved = resolveKinematics(profile, fileLookup(join(dataDir, "physical", "profiles")));
    expect(resolved.source).toBe("model");
    expect(resolved.kinematics.reportHz).toBe(result.frameHz);
  });

  it("refuses a capture too thin to be anything but noise", () => {
    const dataDir = workspace();
    expect(() => storeCalibration(profile, capture(MIN_SEGMENTS - 1), { dataDir }))
      .toThrow(/swipe around the screen/);
  });

  it("writes nothing when it refuses, so the priors stay in place", () => {
    const dataDir = workspace();
    try { storeCalibration(profile, capture(1), { dataDir }); } catch {}
    const resolved = resolveKinematics(profile, fileLookup(join(dataDir, "physical", "profiles")));
    expect(resolved.source).toBe("default");
  });

  it("records what was measured, so a later reader knows the rest are priors", () => {
    const dataDir = workspace();
    const result = storeCalibration(profile, capture(10), { dataDir });
    const written = JSON.parse(readFileSync(result.file, "utf8"));

    expect(written.model).toBe("22122RK93C");
    expect(written.fitted).toEqual(result.fitted);
    expect(written.notes.join(" ")).toMatch(/fittsA\/fittsB/);
  });
});
