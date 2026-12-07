// The part of a flow that is not in the YAML: the pauses and the small wander a hand has.
//
// A unit operation that presses a control 190 ms after the screen changed, at the same pixel, every time, is a faster
// machine than a person — and that is the fingerprint risk control looks for first. So every pause below is drawn from a
// log-normal around a median taken from the phone's own measured rhythm (`physical/kinematics.ts`), and every press
// lands a couple of pixels off the recorded centre.
import type { FlowTier } from "../../../shared/phone-flows.ts";
import type { Kinematics } from "../types.ts";

export type PauseKind = "afterLaunch" | "afterNavigation" | "beforeText" | "beforeCommit" | "betweenSteps";

type Rng = () => number;

/** How much longer than the phone's own gap each moment is. A person reads before they act. */
const MULTIPLE: Record<PauseKind, { median: number; sigma: number; tail: number }> = {
  afterLaunch: { median: 3.2, sigma: 0.35, tail: 0.1 },
  afterNavigation: { median: 1.4, sigma: 0.4, tail: 0.08 },
  beforeText: { median: 0.9, sigma: 0.35, tail: 0.05 },
  beforeCommit: { median: 3.6, sigma: 0.5, tail: 0.12 },
  betweenSteps: { median: 1, sigma: 0.45, tail: 0.05 },
};

/** Publishing and messaging are watched more closely than reading, so they are given more room, not less. */
const TIER_SCALE: Record<FlowTier, number> = { content: 1.25, social: 1, tx: 1.4 };

export type Natural = {
  /** Waits the pause this moment deserves. */
  pause(kind: PauseKind): Promise<void>;
  /** Where the finger actually lands: the recorded centre plus a couple of pixels of wander. */
  pointAt(point: [number, number]): [number, number];
};

export type NaturalOptions = {
  kinematics?: Pick<Kinematics, "gapMedianMs" | "gapSigma" | "gapTauMs">;
  tier: FlowTier;
  rng?: Rng;
  sleep?: (ms: number) => Promise<void>;
  /** A test turns the waiting off; nothing else may. */
  enabled?: boolean;
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Box–Muller, clamped: one gaussian deviate is all a two-pixel wander needs. */
export function gaussian(rng: Rng): number {
  const u = Math.max(Number.EPSILON, rng());
  const v = Math.max(Number.EPSILON, rng());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function createNatural(options: NaturalOptions): Natural {
  const rng = options.rng ?? Math.random;
  const sleep = options.sleep ?? pause;
  const gapMedian = options.kinematics?.gapMedianMs ?? 380;
  const scale = TIER_SCALE[options.tier];

  return {
    async pause(kind) {
      if (options.enabled === false) return;
      const shape = MULTIPLE[kind];
      const z = gaussian(rng);
      const median = gapMedian * shape.median * scale;
      // A tail on every distribution: the person looked away, read the message twice, thought about it.
      const extra = rng() < shape.tail ? 800 + rng() * 2_400 : 0;
      const wait = median * Math.exp(shape.sigma * z) + extra;
      await sleep(Math.round(Math.min(12_000, Math.max(60, wait))));
    },
    pointAt([x, y]) {
      if (options.enabled === false) return [x, y];
      const offset = (value: number, limit: number) => Math.round(Math.min(limit, Math.max(0, value + gaussian(rng) * 2.2)));
      return [offset(x, 100_000), offset(y, 100_000)];
    },
  };
}

/** The pause a person takes between two runs of the same operation, so the second one is never the first one. */
export function betweenRunsMs(rng: Rng = Math.random): number {
  return Math.round(2_000 + rng() * 6_000);
}
