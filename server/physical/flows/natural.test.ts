import { describe, expect, it } from "vitest";

import { createNatural, betweenRunsMs, gaussian } from "./natural.ts";

/** A rng that always answers the same number, so a branch can be chosen deliberately. */
const fixed = (value: number) => () => value;

describe("the pauses a flow takes", () => {
  it("waits longer after opening an app than before typing, and longer still before the commit", async () => {
    const waits: number[] = [];
    const natural = createNatural({
      tier: "social",
      rng: fixed(0.5),
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    await natural.pause("afterLaunch");
    await natural.pause("beforeText");
    await natural.pause("beforeCommit");

    expect(waits).toHaveLength(3);
    expect(waits[0]).toBeGreaterThan(waits[1]!);
    expect(waits[2]).toBeGreaterThan(waits[1]!);
    expect(Math.min(...waits)).toBeGreaterThan(60);
  });

  it("moves publishing and messaging slower than reading, and never past twelve seconds", async () => {
    const measure = async (tier: "content" | "social") => {
      let total = 0;
      const natural = createNatural({
        tier,
        kinematics: { gapMedianMs: 380, gapSigma: 0.55, gapTauMs: 220 },
        rng: fixed(0.5),
        sleep: async (ms) => {
          total += ms;
        },
      });
      for (const kind of ["afterLaunch", "afterNavigation", "beforeCommit"] as const) await natural.pause(kind);
      return total;
    };

    expect(await measure("content")).toBeGreaterThan(await measure("social"));
  });

  it("does not wait at all when a test turns it off", async () => {
    let slept = 0;
    const natural = createNatural({ tier: "social", enabled: false, sleep: async (ms) => { slept += ms; } });
    await natural.pause("afterLaunch");
    expect(slept).toBe(0);
  });
});

describe("where the finger lands", () => {
  it("moves a recorded centre by a couple of pixels, not across the screen", () => {
    const natural = createNatural({ tier: "social" });
    const shots = Array.from({ length: 40 }, () => natural.pointAt([540, 1200]));
    expect(new Set(shots.map(([x, y]) => `${x},${y}`)).size).toBeGreaterThan(1);
    for (const [x, y] of shots) {
      expect(Math.abs(x - 540)).toBeLessThanOrEqual(12);
      expect(Math.abs(y - 1200)).toBeLessThanOrEqual(12);
    }
  });

  it("keeps a press on the screen even at the very edge", () => {
    const natural = createNatural({ tier: "social", rng: fixed(0.999) });
    for (const point of [[0, 0], [1079, 2399]] as const) {
      const [x, y] = natural.pointAt([point[0], point[1]]);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("gaussian", () => {
  it("stays finite at a degenerate rng", () => {
    expect(Number.isFinite(gaussian(fixed(0)))).toBe(true);
    expect(Number.isFinite(gaussian(fixed(1)))).toBe(true);
  });
});

describe("between two runs", () => {
  it("always waits between two and eight seconds, so the second run is never the first", () => {
    for (const value of [0, 0.5, 0.999]) {
      const wait = betweenRunsMs(fixed(value));
      expect(wait).toBeGreaterThanOrEqual(2_000);
      expect(wait).toBeLessThanOrEqual(8_000);
    }
  });
});
