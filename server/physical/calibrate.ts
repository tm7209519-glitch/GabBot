// Fitting a phone's own touch kinetics from `getevent` output.
//
// The reference design's M0: a person's thirty swipes and taps on the target phone, captured with
// `adb shell getevent -lt /dev/input/eventN`, turned into the numbers the choreographer uses. Without this the
// parameters are priors somebody guessed, and every threshold downstream inherits the guess.
//
// Honest about what it can and cannot fit: a log of touches has no control widths, no control centres and no scene
// labels, so Fitts' constants, the tap spread and the dwell distribution keep their priors. They are reported as
// unfitted rather than silently passed through as if they had been measured.
import { DEFAULT_KINEMATICS, type Kinematics } from "./types.ts";

export type TouchFrame = { at: number; x?: number; y?: number; pressure?: number; trackingId?: number };

export type Segment =
  | { kind: "swipe"; startAt: number; durationMs: number; distance: number; peakVelocity: number; frames: number }
  | { kind: "press"; startAt: number; durationMs: number; frames: number };

export type ParsedLog = {
  segments: Segment[];
  /** The panel's sampling rate, from the median interval between frames. */
  frameHz: number;
  /** Lines that looked like events but carried nothing usable. */
  ignored: number;
};

const LINE = /^\[\s*([\d.]+)\]\s+(\S+)\s+(\S+)\s+([0-9a-fA-F]+)\s*$/;
/** Below this a "movement" is a finger settling, not a swipe. */
const SWIPE_PX = 20;

/**
 * Reads `getevent -lt` output: one frame per SYN_REPORT, one segment per tracking id. Lines for keys, switches and
 * anything else on the device are ignored, which is why a whole-device log works as well as one event node's.
 */
export function parseGetevent(text: string): ParsedLog {
  const segments: Segment[] = [];
  const intervals: number[] = [];
  let frames: TouchFrame[] = [];
  let frame: TouchFrame | null = null;
  let tracking: number | undefined;
  let ignored = 0;
  let lastAt: number | undefined;

  const close = () => {
    if (!frames.length) return;
    const own = frames;
    const first = own[0]!;
    const last = own.at(-1)!;
    const distance = Math.hypot((last.x ?? 0) - (first.x ?? 0), (last.y ?? 0) - (first.y ?? 0));
    const durationMs = Math.max(1, last.at - first.at);
    let peak = 0;
    for (let index = 1; index < own.length; index++) {
      const step = Math.hypot((own[index]!.x ?? 0) - (own[index - 1]!.x ?? 0), (own[index]!.y ?? 0) - (own[index - 1]!.y ?? 0));
      const dt = Math.max(1, own[index]!.at - own[index - 1]!.at);
      peak = Math.max(peak, (step / dt) * 1_000);
    }
    segments.push(distance >= SWIPE_PX
      ? { kind: "swipe", startAt: first.at, durationMs, distance, peakVelocity: peak, frames: own.length }
      : { kind: "press", startAt: first.at, durationMs, frames: own.length });
    frames = [];
  };

  for (const raw of text.split(/\r?\n/)) {
    const match = LINE.exec(raw.trim());
    if (!match) {
      if (raw.trim()) ignored += 1;
      continue;
    }
    const at = Number(match[1]) * 1_000;   // seconds → milliseconds
    const type = match[2]!;
    const code = match[3]!;
    const value = Number.parseInt(match[4]!, 16);

    if (type === "EV_SYN" && code === "SYN_REPORT") {
      // One report is one sample: the frame is copied out, because the next report reuses the same slot.
      if (frame && (frame.x !== undefined || frame.y !== undefined)) {
        frames.push({ ...frame, ...(tracking !== undefined ? { trackingId: tracking } : {}) });
        if (lastAt !== undefined) intervals.push(at - lastAt);
        lastAt = at;
      }
      frame = null;
      continue;
    }
    if (type !== "EV_ABS") continue;
    if (code === "ABS_MT_TRACKING_ID") {
      if (value === 0xffff_ffff || value < 0) {
        // A lift: the finger is gone, so this segment ends here.
        close();
        tracking = undefined;
        frame = null;
        continue;
      }
      if (tracking !== undefined) close();
      tracking = value;
      continue;
    }
    frame ??= { at };
    frame.at = at;
    if (code === "ABS_MT_POSITION_X") frame.x = value;
    else if (code === "ABS_MT_POSITION_Y") frame.y = value;
    else if (code === "ABS_MT_PRESSURE") frame.pressure = value;
  }
  close();

  const sorted = intervals.filter((ms) => ms > 0 && ms < 100).sort((one, other) => one - other);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 1000 / 120;
  return { segments, frameHz: Math.round(1_000 / median), ignored };
}

export type FitResult = {
  kinematics: Kinematics;
  /** Which fields this log actually measured. */
  fitted: Array<keyof Kinematics>;
  /** What was left at its prior, and why. */
  notes: string[];
  /** The fitted numbers, before rounding into `kinematics`. */
  measured: Record<string, number>;
};

const percentile = (values: number[], share: number) => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((one, other) => one - other);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(sorted.length * share) - 1))]!;
};

const median = (values: number[]) => percentile(values, 0.5);
const logSigma = (values: number[]) => {
  if (values.length < 2) return undefined;
  const logs = values.map((value) => Math.log(Math.max(1, value)));
  const mean = logs.reduce((sum, value) => sum + value, 0) / logs.length;
  const variance = logs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / logs.length;
  return Math.sqrt(variance);
};

/**
 * Fits what a touch log can answer. `reportHz` comes from the frame interval, `maxVel` from the 95th percentile of
 * per-frame speed, and the press and gap distributions from the segments themselves.
 */
export function fitKinematics(parsed: ParsedLog, base: Kinematics = DEFAULT_KINEMATICS): FitResult {
  const fitted: Array<keyof Kinematics> = [];
  const notes: string[] = [];
  const measured: Record<string, number> = {};
  const kinematics: Kinematics = { ...base };

  if (parsed.frameHz >= 30 && parsed.frameHz <= 1_000) {
    kinematics.reportHz = parsed.frameHz;
    fitted.push("reportHz");
    measured.reportHz = parsed.frameHz;
  } else {
    notes.push(`frame rate ${parsed.frameHz} Hz looks wrong, so reportHz stays at its prior`);
  }

  const swipes = parsed.segments.filter((segment) => segment.kind === "swipe");
  const velocities = swipes.map((segment) => segment.peakVelocity);
  const velocity = percentile(velocities, 0.95);
  // A hand tops out around 6-7k px/s. Anything far above that is two frames sampled microseconds apart, and storing it
  // would put a measured-looking number in the profile that means nothing.
  const PLAUSIBLE_MAX_VEL = 20_000;
  if (velocity && velocity > 200 && velocity <= PLAUSIBLE_MAX_VEL) {
    kinematics.maxVel = Math.round(velocity);
    fitted.push("maxVel");
    measured.maxVel = Math.round(velocity);
  } else if (velocity && velocity > PLAUSIBLE_MAX_VEL) {
    notes.push(`peak velocity ${Math.round(velocity)} px/s is not something a hand does, so maxVel stays at its prior`);
  } else {
    notes.push(`only ${swipes.length} swipe(s) with usable speed, so maxVel stays at its prior`);
  }

  const presses = parsed.segments.filter((segment) => segment.kind === "press").map((segment) => segment.durationMs);
  const pressMedian = median(presses);
  const pressSpread = logSigma(presses);
  if (pressMedian && presses.length >= 5) {
    kinematics.pressMedianMs = Math.round(pressMedian);
    fitted.push("pressMedianMs");
    measured.pressMedianMs = Math.round(pressMedian);
    if (pressSpread) {
      kinematics.pressLogSigma = Number(pressSpread.toFixed(3));
      fitted.push("pressLogSigma");
      measured.pressLogSigma = Number(pressSpread.toFixed(3));
    }
  } else {
    notes.push(`only ${presses.length} press(es), so the press distribution stays at its prior`);
  }

  const gaps: number[] = [];
  for (let index = 1; index < parsed.segments.length; index++) {
    const previous = parsed.segments[index - 1]!;
    const current = parsed.segments[index]!;
    // The wait between two taps is the distance between their starts, not the length of either press.
    if (previous.kind === "press" && current.kind === "press") gaps.push(current.startAt - previous.startAt);
  }
  const gapMedian = median(gaps);
  const gapSpread = logSigma(gaps);
  if (gapMedian && gaps.length >= 5) {
    kinematics.gapMedianMs = Math.round(gapMedian);
    fitted.push("gapMedianMs");
    measured.gapMedianMs = Math.round(gapMedian);
    if (gapSpread) {
      kinematics.gapSigma = Number(gapSpread.toFixed(3));
      fitted.push("gapSigma");
      measured.gapSigma = Number(gapSpread.toFixed(3));
    }
  } else {
    notes.push("too few presses in a row to measure the gap between taps, so it stays at its prior");
  }

  notes.push("fittsA/fittsB need control widths, which a touch log does not carry: they stay at their priors");
  notes.push("tapSigmaK needs the control each tap aimed at: it stays at its prior");
  notes.push("dwellMedianMs/dwellSigma need scene labels: they stay at their priors");
  notes.push("gapTauMs (the hesitant tail) needs many more taps than thirty to separate from the torso");

  return { kinematics, fitted, notes, measured };
}

/** A profile file, as server/physical/profiles/kinematics.<model>.json holds it. */
export function profileFile(model: string, fit: FitResult): string {
  return `${JSON.stringify({
    model,
    ...fit.kinematics,
    fitted: fit.fitted,
    notes: fit.notes,
  }, null, 2)}\n`;
}
