// Which way to look at the screen.
//
// The reference design's ladder, and its rule: a coordinate profile that already works is free, a template match costs
// a screenshot, and a model costs seconds. Only fall back when the cheaper rung has proven it cannot do the job.
export type PerceptionLevel = 0 | 1 | 2 | 4;

export type PerceptionStats = {
  /** How often the recorded coordinates still landed on the right control, 0..1. */
  l0HitRate: number;
  /** Consecutive template matches that found nothing. */
  l1Failures: number;
};

export const L0_TRUSTED = 0.95;
export const L1_GIVE_UP = 2;

/**
 * 0 = recorded coordinates, 1 = template match, 4 = ask a model. Level 2 (text anchors) and 3 (continuous frames) are
 * chosen by the caller when it has them, not by this rule.
 */
export function chooseLevel({ l0HitRate, l1Failures }: PerceptionStats): PerceptionLevel {
  if (l0HitRate >= L0_TRUSTED) return 0;
  if (l1Failures >= L1_GIVE_UP) return 4;
  return 1;
}
