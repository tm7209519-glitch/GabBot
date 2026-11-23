// Running a planned session against a phone.
//
// Without this, the scenario layer produces actions nobody performs and the choreographer performs gestures nobody
// plans. It is the one place that walks a plan: pauses where a person would pause, plays a gesture through the backend,
// and stops the moment something is wrong.
import type { TouchBackend } from "./types.ts";
import { planPress } from "./inject/choreography.ts";
import type { PlannedAction, SessionPlan } from "./scenario.ts";

export type RunnerDeps = {
  backend: TouchBackend;
  /** The screen right now; a rotation changes it, and a missing size means the session cannot touch anything. */
  control: () => { w: number; h: number } | undefined;
  wait?: (ms: number) => Promise<void>;
  /** Asked before an action the person must approve. False stops the session. */
  confirm?: (action: PlannedAction) => Promise<boolean>;
  onAction?: (action: PlannedAction, index: number) => void;
  signal?: AbortSignal;
};

export type StopReason = "aborted" | "refused" | "no-screen";

export type RunnerOutcome = {
  /** Actions actually performed: a dwell is a pause, not an action. */
  played: number;
  /** Actions the plan had but this run did not perform. */
  skipped: number;
  stopped: StopReason | null;
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * Performs `plan.actions` in order. A dwell is only a pause; a scroll, a rollback, a tap and a stray tap each become a
 * gesture the backend plays. Every action is followed by its own gap, so the plan's rhythm survives the run.
 */
export async function runSession(plan: SessionPlan, deps: RunnerDeps): Promise<RunnerOutcome> {
  const wait = deps.wait ?? pause;
  let played = 0;
  let index = 0;

  for (; index < plan.actions.length; index++) {
    if (deps.signal?.aborted) return { played, skipped: plan.actions.length - played, stopped: "aborted" };
    const action = plan.actions[index]!;
    deps.onAction?.(action, index);

    if (action.kind !== "dwell") {
      if (!deps.control()) return { played, skipped: plan.actions.length - played, stopped: "no-screen" };
      if (deps.confirm && action.kind === "tap" && !(await deps.confirm(action))) {
        return { played, skipped: plan.actions.length - played, stopped: "refused" };
      }
      const specs = action.kind === "tap" || action.kind === "stray"
        ? planPress(action.point, action.holdMs, plan.kinematics)
        : action.specs;
      await deps.backend.play(specs);
      played += 1;
    }

    await wait(action.gapMs);
  }

  return { played, skipped: plan.actions.length - played, stopped: null };
}
