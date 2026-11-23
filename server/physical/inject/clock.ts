// When each report is written.
//
// The reference design's third locked decision: timing lives in the injection layer, not in the planner. A planner's
// sleep jitter never reaches eventTime, but the interval between two reports does — the phone timestamps each one as
// it arrives. So the rhythm is generated here, on a monotonic accumulator, with scan-rate drift, per-frame jitter and
// the odd dropped report.
export type ReportClock = {
  /** Milliseconds to wait before the next report. */
  next(): number;
  reset(): void;
};

export type ReportClockOptions = {
  rng: () => number;
  /** The panel's refresh rate, around which the real one drifts. */
  baseHz?: number;
  /** Fraction of one interval that a frame may deviate by. */
  jitter?: number;
  /** Probability that the controller drops a report, which doubles the next interval. */
  dropP?: number;
};

export function createReportClock({ rng, baseHz = 120, jitter = 0.08, dropP = 0.01 }: ReportClockOptions): ReportClock {
  return {
    next() {
      // A panel's real rate is not its nominal one, and it wanders.
      const hz = baseHz * (0.96 + rng() * 0.08);
      let interval = (1000 / hz) * (1 + (rng() * 2 - 1) * jitter);
      // A dropped report shows up as one long gap, not as a faster follow-up.
      if (rng() < dropP) interval *= 1.8 + rng() * 0.4;
      return interval;
    },
    reset() {},
  };
}
