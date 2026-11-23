import { describe, expect, it } from "vitest";

import { judge, METRIC_WEIGHT, severity, type ProbeRun } from "./probe.ts";

const run = (patch: Partial<ProbeRun> = {}): ProbeRun => ({
  serial: "R58M12ABCDE",
  botId: "bot-7",
  startedAt: "2026-11-16T00:00:00.000Z",
  rounds: 30,
  metrics: {},
  baseline: {},
  ...patch,
});

describe("judge", () => {
  it("says nothing when every metric sits inside the person's own spread", () => {
    const verdict = judge(run({
      metrics: { captchaRate: 0.11, actionFailRate: 0.2 },
      baseline: { captchaRate: { mean: 0.1, sd: 0.05 }, actionFailRate: { mean: 0.2, sd: 0.08 } },
    }));

    expect(verdict.flagged).toBe(false);
    expect(verdict.over).toEqual([]);
  });

  it("flags a channel whose risk prompt moved by more than two standard deviations", () => {
    const verdict = judge(run({
      metrics: { riskPrompt: 0.4 },
      baseline: { riskPrompt: { mean: 0.1, sd: 0.05 } },
    }));

    expect(verdict.flagged).toBe(true);
    expect(verdict.over[0]?.metric).toBe("riskPrompt");
    expect(verdict.over[0]?.deviations).toBeCloseTo(6, 5);
  });

  it("counts a flat baseline as a signal the moment it moves at all", () => {
    const verdict = judge(run({ metrics: { reauthRate: 0.02 }, baseline: { reauthRate: { mean: 0, sd: 0 } } }));
    expect(verdict.flagged).toBe(true);
    expect(verdict.over[0]?.deviations).toBe(Number.POSITIVE_INFINITY);
  });

  it("reports a metric it cannot judge instead of inventing a baseline", () => {
    const verdict = judge(run({ metrics: { loginDropRate: 0.3 }, baseline: {} }));
    expect(verdict.flagged).toBe(false);
    expect(verdict.unbaselined).toEqual(["loginDropRate"]);
  });

  it("puts the worst deviation first, so the first line is the thing to fix", () => {
    const verdict = judge(run({
      metrics: { captchaRate: 0.35, riskPrompt: 0.4 },
      baseline: { captchaRate: { mean: 0.1, sd: 0.1 }, riskPrompt: { mean: 0.1, sd: 0.05 } },
    }));

    expect(verdict.over.map(({ metric }) => metric)).toEqual(["riskPrompt", "captchaRate"]);
  });
});

describe("severity", () => {
  it("weighs a risk prompt above a failed action, because the platform said so out loud", () => {
    expect(METRIC_WEIGHT.riskPrompt).toBeGreaterThan(METRIC_WEIGHT.actionFailRate);
    const loud = severity(judge(run({ metrics: { riskPrompt: 0.3 }, baseline: { riskPrompt: { mean: 0.1, sd: 0.05 } } })));
    const quiet = severity(judge(run({ metrics: { actionFailRate: 0.3 }, baseline: { actionFailRate: { mean: 0.1, sd: 0.05 } } })));
    expect(loud).toBeGreaterThan(quiet);
  });
});
