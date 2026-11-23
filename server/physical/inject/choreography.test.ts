import { describe, expect, it } from "vitest";

import { DEFAULT_KINEMATICS, type Kinematics } from "../types.ts";
import { dwellMs, gapMs, planScroll, planSwipe, planSwipeWithOvershoot, planTap, pressMs, tapOffset } from "./choreography.ts";

/** A fixed-seed generator: the same gesture every run, so a threshold can be asserted at all. */
function seeded(seed = 1) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

const K: Kinematics = { ...DEFAULT_KINEMATICS };
const SCREEN = { w: 1_080, h: 2_400 };
const frameBudget = (K.maxVel / K.reportHz);   // 54.2 px at 120 Hz

describe("planSwipe", () => {
  it("never moves faster than a real panel can sample", () => {
    // The regression this exists for: forgetting `frac` makes the main movement run 1.4× too fast, and one frame of
    // 85 px at 120 Hz is 10 000 px/s — the most obvious machine signature there is.
    for (const [from, to] of [
      [{ x: 540, y: 1_900 }, { x: 540, y: 700 }],
      [{ x: 100, y: 300 }, { x: 980, y: 2_100 }],
      [{ x: 500, y: 1_200 }, { x: 520, y: 1_150 }],
    ] as const) {
      const specs = planSwipe(from, to, K, seeded(7));
      const steps = specs.slice(1).map((spec, index) => Math.hypot(spec.x - specs[index]!.x, spec.y - specs[index]!.y));
      const p95 = [...steps].sort((a, b) => a - b)[Math.floor(steps.length * 0.95)] ?? 0;
      expect(p95).toBeLessThanOrEqual(frameBudget + 5);
    }
  });

  it("starts where the finger landed and ends where it aimed", () => {
    const from = { x: 300, y: 2_000 };
    const to = { x: 700, y: 900 };
    const specs = planSwipe(from, to, K, seeded(3));

    expect(specs.length).toBeGreaterThanOrEqual(3);
    expect(Math.hypot(specs[0]!.x - from.x, specs[0]!.y - from.y)).toBeLessThan(3);
    expect(Math.hypot(specs.at(-1)!.x - to.x, specs.at(-1)!.y - to.y)).toBeLessThan(6);
  });

  it("takes longer for a longer distance, and stays inside a plausible duration", () => {
    const short = planSwipe({ x: 500, y: 1_200 }, { x: 500, y: 900 }, K, seeded(11));
    const long = planSwipe({ x: 500, y: 2_200 }, { x: 500, y: 300 }, K, seeded(11));
    const duration = (specs: typeof short) => specs.reduce((sum, spec) => sum + spec.holdMs, 0);

    expect(duration(long)).toBeGreaterThan(duration(short));
    expect(duration(long)).toBeGreaterThan(300);
    expect(duration(long)).toBeLessThan(3_000);
  });

  it("gives every report the same hold, so the clock alone decides the rhythm", () => {
    const specs = planSwipe({ x: 100, y: 100 }, { x: 900, y: 900 }, K, seeded(5));
    const holds = new Set(specs.map((spec) => spec.holdMs.toFixed(6)));
    expect(holds.size).toBe(1);
  });

  it("settles near the landing point instead of trembling there", () => {
    const to = { x: 700, y: 900 };
    const specs = planSwipe({ x: 300, y: 2_000 }, to, K, seeded(13));
    const tail = specs.slice(-3).map((spec) => Math.hypot(spec.x - to.x, spec.y - to.y));
    const head = specs.slice(1, 4).map((spec) => Math.hypot(spec.x - specs[0]!.x, spec.y - specs[0]!.y));
    expect(Math.max(...tail)).toBeLessThan(Math.max(...head) + 4);
  });
});

describe("planSwipeWithOvershoot", () => {
  it("goes past a long target and comes back, as a hand correcting itself", () => {
    const from = { x: 540, y: 2_100 };
    const to = { x: 540, y: 500 };
    const specs = planSwipeWithOvershoot(from, to, SCREEN, K, seeded(17));

    const furthest = Math.min(...specs.map((spec) => spec.y));
    expect(furthest).toBeLessThan(to.y);
    expect(Math.hypot(specs.at(-1)!.x - to.x, specs.at(-1)!.y - to.y)).toBeLessThan(8);
  });

  it("leaves a short swipe alone", () => {
    const plain = planSwipe({ x: 540, y: 1_400 }, { x: 540, y: 1_300 }, K, seeded(19));
    const same = planSwipeWithOvershoot({ x: 540, y: 1_400 }, { x: 540, y: 1_300 }, SCREEN, K, seeded(19));
    expect(same.length).toBe(plain.length);
  });
});

describe("planScroll", () => {
  it("moves the content up by the share asked for, and never off the screen", () => {
    const specs = planScroll(SCREEN, 0.55, K, seeded(23));
    const travelled = specs[0]!.y - specs.at(-1)!.y;

    expect(travelled).toBeGreaterThan(SCREEN.h * 0.4);
    expect(travelled).toBeLessThan(SCREEN.h * 0.7);
    for (const spec of specs) {
      expect(spec.x).toBeGreaterThanOrEqual(0);
      expect(spec.y).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("taps, presses and waits", () => {
  it("lands near the middle of a control, never outside it", () => {
    const box = { x: 100, y: 200, w: 60, h: 40 };
    const rng = seeded(29);
    for (let index = 0; index < 500; index++) {
      const { dx, dy } = tapOffset(box, K, rng);
      expect(Math.abs(dx)).toBeLessThanOrEqual(0.45 * 40);
      expect(Math.abs(dy)).toBeLessThanOrEqual(0.45 * 40);
    }
  });

  it("keeps a tap inside the box it aimed at", () => {
    const box = { x: 100, y: 200, w: 8, h: 8 };
    const rng = seeded(31);
    for (let index = 0; index < 200; index++) {
      const { point } = planTap(box, K, rng);
      expect(point.x).toBeGreaterThanOrEqual(box.x);
      expect(point.x).toBeLessThanOrEqual(box.x + box.w);
      expect(point.y).toBeGreaterThanOrEqual(box.y);
      expect(point.y).toBeLessThanOrEqual(box.y + box.h);
    }
  });

  it("presses for tens of milliseconds, never for zero", () => {
    const rng = seeded(37);
    const presses = Array.from({ length: 2_000 }, () => pressMs(K, rng)).sort((a, b) => a - b);
    const median = presses[1_000]!;

    expect(presses[0]!).toBeGreaterThanOrEqual(28);
    expect(median).toBeGreaterThan(50);
    expect(median).toBeLessThan(100);
  });

  it("waits between taps with a long tail, not a fixed gap", () => {
    const rng = seeded(41);
    const gaps = Array.from({ length: 4_000 }, () => gapMs(K, rng)).sort((a, b) => a - b);
    const median = gaps[2_000]!;
    const ninetieth = gaps[3_600]!;

    expect(median).toBeGreaterThan(250);
    expect(median).toBeLessThan(560);
    // The hesitant tail: the ninetieth percentile is well past the median, which a fixed sleep never produces.
    expect(ninetieth).toBeGreaterThan(median * 1.8);
  });

  it("dwells for seconds, which is what reading looks like", () => {
    const rng = seeded(43);
    const dwells = Array.from({ length: 2_000 }, () => dwellMs(K, rng)).sort((a, b) => a - b);
    const median = dwells[1_000]!;

    expect(median).toBeGreaterThan(1_500);
    expect(median).toBeLessThan(3_800);
  });
});
