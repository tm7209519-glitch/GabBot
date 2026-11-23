/** What the scenario layer asks for: a meaning, not a gesture. No timestamps and no coordinate system. */
export type ActionKind = "tap" | "swipe" | "scroll" | "dwell" | "key";

export type Action = {
  kind: ActionKind;
  /** A point, or the box of the control it is aimed at, in the screen's own pixels. */
  target: { x: number; y: number } | { box: { x: number; y: number; w: number; h: number } };
  /** Semantic parameters: a duration, a distance ratio, a repeat count. */
  params: Record<string, number | string | boolean>;
};

/** The choreographer's product: where a finger is, how long it stays, how hard it presses. */
export type TouchSpec = {
  x: number;
  y: number;
  holdMs: number;
  /** 0..1 — a backend without `hasPressure` ignores it. */
  pressure: number;
  /** 0..1 contact width — only a backend with `hasArea` fills it in. */
  major?: number;
  /** False means this contact is lifting. */
  tip: boolean;
};

/** What a backend can actually do, so the panel and the scenario layer never assume a capability. */
export type Caps = {
  hasPressure: boolean;
  hasArea: boolean;
  maxFingers: number;
  maxRateHz: number;
  /** "panel" is the natural portrait resolution; "landscape" is that rotated. */
  coordSpace: "panel" | "landscape";
  /** True when nothing keeps running on the phone (AOA, hardware HID). */
  zeroFootprint: boolean;
};

export interface TouchBackend {
  readonly caps: Caps;
  open(): Promise<void>;
  close(): Promise<void>;
  /** Plays one gesture's worth of reports. Timing is decided inside: this is the only place a report's rhythm comes
   *  from, so a planner's own pauses never reach the phone's timestamps. */
  play(specs: TouchSpec[], options?: { rateHz?: number; jitter?: number; dropP?: number }): Promise<void>;
}

/** The kinetic parameters of one phone model, as fitted from a person's own touches. */
export type Kinematics = {
  fittsA: number;
  fittsB: number;
  tapSigmaK: number;
  pressMedianMs: number;
  pressLogSigma: number;
  gapMedianMs: number;
  gapSigma: number;
  gapTauMs: number;
  maxVel: number;
  dwellMedianMs: number;
  dwellSigma: number;
  reportHz: number;
};

/** The priors of the reference design, used until a phone's own profile is fitted. */
export const DEFAULT_KINEMATICS: Kinematics = {
  fittsA: 120,
  fittsB: 180,
  tapSigmaK: 0.1,
  pressMedianMs: 70,
  pressLogSigma: 0.28,
  gapMedianMs: 380,
  gapSigma: 0.55,
  gapTauMs: 220,
  maxVel: 6_500,
  dwellMedianMs: 2_400,
  dwellSigma: 0.65,
  reportHz: 120,
};
