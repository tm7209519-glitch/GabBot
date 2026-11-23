import { describe, expect, it } from "vitest";

import { pressureAt } from "./pressure.ts";

const fixed = (value: number) => () => value;

describe("pressureAt", () => {
  it("starts light and reaches the peak within 20 ms", () => {
    const atTouch = pressureAt(0, 200, fixed(0.5));
    const settled = pressureAt(20, 200, fixed(0.5));

    expect(atTouch).toBeCloseTo(0.55, 2);
    expect(settled).toBeGreaterThan(0.85);
    expect(settled).toBeLessThan(0.96);
  });

  it("rises without a step, so the derivative does not jump", () => {
    const samples = [0, 4, 8, 12, 16, 20].map((elapsed) => pressureAt(elapsed, 200, fixed(0.5)));
    for (let index = 1; index < samples.length; index++) {
      expect(samples[index]!).toBeGreaterThan(samples[index - 1]!);
    }
  });

  it("falls away before the lift, so the release is visible in the axis", () => {
    const held = pressureAt(100, 200, fixed(0.5));
    const almostUp = pressureAt(190, 200, fixed(0.5));

    expect(almostUp).toBeLessThan(held * 0.7);
  });

  it("stays inside what a pressure axis can carry", () => {
    for (const peak of [0, 0.5, 1]) {
      for (const elapsed of [-5, 0, 10, 199, 250]) {
        const value = pressureAt(elapsed, 200, fixed(peak));
        expect(value).toBeGreaterThanOrEqual(0.05);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });

  it("differs from one contact to the next, because a hand does not repeat itself", () => {
    const one = pressureAt(50, 200, fixed(0));
    const other = pressureAt(50, 200, fixed(1));
    expect(other).toBeGreaterThan(one);
  });
});
