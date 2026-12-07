// How a flow gets its gestures onto the phone.
//
// The real-phone lane already owns one scrcpy session per phone, with the choreographer and the pressure envelope in
// front of it (`server/routes/physical-screen.ts`). This is the seam: that module hands its player in once, and every
// flow call — the panel's button, a bot's `phone_flow` — goes through the same session instead of opening a second one.

export type PlayStep =
  | { type: "tap"; x: number; y: number; holdMs?: number }
  | { type: "swipe"; fromX: number; fromY: number; toX: number; toY: number; durationMs?: number }
  /** Any UTF-8 text, delivered through scrcpy's clipboard as one paste. */
  | { type: "text"; text: string };

export type FlowPlayer = (serial: string, steps: PlayStep[]) => Promise<void>;

let player: FlowPlayer | null = null;

/** Called once by the lane that owns the sessions; a later call replaces it, which is what a test wants. */
export function setFlowPlayer(next: FlowPlayer | null): void {
  player = next;
}

export function flowPlayer(): FlowPlayer | null {
  return player;
}
