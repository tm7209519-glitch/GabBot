// Choreography: the geometry and the timing of one gesture, with no timestamps in the result.
//
// Two rules from the reference design decide whether this looks like a hand or a script:
//   1. sample time evenly and take the position from s(tau) — the other way round leaves a jump in the last frames;
//   2. divide by `frac` — otherwise the main movement runs 1.4× too fast, and a single frame of 85 px at 120 Hz is
//      10 000 px/s, the most obvious machine signature there is.
import type { Kinematics, TouchSpec } from "../types.ts";

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
export type Rng = () => number;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Minimum-jerk displacement: velocity comes out bell-shaped without a separate easing curve. */
export const minJerk = (tau: number) => tau ** 3 * (10 - 15 * tau + 6 * tau * tau);

export const bezier3 = (p0: number, c1: number, c2: number, p1: number, s: number) => {
  const u = 1 - s;
  return u * u * u * p0 + 3 * u * u * s * c1 + 3 * u * s * s * c2 + s * s * s * p1;
};

/** Roughly N(0, 1): four uniforms is enough for a shape nobody measures beyond its spread. */
export const normal = (rng: Rng) => (rng() + rng() + rng() + rng() - 2) * 1.732;

/** Log-normal from a normal: `sigma` is the log-scale spread. */
const logNormal = (rng: Rng, median: number, sigma: number) => median * Math.exp(sigma * normal(rng));

/**
 * One swipe as a series of reports. `from` and `to` are screen pixels; the result carries no timing beyond the hold of
 * each report, because when to write is the backend's business.
 */
export function planSwipe(from: Point, to: Point, k: Kinematics, rng: Rng): TouchSpec[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy) || 1;

  const frac = 0.68 + rng() * 0.14;
  const fitts = k.fittsA + k.fittsB * Math.log2(distance / 24 + 1);
  // The second term is the peak-velocity ceiling: 1.875 is the peak of a minimum-jerk profile.
  const total = Math.max(fitts / frac, (1.875 * distance) / k.maxVel / frac);
  const count = Math.max(3, Math.round((total / 1000) * k.reportHz));

  // A one-sided control offset. Two-sided offsets bend the path into an S, which no hand draws.
  const nx = -dy / distance;
  const ny = dx / distance;
  const kappa = (0.04 + rng() * 0.12) * distance * (rng() < 0.5 ? -1 : 1);
  const c1 = { x: from.x + dx / 3 + nx * kappa, y: from.y + dy / 3 + ny * kappa };
  const c2 = { x: from.x + (2 * dx) / 3 + nx * kappa, y: from.y + (2 * dy) / 3 + ny * kappa };

  let noiseX = 0;
  let noiseY = 0;
  const specs: TouchSpec[] = [];
  for (let index = 0; index < count; index++) {
    const tau = index / (count - 1);
    const s = minJerk(tau);
    // Ornstein–Uhlenbeck tremor: correlated frame to frame, so it reads as a hand, not as white noise.
    noiseX = 0.9 * noiseX + Math.sqrt(1 - 0.81) * normal(rng) * 0.8;
    noiseY = 0.9 * noiseY + Math.sqrt(1 - 0.81) * normal(rng) * 0.8;
    const damp = tau > 0.8 ? 0.35 : 1;
    specs.push({
      x: bezier3(from.x, c1.x, c2.x, to.x, s) + noiseX * damp,
      y: bezier3(from.y, c1.y, c2.y, to.y, s) + noiseY * damp,
      holdMs: total / count,
      pressure: 0,
      tip: true,
    });
  }
  return specs;
}

/**
 * A long swipe overshoots and comes back, as a hand does. Two independent bell profiles, so the seam has no speed.
 * Short swipes are left alone: nobody corrects a flick across a quarter of the screen.
 */
export function planSwipeWithOvershoot(from: Point, to: Point, control: { w: number; h: number }, k: Kinematics, rng: Rng): TouchSpec[] {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const shortest = Math.min(control.w, control.h);
  if (distance <= 0.5 * shortest || distance === 0) return planSwipe(from, to, k, rng);

  const ux = (to.x - from.x) / distance;
  const uy = (to.y - from.y) / distance;
  const overshoot = distance * (0.06 + rng() * 0.06);
  const past = {
    x: clamp(to.x + ux * overshoot, 0, control.w - 1),
    y: clamp(to.y + uy * overshoot, 0, control.h - 1),
  };
  return [...planSwipe(from, past, k, rng), ...planSwipe(past, to, k, rng)];
}

/** A scroll: a swipe of the given fraction of the screen's height, which the caller follows with a pause. */
export function planScroll(control: { w: number; h: number }, ratio: number, k: Kinematics, rng: Rng): TouchSpec[] {
  const share = clamp(ratio, 0.2, 0.8);
  const from = { x: control.w * (0.45 + rng() * 0.1), y: control.h * (0.78 + rng() * 0.06) };
  const to = { x: from.x + (rng() * 2 - 1) * control.w * 0.02, y: from.y - control.h * share };
  return planSwipe(from, to, k, rng);
}

/** Where inside a control a person actually taps. The spread follows the control's size, not the screen's. */
export function tapOffset(box: { w: number; h: number }, k: Kinematics, rng: Rng): { dx: number; dy: number } {
  const shortest = Math.max(1, Math.min(box.w, box.h));
  const sigma = clamp(k.tapSigmaK * shortest, 1.5, 14);
  const limit = 0.45 * shortest;
  return {
    dx: clamp(normal(rng) * sigma, -limit, limit),
    dy: clamp(normal(rng) * sigma, -limit, limit),
  };
}

/** How long a press lasts: median 70 ms, and never a tap that no finger could make. */
export const pressMs = (k: Kinematics, rng: Rng) => Math.max(28, logNormal(rng, k.pressMedianMs, k.pressLogSigma));

/** The wait between two taps: a log-normal torso, and one time in eight a hesitant tail. */
export function gapMs(k: Kinematics, rng: Rng): number {
  const torso = logNormal(rng, k.gapMedianMs, k.gapSigma);
  if (rng() >= 0.12) return Math.max(120, torso);
  return torso + 120 + normal(rng) * 60 + k.gapTauMs * -Math.log(1 - rng() * 0.999);
}

/** How long a person looks at something before the next move. */
export const dwellMs = (k: Kinematics, rng: Rng) => Math.max(300, logNormal(rng, k.dwellMedianMs, k.dwellSigma));

/** A tap on a control: where, and how long the finger stays. */
export function planTap(box: Box, k: Kinematics, rng: Rng): { point: Point; holdMs: number } {
  const { dx, dy } = tapOffset(box, k, rng);
  return {
    point: {
      x: clamp(box.x + box.w / 2 + dx, 0, box.x + box.w - 1),
      y: clamp(box.y + box.h / 2 + dy, 0, box.y + box.h - 1),
    },
    holdMs: pressMs(k, rng),
  };
}

/**
 * A press at one point: the finger does not move, so the reports carry the same position while the pressure axis does
 * the work. The phone's own sampling decides how many of them there are.
 */
export function planPress(point: Point, holdMs: number, k: Kinematics): TouchSpec[] {
  const count = Math.max(2, Math.round((holdMs / 1000) * k.reportHz));
  return Array.from({ length: count }, () => ({
    x: point.x,
    y: point.y,
    holdMs: holdMs / count,
    pressure: 0,
    tip: true,
  }));
}
