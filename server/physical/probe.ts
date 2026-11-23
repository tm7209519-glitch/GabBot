// The observation loop: is this channel being judged?
//
// Without a baseline from the same phone and the same screen, "2σ" has no denominator — that is why M0 (a person's own
// thirty runs) comes before any threshold is tuned. The weights are the reference design's: a risk prompt counts for
// more than a failed action, because it is the platform saying so out loud.
export type ProbeMetric =
  | "captchaRate"
  | "reauthRate"
  | "loginDropRate"
  | "actionFailRate"
  | "reachMedian"
  | "riskPrompt";

export const METRIC_WEIGHT: Record<ProbeMetric, number> = {
  captchaRate: 3,
  reauthRate: 3,
  loginDropRate: 3,
  actionFailRate: 2,
  reachMedian: 2,
  riskPrompt: 5,
};

export type Baseline = { mean: number; sd: number };

export type ProbeRun = {
  serial: string;
  botId: string;
  startedAt: string;
  /** How many sessions this run covers; the design wants 30 before a conclusion. */
  rounds: number;
  metrics: Partial<Record<ProbeMetric, number>>;
  /** A person's own runs on this phone and this screen. */
  baseline: Partial<Record<ProbeMetric, Baseline>>;
};

export type Verdict = {
  flagged: boolean;
  /** The metrics that moved by more than two standard deviations, worst first. */
  over: Array<{ metric: ProbeMetric; deviations: number }>;
  /** Metrics this run measured without a baseline, so nothing can be said about them. */
  unbaselined: ProbeMetric[];
};

export const SIGMA_LIMIT = 2;

/**
 * A metric beyond two standard deviations of the person's own runs flags the channel. A metric with no baseline is
 * reported as unbaselined rather than counted: comparing to zero would flag every run.
 */
export function judge(run: ProbeRun): Verdict {
  const over: Array<{ metric: ProbeMetric; deviations: number }> = [];
  const unbaselined: ProbeMetric[] = [];

  for (const [metric, value] of Object.entries(run.metrics) as Array<[ProbeMetric, number]>) {
    const baseline = run.baseline[metric];
    if (!baseline) {
      unbaselined.push(metric);
      continue;
    }
    // A flat baseline (a metric that never moved in thirty runs) cannot be divided by; any move is a signal.
    const deviations = baseline.sd > 0 ? Math.abs(value - baseline.mean) / baseline.sd : value === baseline.mean ? 0 : Number.POSITIVE_INFINITY;
    if (deviations > SIGMA_LIMIT) over.push({ metric, deviations });
  }

  over.sort((one, other) => other.deviations - one.deviations);
  return { flagged: over.length > 0, over, unbaselined };
}

/** The weighted size of what went wrong, for comparing two flagged channels. */
export const severity = (verdict: Verdict) =>
  verdict.over.reduce((sum, { metric, deviations }) => sum + METRIC_WEIGHT[metric] * (Number.isFinite(deviations) ? deviations : 10), 0);
