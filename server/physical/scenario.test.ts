import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { DEFAULT_KINEMATICS } from "./types.ts";
import {
  parseScenario, planSession, personalitySeed, ScreenMismatch, sessionKinematics, TIER_RULES, verifyScreen, type AppProfile,
} from "./scenario.ts";

function seeded(seed = 1) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

const CONTROL = { w: 1_080, h: 2_400 };

const PROFILE: AppProfile = {
  package: "com.example.target",
  fingerprint: [{ name: "feed", box: { x: 0, y: 0, w: 1_080, h: 1_200 } }],
  widgets: { like_button: { x: 980, y: 1_100, w: 60, h: 60 }, search: { x: 900, y: 80, w: 60, h: 60 } },
};

const browse = (tier: "content" | "social" | "tx" = "content") => parseScenario(`
app: com.example.target
scenario: browse_feed
tier: ${tier}
steps:
  - {kind: dwell, ms: [1800, 3200]}
  - {kind: scroll, ratio: [0.43, 0.67], repeat: [3, 8]}
  - {kind: rollback, p: 0.22}
  - {kind: tap, target: like_button, p: 0.35}
limits:
  actions_per_session: [40, 90]
  session_minutes: [6, 18]
  rest_minutes: [40, 180]
`);

describe("parseScenario", () => {
  it("reads the file a person wrote, with the defaults the design fixed", () => {
    const scenario = browse();

    expect(scenario.tier).toBe("content");
    expect(scenario.backend).toBe("scrcpy");
    expect(scenario.perception).toBe("L1");
    expect(scenario.adb_policy).toBe("accept");
    expect(scenario.steps).toHaveLength(4);
    expect(scenario.limits.session_minutes).toEqual([6, 18]);
  });

  it("refuses a scenario with no steps, naming the field", () => {
    expect(() => parseScenario("app: x\nscenario: y\nsteps: []")).toThrow(/steps/i);
  });

  it("refuses an adb policy this project cannot keep", () => {
    // bootstrap_then_off is in the reference design but not here: scrcpy needs adb for its own tunnel.
    expect(() => parseScenario("app: x\nscenario: y\nadb_policy: bootstrap_then_off\nsteps:\n  - {kind: wait, ms: [1, 2]}"))
      .toThrow();
  });

  it("keeps every scenario shipped in the repository parseable", () => {
    const dir = fileURLToPath(new URL("./scenarios/", import.meta.url));
    const files = readdirSync(dir).filter((name) => name.endsWith(".yaml"));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      const scenario = parseScenario(readFileSync(join(dir, name), "utf8"));
      expect(scenario.steps.length).toBeGreaterThan(0);
    }
  });
});

describe("tier rules", () => {
  it("makes a transaction tier wait for a person and cap what it does", () => {
    expect(TIER_RULES.tx.confirmTransactions).toBe(true);
    expect(TIER_RULES.tx.txActions).toBe(3);
    expect(TIER_RULES.tx.maxActions).toBeLessThan(TIER_RULES.content.maxActions);
  });

  it("lets a content tier move faster than a social one", () => {
    expect(TIER_RULES.content.gapScale).toBeLessThan(TIER_RULES.social.gapScale);
    expect(TIER_RULES.content.minGapMs).toBe(0);
    expect(TIER_RULES.social.minGapMs).toBeGreaterThan(0);
  });
});

describe("sessionKinematics", () => {
  it("gives one bot the same hand twice", () => {
    const first = sessionKinematics(DEFAULT_KINEMATICS, "bot-7", 3);
    const second = sessionKinematics(DEFAULT_KINEMATICS, "bot-7", 3);
    expect(second).toEqual(first);
  });

  it("moves a bot's hand a little from session to session", () => {
    const first = sessionKinematics(DEFAULT_KINEMATICS, "bot-7", 1);
    const second = sessionKinematics(DEFAULT_KINEMATICS, "bot-7", 2);
    expect(second.gapMedianMs).not.toBe(first.gapMedianMs);
    // Still the same bot: a few per cent apart, never a different person.
    expect(Math.abs(second.gapMedianMs / first.gapMedianMs - 1)).toBeLessThan(0.3);
  });

  it("keeps two bots apart, which is the point of binding the rhythm to the bot", () => {
    expect(personalitySeed("bot-7")).not.toBe(personalitySeed("bot-8"));
    const one = sessionKinematics(DEFAULT_KINEMATICS, "bot-7", 1);
    const other = sessionKinematics(DEFAULT_KINEMATICS, "bot-8", 1);
    expect(other.gapMedianMs).not.toBe(one.gapMedianMs);
  });

  it("stays inside the per-session drift the design allows", () => {
    for (let index = 0; index < 50; index++) {
      const k = sessionKinematics(DEFAULT_KINEMATICS, `bot-${index}`, index);
      expect(Math.abs(k.fittsA / DEFAULT_KINEMATICS.fittsA - 1)).toBeLessThanOrEqual(0.0801);
      expect(Math.abs(k.gapMedianMs / DEFAULT_KINEMATICS.gapMedianMs - 1)).toBeLessThanOrEqual(0.1201);
      expect(Math.abs(k.tapSigmaK / DEFAULT_KINEMATICS.tapSigmaK - 1)).toBeLessThanOrEqual(0.1501);
    }
  });
});

describe("planSession", () => {
  it("expands the scroll repeats the scenario asked for", () => {
    const scenario = parseScenario(`
app: x
scenario: y
steps:
  - {kind: scroll, repeat: [5, 5]}
`);
    const plan = planSession(scenario, CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(3) });
    expect(plan.actions.filter((action) => action.kind === "scroll")).toHaveLength(5);
  });

  it("goes back to see what it just read, about one scroll in five", () => {
    const scenario = parseScenario(`
app: x
scenario: y
steps:
  - {kind: scroll, repeat: [20, 20]}
  - {kind: rollback, p: 0.22}
`);
    let scrolls = 0;
    let rollbacks = 0;
    for (let index = 0; index < 40; index++) {
      const plan = planSession(scenario, CONTROL, { botId: "bot-7", sessionIndex: index, rng: seeded(index + 1) });
      scrolls += plan.actions.filter((action) => action.kind === "scroll").length;
      rollbacks += plan.actions.filter((action) => action.kind === "rollback").length;
    }

    expect(rollbacks / scrolls).toBeGreaterThan(0.12);
    expect(rollbacks / scrolls).toBeLessThan(0.34);
  });

  it("never runs past the tier's action budget", () => {
    const scenario = browse("tx");
    const plan = planSession(scenario, CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(5), profile: PROFILE });
    expect(plan.actions.length).toBeLessThanOrEqual(TIER_RULES.tx.maxActions);
  });

  it("keeps a social session from tapping the same control twice running", () => {
    const scenario = parseScenario(`
app: x
scenario: y
tier: social
steps:
  - {kind: tap, target: like_button}
  - {kind: tap, target: like_button}
  - {kind: tap, target: like_button}
`);
    const plan = planSession(scenario, CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(7), profile: PROFILE });
    const taps = plan.actions.filter((action) => action.kind === "tap");
    expect(taps.length).toBeLessThan(3);
  });

  it("taps inside the control the profile names, and refuses a name it does not have", () => {
    const scenario = parseScenario(`
app: x
scenario: y
steps:
  - {kind: tap, target: like_button}
`);
    const plan = planSession(scenario, CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(11), profile: PROFILE });
    const tap = plan.actions.find((action) => action.kind === "tap");
    expect(tap && tap.kind === "tap" ? tap.point : null).not.toBeNull();
    if (tap?.kind === "tap") {
      expect(tap.point.x).toBeGreaterThanOrEqual(980);
      expect(tap.point.x).toBeLessThanOrEqual(1_040);
    }

    const unknown = parseScenario("app: x\nscenario: y\nsteps:\n  - {kind: tap, target: nothing_like_it}");
    expect(() => planSession(unknown, CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(13), profile: PROFILE }))
      .toThrow(/no such control/);
  });

  it("spends a small budget of mistakes, because a session without one is not a person", () => {
    const scenario = parseScenario("app: x\nscenario: y\nsteps:\n  - {kind: scroll, repeat: [30, 30]}");
    let scrolls = 0;
    let strays = 0;
    for (let index = 0; index < 30; index++) {
      const plan = planSession(scenario, CONTROL, { botId: "bot-7", sessionIndex: index, rng: seeded(index + 1) });
      scrolls += plan.actions.filter((action) => action.kind === "scroll").length;
      strays += plan.actions.filter((action) => action.kind === "stray").length;
    }

    expect(strays).toBeGreaterThan(0);
    expect(strays / scrolls).toBeLessThan(0.1);
  });

  it("draws a session length from the scenario's own range", () => {
    const plan = planSession(browse(), CONTROL, { botId: "bot-7", sessionIndex: 1, rng: seeded(17), profile: PROFILE });
    expect(plan.minutes).toBeGreaterThanOrEqual(6);
    expect(plan.minutes).toBeLessThanOrEqual(18);
  });
});

describe("verifyScreen", () => {
  it("accepts the screen the profile describes", () => {
    expect(() => verifyScreen(PROFILE, [{ name: "feed", box: { x: 1, y: 2, w: 1_080, h: 1_200 } }])).not.toThrow();
  });

  it("refuses a screen with a control missing, or one that moved more than three pixels", () => {
    expect(() => verifyScreen(PROFILE, [])).toThrow(ScreenMismatch);
    expect(() => verifyScreen(PROFILE, [{ name: "feed", box: { x: 9, y: 0, w: 1_080, h: 1_200 } }])).toThrow(/moved/);
  });
});
