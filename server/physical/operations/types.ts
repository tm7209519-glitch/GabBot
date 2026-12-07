// The one place phone operations are defined.
//
// An operation is a list of steps the phone replays with no model in the loop: press this control, type this text, wait
// for that screen. They live here as ordinary TypeScript so an assistant can read them, run one, and change it when a
// screen moves — a configuration form that a person has to fill in is a form they stop filling in.
//
// Nothing below names a phone, a model or a coordinate. A control is a name (`chat.send`) whose picture was learned once
// on a real panel; the engine finds it on whatever screen is in front of whatever phone is attached, scaled by the
// panel's own width.
import { z } from "zod";

import type { FlowArg } from "../../../shared/phone-flows.ts";
import { leafStep, step, type Anchor, type FlowLimits, type FlowStep } from "../flows/schema.ts";

/** The apps an operation can belong to. A new app is a new entry here and a new file beside this one. */
export const APPS = {
  wechat: { name: "微信", package: "com.tencent.mm" },
  douyin: { name: "抖音", package: "com.ss.android.ugc.aweme" },
  xiaohongshu: { name: "小红书", package: "com.xingin.xhs" },
} as const;

export type AppId = keyof typeof APPS;

const appList = Object.keys(APPS) as [AppId, ...AppId[]];

const argSpec = z.object({
  type: z.enum(["string", "text", "number", "boolean", "enum", "file", "time"]),
  required: z.boolean().optional(),
  label: z.string().max(40).optional(),
  maxLength: z.number().int().positive().max(4_000).optional(),
  values: z.array(z.string().max(40)).min(1).max(20).optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

/**
 * One phone operation, written as code.
 *
 * `id` is `<app>.<name>` and is what the assistant passes to the tool; `steps` is everything a person would do by hand,
 * in order.
 */
export type Operation = {
  id: string;
  title: string;
  app: AppId;
  tier: "content" | "social";
  args?: Record<string, z.infer<typeof argSpec>>;
  steps: FlowStep[];
  limits?: FlowLimits;
  /** The shape of the answer, for whoever reads it back. Falls back to whatever the last step collected. */
  result?: Record<string, string>;
  /** What this operation cannot do, in the words a person would use. Shown before a run, not after it fails. */
  caveats?: string[];
};

const operationSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/, "an operation id is <app>.<name>, lower case"),
  title: z.string().min(1).max(60),
  app: z.enum(appList),
  tier: z.enum(["content", "social"]).default("content"),
  args: z.record(z.string(), argSpec).optional(),
  steps: z.array(step).min(1).max(80),
  limits: z
    .object({
      perHour: z.number().int().min(1).max(200).optional(),
      perDay: z.number().int().min(1).max(2_000).optional(),
      confirm: z.boolean().optional(),
    })
    .optional(),
  result: z.record(z.string(), z.string()).optional(),
  caveats: z.array(z.string().max(200)).max(8).optional(),
});

export type OperationFile = Parameters<typeof defineOperation>[0];

/**
 * Declares one operation, checked the moment the module loads.
 *
 * Writing these by hand is the whole point of the module, so a typo has to fail at import with the field's own name
 * rather than halfway through a run on somebody's phone.
 */
export function defineOperation(input: z.input<typeof operationSchema> & { steps: FlowStep[] }): Operation {
  const parsed = operationSchema.safeParse(input);
  if (!parsed.success) {
    const said = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
    throw new Error(`operation ${String(input.id)} is not valid: ${said}`);
  }
  return parsed.data as Operation;
}

export type { Anchor, FlowArg, FlowLimits, FlowStep };
export { leafStep, step };
