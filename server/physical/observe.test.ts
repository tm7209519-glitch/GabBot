import { describe, expect, it } from "vitest";

import { applyProbe } from "./observe.ts";
import type { ProbeRun } from "./probe.ts";

const run = (patch: Partial<ProbeRun> = {}): ProbeRun => ({
  serial: "R58M12ABCDE",
  botId: "bot-7",
  startedAt: "2026-11-16T00:00:00.000Z",
  rounds: 30,
  metrics: {},
  baseline: {},
  ...patch,
});

function registry() {
  const stopped: Array<[string, boolean]> = [];
  return {
    stopped,
    phones: {
      suspend: async (serial: string, suspended: boolean) => {
        if (serial === "MISSING") throw new Error("That phone is not one of this computer's");
        stopped.push([serial, suspended]);
      },
    },
  };
}

describe("applyProbe", () => {
  it("leaves a channel alone while every metric sits inside the baseline", async () => {
    const { phones, stopped } = registry();
    const outcome = await applyProbe(run({
      metrics: { captchaRate: 0.12 },
      baseline: { captchaRate: { mean: 0.1, sd: 0.05 } },
    }), phones);

    expect(outcome.suspended).toBe(false);
    expect(outcome.severity).toBe(0);
    expect(stopped).toEqual([]);
  });

  it("stops the phone when a metric moves past two standard deviations", async () => {
    const { phones, stopped } = registry();
    const outcome = await applyProbe(run({
      metrics: { riskPrompt: 0.4 },
      baseline: { riskPrompt: { mean: 0.1, sd: 0.05 } },
    }), phones);

    expect(outcome.suspended).toBe(true);
    expect(outcome.verdict.over[0]?.metric).toBe("riskPrompt");
    expect(outcome.severity).toBeGreaterThan(0);
    expect(stopped).toEqual([["R58M12ABCDE", true]]);
  });

  it("passes the registry's own refusal back, so the caller knows the phone was not stopped", async () => {
    const { phones } = registry();
    await expect(applyProbe(run({
      serial: "MISSING",
      metrics: { riskPrompt: 0.4 },
      baseline: { riskPrompt: { mean: 0.1, sd: 0.05 } },
    }), phones)).rejects.toThrow(/not one of this computer/);
  });

  it("does not stop a phone for a metric it has no baseline for", async () => {
    const { phones, stopped } = registry();
    const outcome = await applyProbe(run({ metrics: { loginDropRate: 0.9 } }), phones);

    expect(outcome.suspended).toBe(false);
    expect(outcome.verdict.unbaselined).toEqual(["loginDropRate"]);
    expect(stopped).toEqual([]);
  });
});
