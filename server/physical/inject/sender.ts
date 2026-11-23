// Getting reports onto the wire: one path for a person's finger on the panel, one for a planned gesture.
//
// Both paths share the same encoder and the same pressure envelope, so a tap a person made and a tap a scenario made
// are indistinguishable on the phone. The difference is only who decides where the finger goes.
import type { TouchSpec } from "../types.ts";
import { createReportClock, type ReportClock } from "./clock.ts";
import { livePressure, pressureAt } from "./pressure.ts";
import { touchMessage } from "./touch-message.ts";

export type Send = (message: Buffer) => boolean;
export type Rng = () => number;
export type Size = { w: number; h: number };

export type TouchStreamDeps = {
  send: Send;
  /** The video's size right now; a rotation changes it, so it is read per report. */
  control: () => Size | undefined;
  rng?: Rng;
  clock?: ReportClock;
  now?: () => number;
};

export type TouchStream = {
  readonly pressed: boolean;
  down(x: number, y: number): void;
  move(x: number, y: number): void;
  up(x: number, y: number): void;
  /** Lifts the finger where it is: the stream is closing, and a finger left down stays down on the phone. */
  cancel(): void;
};

/**
 * A person's gesture, forwarded as it happens.
 *
 * A panel reports a pointer at its own refresh rate (60 Hz in practice); a phone's panel samples at 120. So each move
 * carries one extra report halfway to the last position, which halves the step the phone sees, and the pressure axis
 * follows the finger instead of sitting at its maximum.
 */
export function createTouchStream(deps: TouchStreamDeps): TouchStream {
  const rng = deps.rng ?? Math.random;
  const clock = deps.clock ?? createReportClock({ rng });
  const now = deps.now ?? (() => performance.now());
  let pressed: { x: number; y: number; at: number } | null = null;
  let lastAt = 0;

  const report = (action: "down" | "move" | "up", x: number, y: number, pressure: number) => {
    const size = deps.control();
    if (!size) return false;
    return deps.send(touchMessage(action, x, y, size.w, size.h, pressure));
  };

  return {
    get pressed() {
      return pressed !== null;
    },
    down(x, y) {
      if (!deps.control()) return;
      const at = now();
      pressed = { x, y, at };
      lastAt = at;
      report("down", x, y, livePressure(0, rng));
    },
    move(x, y) {
      if (!pressed) return;
      const at = now();
      // The phone's own sampling decides how often a report can land; anything faster would be two reports for one
      // frame, which a real controller never sends.
      if (at - lastAt < clock.next()) return;
      const elapsed = at - pressed.at;
      const from = pressed;
      report("move", (from.x + x) / 2, (from.y + y) / 2, livePressure(elapsed, rng));
      report("move", x, y, livePressure(elapsed, rng));
      pressed = { x, y, at: from.at };
      lastAt = at;
    },
    up(x, y) {
      if (!pressed) return;
      report("up", x, y, 0);
      pressed = null;
    },
    cancel() {
      if (!pressed) return;
      report("up", pressed.x, pressed.y, 0);
      pressed = null;
    },
  };
}

export type PlayDeps = {
  send: Send;
  control: () => Size | undefined;
  rng?: Rng;
  clock?: ReportClock;
  /** Injected so a test plays a gesture without waiting for it. */
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * A planned gesture, played at the rhythm the clock asks for.
 *
 * The accumulator is monotonic: each report is due at `due + interval`, not `now + interval`, so a late wake-up is
 * paid back rather than added to every following interval. Sleeping on `now` would drift the interval's spread down
 * towards zero — the metronome the whole exercise is meant to avoid.
 */
export async function playTouchSpecs(specs: TouchSpec[], deps: PlayDeps): Promise<void> {
  if (!specs.length) return;
  const rng = deps.rng ?? Math.random;
  const clock = deps.clock ?? createReportClock({ rng });
  const wait = deps.wait ?? pause;
  const now = deps.now ?? (() => performance.now());
  const size = () => deps.control();

  const send = (action: "down" | "move" | "up", spec: TouchSpec, pressure: number) => {
    const control = size();
    if (!control) return false;
    return deps.send(touchMessage(action, spec.x, spec.y, control.w, control.h, pressure));
  };

  const holdMs = specs.reduce((sum, spec) => sum + spec.holdMs, 0);
  let elapsed = 0;
  // A finger never lands exactly on the beat: 2.5–8.5 ms of hesitation before the press.
  let due = now() + 2.5 + rng() * 6;

  for (const [index, spec] of specs.entries()) {
    due += clock.next();
    const behind = due - now();
    if (behind > 0) await wait(behind);
    send(index === 0 ? "down" : "move", spec, pressureOf(spec, elapsed, holdMs, rng));
    elapsed += spec.holdMs;
  }

  const last = specs.at(-1)!;
  await wait(clock.next());
  send("up", last, 0);
}

/** A planned spec may carry its own pressure; otherwise the envelope of a press that long fills it in. */
const pressureOf = (spec: TouchSpec, elapsed: number, holdMs: number, rng: Rng) =>
  spec.pressure > 0 ? spec.pressure : pressureAt(elapsed, holdMs, rng);
