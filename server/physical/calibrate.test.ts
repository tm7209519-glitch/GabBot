import { describe, expect, it } from "vitest";

import { fitKinematics, parseGetevent, profileFile } from "./calibrate.ts";
import { DEFAULT_KINEMATICS } from "./types.ts";

/** `getevent -lt` lines for one finger: a tracking id, one report per frame, then the lift. */
function finger(options: { startAt: number; points: Array<[number, number]>; dtMs: number; tracking: number; pressure?: number }): string[] {
  const lines: string[] = [];
  const stamp = (ms: number) => `[${(ms / 1_000).toFixed(6).padStart(12, " ")}]`;
  lines.push(`${stamp(options.startAt)} EV_ABS       ABS_MT_TRACKING_ID   ${options.tracking.toString(16).padStart(8, "0")}`);
  options.points.forEach(([x, y], index) => {
    const at = options.startAt + index * options.dtMs;
    lines.push(`${stamp(at)} EV_ABS       ABS_MT_POSITION_X    ${x.toString(16).padStart(8, "0")}`);
    lines.push(`${stamp(at)} EV_ABS       ABS_MT_POSITION_Y    ${y.toString(16).padStart(8, "0")}`);
    lines.push(`${stamp(at)} EV_ABS       ABS_MT_PRESSURE      ${(options.pressure ?? 160).toString(16).padStart(8, "0")}`);
    lines.push(`${stamp(at)} EV_SYN       SYN_REPORT           00000000`);
  });
  const end = options.startAt + (options.points.length - 1) * options.dtMs;
  lines.push(`${stamp(end)} EV_ABS       ABS_MT_TRACKING_ID   ffffffff`);
  lines.push(`${stamp(end)} EV_SYN       SYN_REPORT           00000000`);
  return lines;
}

/** Thirty swipes and ten taps, the shape of the M0 capture. */
function capture(): string {
  const lines: string[] = [];
  let at = 1_000;
  for (let index = 0; index < 30; index++) {
    const points: Array<[number, number]> = Array.from({ length: 12 }, (_unused, frame) => [200 + frame * 60, 400 + frame * 100]);
    lines.push(...finger({ startAt: at, points, dtMs: 8.33, tracking: index + 1 }));
    at += 120 + 400;
  }
  for (let index = 0; index < 10; index++) {
    lines.push(...finger({ startAt: at, points: Array.from({ length: 9 }, () => [540, 900] as [number, number]), dtMs: 8, tracking: 100 + index }));
    at += 72 + 420;
  }
  return lines.join("\n");
}

describe("parseGetevent", () => {
  it("reads one report per frame, not one report per finger", () => {
    const parsed = parseGetevent(finger({ startAt: 1_000, points: [[100, 200], [160, 260], [220, 320]], dtMs: 10, tracking: 1 }).join("\n"));

    expect(parsed.segments).toHaveLength(1);
    expect(parsed.segments[0]).toMatchObject({ kind: "swipe", frames: 3 });
  });

  it("tells a swipe from a press by how far the finger went", () => {
    const parsed = parseGetevent([
      ...finger({ startAt: 1_000, points: [[100, 100], [400, 900]], dtMs: 10, tracking: 1 }),
      ...finger({ startAt: 2_000, points: [[540, 900], [541, 901]], dtMs: 10, tracking: 2 }),
    ].join("\n"));

    expect(parsed.segments.map((segment) => segment.kind)).toEqual(["swipe", "press"]);
  });

  it("counts the panel's own sampling rate", () => {
    const parsed = parseGetevent(finger({ startAt: 1_000, points: Array.from({ length: 20 }, (_unused, frame) => [100 + frame * 10, 100]), dtMs: 8, tracking: 1 }).join("\n"));
    expect(parsed.frameHz).toBe(125);
  });

  it("survives a log with other devices' events in it", () => {
    const parsed = parseGetevent([
      "[   1.000000] EV_KEY       KEY_VOLUMEUP        00000001",
      "[   1.000000] EV_SYN       SYN_REPORT           00000000",
      ...finger({ startAt: 1_000, points: [[10, 10], [200, 200]], dtMs: 10, tracking: 1 }),
      "this line is not an event at all",
    ].join("\n"));

    expect(parsed.segments).toHaveLength(1);
    expect(parsed.ignored).toBeGreaterThan(0);
  });

  it("returns nothing for a log with no touches", () => {
    expect(parseGetevent("").segments).toEqual([]);
  });
});

describe("fitKinematics", () => {
  it("fits the four things a touch log can actually answer", () => {
    const fit = fitKinematics(parseGetevent(capture()));

    expect(fit.fitted).toEqual(expect.arrayContaining(["reportHz", "maxVel", "pressMedianMs"]));
    expect(fit.kinematics.reportHz).toBeGreaterThan(100);
    expect(fit.kinematics.maxVel).toBeGreaterThan(1_000);
    expect(fit.kinematics.pressMedianMs).toBeGreaterThanOrEqual(28);
  });

  it("says which numbers are still guesses, instead of passing priors off as measurements", () => {
    const fit = fitKinematics(parseGetevent(capture()));

    expect(fit.fitted).not.toContain("fittsA");
    expect(fit.fitted).not.toContain("tapSigmaK");
    expect(fit.notes.join(" ")).toMatch(/fittsA\/fittsB/);
    expect(fit.notes.join(" ")).toMatch(/dwell/);
    expect(fit.kinematics.fittsA).toBe(DEFAULT_KINEMATICS.fittsA);
  });

  it("keeps every prior when the log is too thin to say anything", () => {
    const fit = fitKinematics(parseGetevent(finger({ startAt: 1_000, points: [[10, 10], [20, 20]], dtMs: 10, tracking: 1 }).join("\n")));

    // Two frames are enough for the sampling rate and nothing else.
    expect(fit.fitted).toEqual(["reportHz"]);
    expect(fit.kinematics.maxVel).toBe(DEFAULT_KINEMATICS.maxVel);
    expect(fit.kinematics.pressMedianMs).toBe(DEFAULT_KINEMATICS.pressMedianMs);
    expect(fit.kinematics.fittsA).toBe(DEFAULT_KINEMATICS.fittsA);
    expect(fit.notes.length).toBeGreaterThan(0);
  });

  it("writes a profile that names the model and what was measured", () => {
    const fit = fitKinematics(parseGetevent(capture()));
    const written = JSON.parse(profileFile("Pixel 8", fit));

    expect(written.model).toBe("Pixel 8");
    expect(written.reportHz).toBe(fit.kinematics.reportHz);
    expect(written.fitted).toEqual(fit.fitted);
    expect(Array.isArray(written.notes)).toBe(true);
  });
});
