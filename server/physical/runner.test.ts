import { describe, expect, it } from "vitest";

import type { TouchBackend, TouchSpec } from "./types.ts";
import { planSession, parseScenario, type AppProfile } from "./scenario.ts";
import { runSession } from "./runner.ts";

const CONTROL = { w: 1_080, h: 2_400 };
const PROFILE: AppProfile = {
  package: "com.example.target",
  fingerprint: [],
  widgets: { like_button: { x: 980, y: 1_100, w: 60, h: 60 } },
};

function seeded(seed = 1) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

const scenario = (tier: "content" | "social" | "tx" = "content") => parseScenario(`
app: x
scenario: y
tier: ${tier}
steps:
  - {kind: dwell, ms: [10, 20]}
  - {kind: scroll, ratio: [0.5, 0.5], repeat: [2, 2]}
  - {kind: tap, target: like_button}
`);

/** Records what the backend was asked to play, without touching a phone. */
function backend() {
  const played: TouchSpec[][] = [];
  const stub: TouchBackend = {
    caps: { hasPressure: true, hasArea: false, maxFingers: 1, maxRateHz: 120, coordSpace: "panel", zeroFootprint: false },
    open: async () => {},
    close: async () => {},
    play: async (specs) => { played.push(specs); },
  };
  return { stub, played };
}

describe("runSession", () => {
  it("plays a gesture for every action that moves a finger, and only pauses for a dwell", async () => {
    const plan = planSession(scenario(), CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(3), profile: PROFILE });
    const { stub, played } = backend();
    const outcome = await runSession(plan, { backend: stub, control: () => CONTROL, wait: async () => {} });

    const gestures = plan.actions.filter((action) => action.kind !== "dwell").length;
    expect(outcome.played).toBe(gestures);
    expect(played).toHaveLength(gestures);
    expect(outcome.stopped).toBeNull();
  });

  it("plays the scroll the plan already worked out, without re-planning it", async () => {
    const plan = planSession(scenario(), CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(5), profile: PROFILE });
    const { stub, played } = backend();
    await runSession(plan, { backend: stub, control: () => CONTROL, wait: async () => {} });

    const scroll = plan.actions.find((action) => action.kind === "scroll");
    expect(scroll?.kind).toBe("scroll");
    if (scroll?.kind === "scroll") expect(played[0]).toBe(scroll.specs);
  });

  it("turns a tap into a press that stays put, as long as the finger did", async () => {
    const plan = planSession(scenario(), CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(7), profile: PROFILE });
    const { stub, played } = backend();
    await runSession(plan, { backend: stub, control: () => CONTROL, wait: async () => {} });

    const tap = plan.actions.find((action) => action.kind === "tap");
    expect(tap?.kind).toBe("tap");
    const press = played.at(-1)!;
    if (tap?.kind === "tap") {
      expect(press.length).toBeGreaterThanOrEqual(2);
      expect(press.every((spec) => spec.x === tap.point.x && spec.y === tap.point.y)).toBe(true);
      expect(press.reduce((sum, spec) => sum + spec.holdMs, 0)).toBeCloseTo(tap.holdMs, 5);
    }
  });

  it("waits the plan's own gap after every action", async () => {
    const plan = planSession(scenario(), CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(11), profile: PROFILE });
    const { stub } = backend();
    const waits: number[] = [];
    await runSession(plan, { backend: stub, control: () => CONTROL, wait: async (ms) => { waits.push(ms); } });

    expect(waits).toHaveLength(plan.actions.length);
    expect(waits).toEqual(plan.actions.map((action) => action.gapMs));
  });

  it("stops at once when the session is aborted, and says how much it did", async () => {
    const plan = planSession(scenario(), CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(13), profile: PROFILE });
    const { stub } = backend();
    const abort = new AbortController();
    let seen = 0;
    const outcome = await runSession(plan, {
      backend: stub,
      control: () => CONTROL,
      wait: async () => {},
      signal: abort.signal,
      onAction: () => {
        seen += 1;
        if (seen === 2) abort.abort();
      },
    });

    expect(outcome.stopped).toBe("aborted");
    expect(outcome.played + outcome.skipped).toBe(plan.actions.length);
    expect(outcome.played).toBeLessThan(plan.actions.length);
  });

  it("asks before a transaction tap, and stops when the person says no", async () => {
    const plan = planSession(scenario("tx"), CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(17), profile: PROFILE });
    const { stub, played } = backend();
    const asked: string[] = [];
    const outcome = await runSession(plan, {
      backend: stub,
      control: () => CONTROL,
      wait: async () => {},
      confirm: async (action) => { asked.push(action.kind); return false; },
    });

    expect(asked).toEqual(["tap"]);
    expect(outcome.stopped).toBe("refused");
    // Everything before the tap already happened — scrolls, and any stray tap the plan spent its budget on.
    expect(played).toHaveLength(plan.actions.filter((action) => action.kind !== "dwell" && action.kind !== "tap").length);
  });

  it("refuses to touch a screen whose size it does not have", async () => {
    const plan = planSession(scenario(), CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(19), profile: PROFILE });
    const { stub } = backend();
    const outcome = await runSession(plan, { backend: stub, control: () => undefined, wait: async () => {} });

    expect(outcome.stopped).toBe("no-screen");
    expect(outcome.played).toBe(0);
  });
});
