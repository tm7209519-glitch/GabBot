// What a unit operation is, as data: a pack (one app) and the flows inside it.
//
// A flow is a list of steps the phone replays without a model in the loop. The schema is the contract every authoring
// run, import and panel form is checked against, so a wrong field is refused with its own name instead of failing
// halfway through a run.
import { parse as parseYaml } from "yaml";
import { z } from "zod";

import type { FlowArg, FlowArgKind, FlowTier } from "../../../shared/phone-flows.ts";

const point = z.tuple([z.number(), z.number()]);

const argSpec = z.object({
  type: z.enum(["string", "text", "number", "boolean", "enum", "file", "time"]),
  required: z.boolean().optional(),
  label: z.string().max(40).optional(),
  maxLength: z.number().int().positive().max(4_000).optional(),
  values: z.array(z.string().max(40)).min(1).max(20).optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

const anchor = z.object({
  /** The activity suffix adb reports in `mCurrentFocus`, e.g. `.ui.LauncherUI`. */
  focus: z.string().min(1).optional(),
  /** `mCurrentFocus` must have left this activity since the previous anchor. */
  focusChanged: z.boolean().optional(),
  /** The package in front, when the activity name itself is a plugin nobody can resolve. */
  package: z.string().min(1).optional(),
  /** Text (or an accessibility label) somewhere on screen. Costs one dump. */
  text: z.string().min(1).max(120).optional(),
  /** Notifications from this package, for reading unread chats without touching the app. */
  notification: z.object({ package: z.string().min(1), min: z.number().int().min(1).max(50).optional() }).optional(),
  /** A crop this computer learned, matched against a screenshot: the only anchor that reads a drawn screen. */
  template: z
    .object({
      name: z.string().min(1).max(80),
      minScore: z.number().min(0.5).max(1).optional(),
      /** Where to look, in panel pixels: a region is what keeps a match under a second on a 1080-wide screenshot. */
      region: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    })
    .optional(),
  timeoutMs: z.number().int().min(100).max(60_000).optional(),
});

export const leafStep = z.discriminatedUnion("do", [
  z.object({
    do: z.literal("launch"),
    activity: z.string().min(1).optional(),
    /** Clears the activities above the target, so a app left mid-flow starts from its own front door. */
    reset: z.boolean().optional(),
    intent: z
      .object({
        action: z.string().min(1),
        type: z.string().min(1).optional(),
        data: z.string().min(1).optional(),
        stream: z.string().min(1).optional(),
        text: z.string().max(2_000).optional(),
      })
      .optional(),
    expect: anchor.optional(),
  }),
  z.object({
    do: z.literal("tap"),
    at: z.string().min(1).optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    holdMs: z.number().int().min(30).max(2_000).optional(),
    until: anchor.optional(),
    /**
     * What must be true once the tap has landed. A list row that a banner or a first-run hint pushed down is off by
     * tens of pixels, so this makes the press checkable instead of assumed.
     */
    confirm: anchor.optional(),
    /** How many times to move down by `sweepPx` and press again while `confirm` stays false. */
    sweep: z.number().int().min(0).max(30).optional(),
    sweepPx: z.number().int().min(1).max(200).optional(),
    /**
     * Where to press relative to the picture, in the pixels of the panel that learned it. A section title is the same
     * picture whatever the search finds under it, so a control inside that section is its title plus this offset — a
     * contact row is never the same crop twice, because the name in it changes with who was searched for.
     */
    offset: point.optional(),
  }),
  z.object({
    do: z.literal("swipe"),
    from: point,
    to: point,
    durationMs: z.number().int().min(80).max(2_000).optional(),
  }),
  z.object({
    do: z.literal("text"),
    value: z.string().max(4_000),
    /** Clear the field before typing. A search box keeps its last query, so this defaults to on; a chat composer is
     * already empty and passes false. */
    clear: z.boolean().optional(),
    /**
     * How the characters reach the field. `paste` is one clipboard write (any UTF-8); `keys` is `adb shell input text`,
     * which some fields need because they only refresh their suggestions from the input method's own key stream.
     */
    as: z.enum(["paste", "keys"]).optional(),
    /** The field this text belongs in. A broadcast only reaches the control that has focus, so the engine presses it
     * again when nothing landed. */
    focus: z.string().min(1).optional(),
  }),
  z.object({ do: z.literal("key"), key: z.enum(["back", "home", "recent", "enter", "space", "delete", "tab"]) }),
  z.object({ do: z.literal("wait"), ms: z.number().int().min(0).max(30_000) }),
  z.object({ do: z.literal("waitFor"), anchor, timeoutMs: z.number().int().min(100).max(60_000).optional() }),
  z.object({ do: z.literal("expect"), anchor }),
  /** Press a control by the text it shows: the one way to touch a list whose rows change every day. */
  z.object({
    do: z.literal("tapNode"),
    match: z.object({
      text: z.string().min(1).max(120).optional(),
      desc: z.string().min(1).max(120).optional(),
      contains: z.boolean().optional(),
      index: z.number().int().min(0).max(50).optional(),
    }),
    /** What must be on screen once it opened, e.g. `{focusChanged: true}`. */
    after: anchor.optional(),
  }),
  /** Read what is on screen into the run's result, without pressing anything. */
  z.object({
    do: z.literal("collect"),
    /** Absent means "everything with words on it", which is what a chat page needs. */
    match: z
      .object({
        contains: z.boolean().optional(),
        text: z.string().min(1).max(120).optional(),
      })
      .optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  z.object({ do: z.literal("screenshot"), save: z.boolean().optional() }),
  z.object({ do: z.literal("dump"), save: z.boolean().optional() }),
  z.object({ do: z.literal("notifications"), package: z.string().min(1), limit: z.number().int().min(1).max(50).optional() }),
  z.object({ do: z.literal("push"), file: z.string().min(1), to: z.string().min(1) }),
  z.object({ do: z.literal("rescan"), path: z.string().min(1) }),
]);

export type LeafStep = z.infer<typeof leafStep>;

/** `when` is the only branch a flow may take, and its arms hold no further branches: a script nobody can attribute is
 *  a script nobody can repair. */
export const step = z.union([
  leafStep,
  z.object({
    do: z.literal("when"),
    args: z.record(z.string(), z.unknown()),
    run: z.array(leafStep).min(1).max(20),
    otherwise: z.array(leafStep).max(20).optional(),
  }),
]);

export const limits = z.object({
  perHour: z.number().int().min(1).max(200).optional(),
  perDay: z.number().int().min(1).max(2_000).optional(),
  confirm: z.boolean().optional(),
});

const flowSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/, "a flow id is <app>.<operation>, lower case"),
  title: z.string().min(1).max(60),
  tier: z.enum(["content", "social", "tx"]).default("content"),
  args: z.record(z.string(), argSpec).optional(),
  steps: z.array(step).min(1).max(80),
  limits: limits.optional(),
  /** Where the flow writes its answer, for the bot to read back. */
  result: z.record(z.string(), z.string()).optional(),
  evidence: z.object({ on: z.enum(["failure", "always"]).default("failure") }).optional(),
});

const packSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/, "a pack id is lower case letters, digits and _"),
  name: z.string().min(1).max(40),
  package: z.string().regex(/^[a-zA-Z0-9_.]+$/, "an Android package name"),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  schemaVersion: z.number().int().min(1),
  requires: z.object({ engine: z.string().optional() }).optional(),
  loginAnchor: anchor.optional(),
  guards: z
    .array(z.object({ id: z.string().min(1), text: z.string().min(1), tap: z.boolean().optional() }))
    .max(10)
    .optional(),
  entries: z.record(z.string(), z.unknown()).optional(),
});

export type Anchor = z.infer<typeof anchor>;
export type FlowStep = z.infer<typeof step>;
export type Flow = Omit<z.infer<typeof flowSchema>, "tier"> & { tier: FlowTier; app: string; origin: "builtin" | "local" };
export type Pack = z.infer<typeof packSchema> & { origin: "builtin" | "local" };
export type FlowLimits = z.infer<typeof limits>;

/** The schema version this build understands; a pack that names another one is refused whole. */
export const FLOW_SCHEMA_VERSION = 1;

export class FlowFileError extends Error {}

const yaml = (text: string, what: string): unknown => {
  try {
    return parseYaml(text);
  } catch (error) {
    throw new FlowFileError(`${what} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
};

/** A flow file, checked. `app` comes from the pack it was found in, never from the file itself. */
export function parseFlow(text: string, app: string, origin: "builtin" | "local" = "builtin"): Flow {
  const parsed = flowSchema.safeParse(yaml(text, "that flow"));
  if (!parsed.success) throw new FlowFileError(`flow: ${parsed.error.issues.map(describe).join("; ")}`);
  if (!parsed.data.id.startsWith(`${app}.`)) {
    throw new FlowFileError(`flow: ${parsed.data.id} must be named after its app (${app}.)`);
  }
  if (parsed.data.tier === "tx") throw new FlowFileError(`flow: ${parsed.data.id} is a transaction; those stay manual`);
  return { ...parsed.data, app, origin };
}

export function parsePack(text: string, origin: "builtin" | "local" = "builtin"): Pack {
  const parsed = packSchema.safeParse(yaml(text, "that pack"));
  if (!parsed.success) throw new FlowFileError(`pack: ${parsed.error.issues.map(describe).join("; ")}`);
  if (parsed.data.schemaVersion > FLOW_SCHEMA_VERSION) {
    throw new FlowFileError(`pack ${parsed.data.id}: schemaVersion ${parsed.data.schemaVersion} needs a newer OpenMausBot`);
  }
  return { ...parsed.data, origin };
}

/** A pack's own sub-flows: `name: [step, step]`, expanded where a flow says `use`. */
export function parseMacros(text: string): Record<string, FlowStep[]> {
  const parsed = z.record(z.string().regex(/^[a-z0-9_]+$/), z.array(step).min(1).max(40)).safeParse(yaml(text, "that macros file"));
  if (!parsed.success) throw new FlowFileError(`macros: ${parsed.error.issues.map(describe).join("; ")}`);
  return parsed.data;
}

function describe(issue: z.core.$ZodIssue): string {
  return `${issue.path.join(".") || "(root)"} ${issue.message}`;
}

/** What the panel needs to draw this flow's form, from the file's own `args`. */
export function flowArgs(flow: Flow): FlowArg[] {
  return Object.entries(flow.args ?? {}).map(([name, spec]) => ({
    name,
    kind: spec.type as FlowArgKind,
    required: spec.required === true,
    ...(spec.label ? { label: spec.label } : {}),
    ...(spec.maxLength ? { maxLength: spec.maxLength } : {}),
    ...(spec.values ? { values: spec.values } : {}),
    ...(spec.default !== undefined ? { default: spec.default } : {}),
  }));
}

/** Every `at` this flow touches, so a dry run can say what is still to be learned. */
export function flowPoints(flow: Flow): string[] {
  const names = new Set<string>();
  const walk = (steps: readonly FlowStep[]): void => {
    for (const one of steps) {
      if (one.do === "tap" && one.at) names.add(one.at);
      if (one.do === "when") {
        walk(one.run);
        if (one.otherwise) walk(one.otherwise);
      }
    }
  };
  walk(flow.steps);
  return [...names].sort();
}

export type { FlowArg };
