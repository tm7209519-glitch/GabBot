// Acting on a probe run: the loop the reference design insists on, closed.
//
// A verdict nobody applies is a dashboard. This is the one place that turns "this channel moved by more than two
// standard deviations" into the phone taking no more input until a person looks at it.
import type { PhysicalPhones } from "../physical-phones.ts";
import { judge, severity, type ProbeRun, type Verdict } from "./probe.ts";

export type ProbeOutcome = {
  verdict: Verdict;
  /** True when this run stopped the phone. */
  suspended: boolean;
  /** Weighted size of what moved, for comparing one flagged channel with another. */
  severity: number;
};

/**
 * Judges one run and, when it is flagged, stops the phone. The run's own `rounds` is not checked here: a caller that
 * wants "thirty rounds before a conclusion" enforces it by not calling this sooner.
 */
export async function applyProbe(
  run: ProbeRun,
  phones: Pick<PhysicalPhones, "suspend">,
): Promise<ProbeOutcome> {
  const verdict = judge(run);
  if (!verdict.flagged) return { verdict, suspended: false, severity: 0 };

  await phones.suspend(run.serial, true);
  return { verdict, suspended: true, severity: severity(verdict) };
}
