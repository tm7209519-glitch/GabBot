/** One fixed phone operation the panel and the bots can run without a model in the loop. */

export type FlowTier = "content" | "social" | "tx";

/** What a person types into the form: a JSON Schema subset the panel renders itself. */
export type FlowArgKind = "string" | "number" | "boolean" | "enum" | "file" | "time" | "text";

export type FlowArg = {
  name: string;
  kind: FlowArgKind;
  required: boolean;
  label?: string;
  maxLength?: number;
  /** For `enum` and `text`: the values a person may pick. */
  values?: string[];
  default?: string | number | boolean;
};

/** One row of the unit-operations card. */
export type FlowSummary = {
  id: string;
  title: string;
  /** The Android package it drives. */
  app: string;
  appName?: string;
  tier: FlowTier;
  args: FlowArg[];
  /** `local` means a pack this computer imported shadows or adds to what shipped with the app. */
  origin: "builtin" | "local";
  /** A draft the authoring run wrote and nobody enabled yet. */
  draft?: boolean;
  /** Last run on this computer, when it has one. */
  last?: { at: string; ok: boolean; ms: number };
  health?: { runs: number; ok: number };
};

export type FlowsAnswer = {
  /** False when adb is missing or broken, so an empty list means "cannot see" rather than "none defined". */
  available: boolean;
  reasonCode?: "adb-unavailable" | "adb-failed";
  message?: string;
  flows: FlowSummary[];
};

/** Why a flow stopped. Every one of these has a fixed next action in the panel. */
export type FlowReason =
  | "arg-invalid"
  | "not-installed"
  | "login-required"
  | "captcha"
  | "system-dialog"
  | "ui-changed"
  | "target-missing"
  | "rate-limited"
  | "network"
  | "aborted-by-person"
  | "tx-blocked"
  | "adb-unavailable"
  | "adb-failed"
  | "unknown";

export type FlowAnchorReport = { kind: string; ok: boolean; ms: number; got?: string };

export type FlowStepReport = {
  index: number;
  do: string;
  ms: number;
  /** Absent when the step needed no anchor: a tap by recorded coordinates answers on its own. */
  anchor?: FlowAnchorReport;
};

export type FlowRunReport = {
  id: string;
  serial: string;
  ok: boolean;
  ms: number;
  reason?: FlowReason;
  message?: string;
  steps: FlowStepReport[];
  /** What the flow reports back: the unread digest, the post id, and so on. */
  result?: unknown;
  evidence?: { screenshot?: string; dump?: string };
  /** True when the run only checked anchors and wrote nothing to the phone. */
  dryRun?: boolean;
};

export type FlowRunRequest = {
  serial?: string;
  args?: Record<string, unknown>;
  /** Check every anchor, touch nothing that changes the phone. */
  dryRun?: boolean;
  /** The person's yes for a step the flow marks irreversible. */
  confirm?: boolean;
};

/** What the panel gets when it hands a "add one operation" run to the assistant. */
/** What this computer has learned for one operation on one phone, with no phone call in it. */
export type FlowHealth = {
  id: string;
  title: string;
  app: string;
  /** Positions this phone has learned. */
  known: string[];
  /** Positions the flow needs and this phone has not learned: a dry run stops on these. */
  missing: string[];
  runs: number;
  ok: number;
  last?: { at: string; ok: boolean; ms: number; reason?: string };
};

/** One flow put through a dry run: installed, positions learned, learned crops still where they were. */
export type FlowCheck = {
  id: string;
  ok: boolean;
  reason?: FlowReason;
  message?: string;
  missing?: string[];
};

