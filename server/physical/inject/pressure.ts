// The pressure envelope of one contact.
//
// A person's finger does not press with a constant force: it ramps up over a few tens of milliseconds, settles, and
// falls away before the lift. A constant value is measurable, so the envelope is generated rather than pinned. The
// numbers come from the reference design's measured ranges (0.55 → 0.92 on the way up, a drop before the lift).
const ASCENT_MS = 20;
const LIFT_DECAY_MS = 35;
const BASE = 0.55;

/** Smoothstep: no corner at either end, so the derivative does not jump. */
const ease = (t: number) => t * t * (3 - 2 * t);

/**
 * Pressure at `elapsedMs` into a contact that lasts `holdMs`.
 * `rng` is the scenario's own generator so one session stays reproducible.
 */
export function pressureAt(elapsedMs: number, holdMs: number, rng: () => number): number {
  const peak = 0.86 + rng() * 0.09;
  const rise = Math.min(1, Math.max(0, elapsedMs) / ASCENT_MS);
  const base = BASE + (peak - BASE) * ease(rise);
  const untilLift = holdMs - elapsedMs;
  const decay = untilLift < LIFT_DECAY_MS ? 0.35 + 0.65 * Math.max(0, untilLift / LIFT_DECAY_MS) : 1;
  return Math.max(0.05, Math.min(1, base * decay));
}

/**
 * Pressure while a finger is still down, when nobody knows yet when it will lift.
 *
 * A person watching the screen cannot tell us the hold time in advance, so the decay has to wait for the lift: the
 * rise is generated, the plateau breathes by a few per cent, and the release is the zero the lift itself carries.
 */
export function livePressure(elapsedMs: number, rng: () => number): number {
  const peak = 0.86 + rng() * 0.09;
  const rise = Math.min(1, Math.max(0, elapsedMs) / ASCENT_MS);
  const base = BASE + (peak - BASE) * ease(rise);
  return Math.max(0.05, Math.min(1, base * (0.97 + rng() * 0.06)));
}
