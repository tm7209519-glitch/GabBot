// Scenarios: what to do on a screen, and how much of a hurry to be in.
//
// A scenario is data (server/physical/scenarios/*.yaml), so tuning a target never means touching code. Three things
// here are not obvious and are the whole point:
//   - a tier tightens the timing and the action budget (content / social / tx are not the same risk);
//   - every session redraws its kinetics, but a phone's "personality" follows the bot, not the session: the same bot
//     is always a little fast or a little slow, and two bots never share one rhythm;
//   - a screen that does not match the profile aborts the session. A blind tap is the shortest path to a ban.
import { createHash } from "node:crypto";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

import { DEFAULT_KINEMATICS, type Kinematics, type TouchSpec } from "./types.ts";
import { dwellMs, gapMs, planScroll, planTap, type Box, type Point, type Rng } from "./inject/choreography.ts";

export type Tier = "content" | "social" | "tx";

const range = z.tuple([z.number(), z.number()]);
const step = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dwell"), ms: range.optional() }),
  z.object({ kind: z.literal("scroll"), ratio: range.optional(), repeat: z.tuple([z.number().int(), z.number().int()]).optional() }),
  z.object({ kind: z.literal("rollback"), p: z.number().min(0).max(1).optional() }),
  z.object({ kind: z.literal("tap"), target: z.string().min(1), p: z.number().min(0).max(1).optional() }),
  z.object({ kind: z.literal("wait"), ms: range }),
]);

const scenarioSchema = z.object({
  app: z.string().min(1),
  scenario: z.string().min(1),
  tier: z.enum(["content", "social", "tx"]).default("content"),
  backend: z.enum(["scrcpy", "uhid"]).default("scrcpy"),
  perception: z.enum(["L0", "L1", "L2", "L3", "L4"]).default("L1"),
  adb_policy: z.enum(["accept", "hardware_only"]).default("accept"),
  steps: z.array(step).min(1),
  limits: z.object({
    actions_per_session: range.optional(),
    session_minutes: range.optional(),
    rest_minutes: range.optional(),
  }).optional(),
});

export type ScenarioStep = z.infer<typeof step>;
export type Scenario = Omit<z.infer<typeof scenarioSchema>, "limits"> & {
  limits: { actions_per_session: [number, number]; session_minutes: [number, number]; rest_minutes: [number, number] };
};

/** A scenario file, validated. Throws with the YAML's own message, which names the field that is wrong. */
export function parseScenario(text: string): Scenario {
  const parsed = scenarioSchema.parse(parseYaml(text));
  return {
    ...parsed,
    limits: {
      actions_per_session: parsed.limits?.actions_per_session ?? [40, 90],
      session_minutes: parsed.limits?.session_minutes ?? [6, 18],
      rest_minutes: parsed.limits?.rest_minutes ?? [40, 180],
    },
  };
}

/** What one tier does to a session. `tx` is the only one that has to wait for a person. */
export type TierRules = {
  /** Multiplies the pause between actions: a rushed payment is a report. */
  gapScale: number;
  /** Never more than this many actions, whatever the scenario says. */
  maxActions: number;
  /** No action closer than this to the previous one. */
  minGapMs: number;
  /** A control may not be tapped twice within this many other actions. */
  sameControlCooldown: number;
  /** Transaction actions allowed in one session; -1 means no special limit. */
  txActions: number;
  /** Whether the person must confirm before a transaction action runs. */
  confirmTransactions: boolean;
};

export const TIER_RULES: Record<Tier, TierRules> = {
  content: { gapScale: 0.8, maxActions: 90, minGapMs: 0, sameControlCooldown: 0, txActions: -1, confirmTransactions: false },
  social: { gapScale: 1, maxActions: 40, minGapMs: 8_000, sameControlCooldown: 2, txActions: -1, confirmTransactions: false },
  tx: { gapScale: 1.3, maxActions: 12, minGapMs: 8_000, sameControlCooldown: 2, txActions: 3, confirmTransactions: true },
};

export type PlannedAction =
  | { kind: "dwell"; ms: number; gapMs: number }
  | { kind: "scroll"; ratio: number; specs: TouchSpec[]; gapMs: number }
  | { kind: "rollback"; ratio: number; specs: TouchSpec[]; gapMs: number }
  | { kind: "tap"; target: string; point: Point; holdMs: number; gapMs: number }
  | { kind: "stray"; point: Point; holdMs: number; gapMs: number };

export type AppProfile = {
  package: string;
  /** The controls a session checks before it starts touching anything. */
  fingerprint: Array<{ name: string; box: Box }>;
  /** Where the named controls are, for scenarios that tap by name. */
  widgets: Record<string, Box>;
};

export class ScreenMismatch extends Error {}

/**
 * The screen must be the one the profile describes, within `tolerance` pixels. A mismatch ends the session: no retry,
 * no fallback tap — acting on a screen nobody recognised is how accounts get flagged.
 */
export function verifyScreen(profile: AppProfile, seen: Array<{ name: string; box: Box }>, tolerance = 3): void {
  for (const expected of profile.fingerprint) {
    const found = seen.find((widget) => widget.name === expected.name);
    if (!found) throw new ScreenMismatch(`${expected.name} is not on screen`);
    if (Math.abs(found.box.x - expected.box.x) > tolerance || Math.abs(found.box.y - expected.box.y) > tolerance) {
      throw new ScreenMismatch(`${expected.name} moved`);
    }
  }
}

/** A stable number per bot: the same bot is always the same kind of hand, whatever the session. */
export function personalitySeed(botId: string): number {
  return createHash("sha256").update(botId).digest().readUInt32BE(0);
}

function mulberry(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b_79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The kinetics of one session: the bot's own personality, nudged by the session index. Two sessions of one bot are
 * close but never identical, which is what a person's week looks like.
 */
export function sessionKinematics(base: Kinematics, botId: string, sessionIndex: number): Kinematics {
  const rng = mulberry(personalitySeed(botId) ^ (sessionIndex * 0x9e37_79b9));
  const spread = (fraction: number) => 1 + (rng() * 2 - 1) * fraction;
  return {
    ...base,
    fittsA: base.fittsA * spread(0.08),
    fittsB: base.fittsB * spread(0.08),
    gapMedianMs: base.gapMedianMs * spread(0.12),
    tapSigmaK: base.tapSigmaK * spread(0.15),
    pressMedianMs: base.pressMedianMs * spread(0.1),
    dwellMedianMs: base.dwellMedianMs * spread(0.15),
  };
}

export type SessionPlan = {
  actions: PlannedAction[];
  kinematics: Kinematics;
  /** The session's own limit, in minutes, drawn from the scenario's range. */
  minutes: number;
};

const between = (rng: Rng, [low, high]: [number, number]) => low + rng() * (high - low);
const countBetween = (rng: Rng, [low, high]: [number, number]) => Math.max(low, Math.round(low + rng() * (high - low)));

/**
 * Turns a scenario into the actions of one session: repeats expanded, the occasional scroll back up, and a small
 * budget of mistakes — a session that never taps the wrong thing is not a person.
 */
export function planSession(
  scenario: Scenario,
  control: { w: number; h: number },
  options: { botId: string; sessionIndex: number; rng: Rng; profile?: AppProfile },
): SessionPlan {
  const rules = TIER_RULES[scenario.tier];
  const kinematics = sessionKinematics(DEFAULT_KINEMATICS, options.botId, options.sessionIndex);
  const rng = options.rng;
  const actions: PlannedAction[] = [];
  let lastScrollRatio = 0;
  const recentTargets: string[] = [];

  const gapFor = () => Math.max(rules.minGapMs, gapMs(kinematics, rng) * rules.gapScale);
  const strayChance = 0.02 + rng() * 0.03;

  const push = (action: PlannedAction) => {
    if (actions.length >= rules.maxActions) return false;
    actions.push(action);
    return true;
  };

  for (const step of scenario.steps) {
    if (actions.length >= rules.maxActions) break;
    if (step.kind === "dwell") {
      push({ kind: "dwell", ms: step.ms ? between(rng, step.ms) : dwellMs(kinematics, rng), gapMs: gapFor() });
      continue;
    }
    if (step.kind === "wait") {
      push({ kind: "dwell", ms: between(rng, step.ms), gapMs: gapFor() });
      continue;
    }
    if (step.kind === "scroll") {
      const repeats = step.repeat ? countBetween(rng, step.repeat) : 1;
      for (let index = 0; index < repeats; index++) {
        const ratio = step.ratio ? between(rng, step.ratio) : 0.43 + rng() * 0.24;
        if (!push({ kind: "scroll", ratio, specs: planScroll(control, ratio, kinematics, rng), gapMs: gapFor() })) break;
        lastScrollRatio = ratio;
        // Going back to see what was just read is the strongest human signal a script never has.
        if (rng() < (scenario.steps.find((candidate) => candidate.kind === "rollback")?.p ?? 0.22)) {
          const back = ratio * 0.35 * (0.6 + rng() * 0.9);
          push({ kind: "rollback", ratio: back, specs: planScroll(control, back, kinematics, rng), gapMs: gapFor() });
        }
        if (lastScrollRatio > 0 && rng() < strayChance) {
          push({
            kind: "stray",
            point: { x: control.w * (0.2 + rng() * 0.6), y: control.h * (0.2 + rng() * 0.6) },
            holdMs: 40 + rng() * 60,
            gapMs: gapFor(),
          });
        }
      }
      continue;
    }
    if (step.kind === "tap") {
      if (step.p !== undefined && rng() > step.p) continue;
      const box = options.profile?.widgets[step.target];
      if (!box) throw new Error(`The scenario taps ${step.target}, but the profile has no such control`);
      // One control, twice in a row, is what a script does.
      if (rules.sameControlCooldown > 0 && recentTargets.slice(-rules.sameControlCooldown).includes(step.target)) continue;
      const { point, holdMs } = planTap(box, kinematics, rng);
      recentTargets.push(step.target);
      push({ kind: "tap", target: step.target, point, holdMs, gapMs: gapFor() });
      continue;
    }
    // A rollback step on its own: the scenario asked for one at this point in the flow.
    if (step.kind === "rollback" && lastScrollRatio > 0 && rng() < (step.p ?? 0.22)) {
      const back = lastScrollRatio * 0.35 * (0.6 + rng() * 0.9);
      push({ kind: "rollback", ratio: back, specs: planScroll(control, back, kinematics, rng), gapMs: gapFor() });
    }
  }

  return { actions, kinematics, minutes: between(rng, scenario.limits.session_minutes) };
}
