import { describe, expect, it } from "vitest";

import { createReportClock } from "./clock.ts";

function seeded(seed = 1) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

const stats = (values: number[]) => {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { mean, sd: Math.sqrt(variance), cv: Math.sqrt(variance) / mean };
};

describe("createReportClock", () => {
  it("sends reports at roughly the panel's rate", () => {
    const clock = createReportClock({ rng: seeded(3) });
    const intervals = Array.from({ length: 4_000 }, () => clock.next());
    const { mean } = stats(intervals);

    expect(mean).toBeGreaterThan(7.4);
    expect(mean).toBeLessThan(9.4);
  });

  it("varies enough to not be a metronome, and not so much that it looks random", () => {
    // A CV near zero is the machine signature a fixed sleep produces. The reference design's measured range is
    // 0.08–0.15 for a real panel; these numbers still need a phone of their own to be tuned against.
    const clock = createReportClock({ rng: seeded(5) });
    const { cv } = stats(Array.from({ length: 8_000 }, () => clock.next()));

    expect(cv).toBeGreaterThan(0.04);
    expect(cv).toBeLessThan(0.2);
  });

  it("sometimes drops a report, which shows up as one long gap", () => {
    const clock = createReportClock({ rng: seeded(7), dropP: 0.05 });
    const intervals = Array.from({ length: 4_000 }, () => clock.next());
    const nominal = 1000 / 120;
    const long = intervals.filter((interval) => interval > nominal * 1.5).length;

    expect(long / intervals.length).toBeGreaterThan(0.02);
    expect(long / intervals.length).toBeLessThan(0.12);
  });

  it("keeps every interval positive, so a caller can always wait on it", () => {
    const clock = createReportClock({ rng: seeded(11), baseHz: 240, jitter: 0.2 });
    for (const interval of Array.from({ length: 1_000 }, () => clock.next())) {
      expect(interval).toBeGreaterThan(0);
      expect(interval).toBeLessThan(50);
    }
  });
});
