// Walking one unit operation on the phone.
//
// The engine is the only place that decides what to do with a step, and it does so in one pass: no model, no screenshot
// between two steps that need none, and a stop the moment an anchor disagrees with the record. What it does not do is
// guess — a tap whose coordinates were never learned fails as `ui-changed` and leaves the phone alone.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { decodePng } from "../detect/png.ts";
import { findTemplate, toGray } from "../detect/template.ts";
import type { FlowAnchorReport, FlowReason, FlowRunReport, FlowStepReport } from "../../../shared/phone-flows.ts";
import { checkAnchor, focusMatches, forgetFocus, readFocus, readNodes, readNotifications, readScreen, type AnchorPort, type AnchorState } from "./anchor.ts";
import { createNatural, type Natural } from "./natural.ts";
import { findNode, nodeCenter, parseNodes, sameText } from "./nodes.ts";
import type { Policy } from "./policy.ts";
import { flowPoints, type Anchor, type Flow, type FlowStep } from "./schema.ts";
import { typingPinyin } from "./pinyin.ts";
import { choosePoint, locate as locatePoint } from "./locate.ts";
import { keyboardText, PRINTABLE_ASCII } from "./keyboard.ts";
import type { Sheets } from "./sheets.ts";
import type { PlayStep } from "./port.ts";
import type { Kinematics } from "../types.ts";

type Adb = (args: string[], options?: { timeoutMs?: number }) => Promise<Buffer>;

const PLAY_TIMEOUT_MS = 20_000;
const QUERY_TIMEOUT_MS = 8_000;
const BATCH_LIMIT = 10;

export type FlowDeps = {
  adb: Adb;
  serial: string;
  sheets: Sheets;
  /** The bucket this phone+app+version belongs to. */
  sheet: string;
  app: { package: string; loginAnchor?: Anchor };
  play: (serial: string, steps: PlayStep[]) => Promise<void>;
  policy?: Policy;
  /** `bot:<id>` and friends: two callers on one phone still share a flow's quota. */
  policyKey?: string;
  /** How long this phone has been driving here: a young channel runs at half the quota. */
  channelAgeMs?: number;
  dataDir: string;
  /** Where learned crops live; defaults to `<dataDir>/physical/flows/templates`. */
  templatesDir?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  onStep?: (report: FlowStepReport) => void;
  dryRun?: boolean;
  confirm?: boolean;
  /** This phone's own measured rhythm, so the pauses are its rhythm rather than a number in this file. */
  kinematics?: Pick<Kinematics, "gapMedianMs" | "gapSigma" | "gapTauMs">;
  /** Swapped by a test; production draws one per run from the phone's kinematics and the flow's tier. */
  natural?: Natural;
};

export class FlowStopped extends Error {
  readonly reason: FlowReason;
  readonly anchor?: FlowAnchorReport;

  constructor(reason: FlowReason, message: string, anchor?: FlowAnchorReport) {
    super(message);
    this.reason = reason;
    if (anchor) this.anchor = anchor;
  }
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** `{{name}}` from the person's arguments; a placeholder nobody filled in is a refused run, not an empty string. */
export function interpolate(value: string, args: Record<string, string>): string {
  return value.replace(/\{\{(\w+)(?:\|(\w+))?\}\}/g, (_match, name: string, how: string | undefined) => {
    const filled = args[name];
    if (filled === undefined) throw new FlowStopped("arg-invalid", `missing argument {{${name}}}`);
    if (how === undefined) return filled;
    if (how === "pinyin") return typingPinyin(filled);
    throw new FlowStopped("arg-invalid", `{{${name}|${how}}} is not a transform a flow can use`);
  });
}

export type CheckedArgs = { values: Record<string, string> };

/** Arguments, checked against the flow's own schema before anything touches the phone. */
export function checkArgs(flow: Flow, raw: Record<string, unknown>): CheckedArgs {
  const values: Record<string, string> = {};
  for (const [name, spec] of Object.entries(flow.args ?? {})) {
    const given = raw[name];
    const missing = given === undefined || given === null || given === "";
    if (missing) {
      if (spec.required) throw new FlowStopped("arg-invalid", `missing argument ${spec.label ?? name}`);
      if (spec.default !== undefined) values[name] = String(spec.default);
      continue;
    }
    const text = String(given);
    if (spec.type === "number" && !/^-?\d+(?:\.\d+)?$/.test(text)) {
      throw new FlowStopped("arg-invalid", `${name} must be a number`);
    }
    if (spec.type === "enum" && spec.values && !spec.values.includes(text)) {
      throw new FlowStopped("arg-invalid", `${name} must be one of ${spec.values.join(" / ")}`);
    }
    if (spec.maxLength && text.length > spec.maxLength) {
      throw new FlowStopped("arg-invalid", `${name} is longer than ${spec.maxLength} characters`);
    }
    values[name] = text;
  }
  return { values };
}

const anchorOf = (step: { expect?: Anchor; anchor?: Anchor; until?: Anchor }): Anchor | undefined =>
  step.until ?? step.anchor ?? step.expect;

const playable = (step: FlowStep): boolean =>
  // A tap that has to be checked after it lands (or retried until it lands) cannot be batched with the next step: the
  // batch path uses the recorded number and skips both the picture lookup and the confirm, which is how a contact tap
  // sailed past its "must be in the chat" check and pressed the row below.
  // A text step naming its field cannot be batched either: the batch path delivers text as one clipboard paste, and an
  // app that ignores the clipboard then silently receives nothing — which is exactly what happened to WeChat, whose
  // search box kept its old query while every run "typed" the new name. Those steps go through the step handler, which
  // presses the field and types through the input method.
  step.do === "swipe"
  || (step.do === "text" && step.focus === undefined)
  || (step.do === "tap" && step.until === undefined && step.confirm === undefined);

/** The longest run of steps that need nothing between them, capped at the lane's own batch limit. */
export function gestureTrain(list: readonly FlowStep[], from: number): FlowStep[] {
  const train: FlowStep[] = [];
  for (const step of list.slice(from, from + BATCH_LIMIT)) {
    if (!playable(step)) break;
    train.push(step);
  }
  return train;
}

/** One run. Reports every step it took, every anchor it paid for, and why it stopped. */
export async function runFlow(flow: Flow, rawArgs: Record<string, unknown>, deps: FlowDeps): Promise<FlowRunReport> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? pause;
  const natural = deps.natural ?? createNatural({
    tier: flow.tier,
    sleep,
    ...(deps.kinematics ? { kinematics: deps.kinematics } : {}),
  });
  const started = now();
  const steps: FlowStepReport[] = [];
  const port: AnchorPort = {
    adb: deps.adb,
    serial: deps.serial,
    now,
    templatesDir: deps.templatesDir ?? join(deps.dataDir, "physical", "flows", "templates"),
  };
  const state: AnchorState = {};
  const templatesDir = () => deps.templatesDir ?? join(deps.dataDir, "physical", "flows", "templates");
  const evidence: { screenshot?: string; dump?: string } = {};
  const runs = join(deps.dataDir, "physical", "flows", "runs", `${started}-${Math.random().toString(36).slice(2, 8)}`);
  let result: unknown;
  let lastAnchor: FlowAnchorReport | undefined;

  const save = (name: string, body: string | Buffer): string => {
    try {
      mkdirSync(runs, { recursive: true });
      const file = join(runs, name);
      writeFileSync(file, body);
      return file;
    } catch {
      return "";
    }
  };

  /** Checked the first time a step looks at the screen, not before: at that moment the app is in front. */
  let loginPending = Boolean(deps.app.loginAnchor);

  const anchor = async (wanted: Anchor, timeoutMs: number, what: string): Promise<FlowAnchorReport> => {
    if (loginPending && deps.app.loginAnchor) {
      loginPending = false;
      const logged = await checkAnchor(deps.app.loginAnchor, port, {});
      if (!logged.ok) throw new FlowStopped("login-required", "not signed in on this phone; sign in inside the app first", logged);
    }
    const deadline = now() + timeoutMs;
    for (;;) {
      const report = await checkAnchor(wanted, port, state);
      if (report.ok) return report;
      if (now() >= deadline) {
        const why = report.got === "null" || report.got === undefined
          ? "the screen reports no named window (an overlay owns it, or the app hides its activities)"
          : report.got;
        throw new FlowStopped("ui-changed", `${what}: ${why ?? "the screen does not match the record"}`, report);
      }
      await sleep(Math.min(250, Math.max(50, timeoutMs / 10)));
    }
  };

  const tapPoint = (name: string): [number, number] => {
    const found = deps.sheets.point(deps.sheet, name);
    if (!found) {
      throw new FlowStopped("ui-changed", `"${name}" has no learned position yet: learn this flow on this phone first`);
    }
    return found.point;
  };

  /**
   * Where the named control is on the screen right now.
   *
   * A learned crop is the authority: it is found again at any panel size, so an operation learned on one phone runs on
   * the next one. Without a crop the recorded number still works on the phone it was measured on. A crop that no longer
   * matches is a stop, not a guess — pressing the old number would hit whatever moved there.
   */
  const locate = async (name: string): Promise<[number, number]> => {
    const learned = choosePoint(deps.sheets, deps.app.package, name, undefined, deps.sheet);
    if (!learned) {
      throw new FlowStopped("ui-changed", `"${name}" has no learned position yet: learn this flow on this phone first`);
    }
    if (!learned.template) return learned.point;
    const screen = await readScreen(port);
    let gray;
    try {
      gray = toGray(decodePng(screen.png));
    } catch {
      throw new FlowStopped("ui-changed", `the phone's screenshot is not a PNG this build can read, so "${name}" cannot be found`);
    }

    const found = locatePoint({ learned, screen: gray, templatesDir: templatesDir() });
    if (!found) {
      throw new FlowStopped("ui-changed", `"${name}" is not on this screen: the control the picture shows is not there`);
    }
    if (found.how === "template") deps.sheets.record(learned.sheet, name, true);
    return found.point;
  };

  /** An anchor written with `{{name}}` is filled from the person's arguments, the same way a text step is. */
  const fillAnchor = (wanted: Anchor, values: Record<string, string>): Anchor =>
    wanted.text !== undefined ? { ...wanted, text: interpolate(wanted.text, values) } : wanted;

  const toPlay = (step: FlowStep, values: Record<string, string>): PlayStep => {
    if (step.do === "swipe") {
      return {
        type: "swipe",
        fromX: step.from[0],
        fromY: step.from[1],
        toX: step.to[0],
        toY: step.to[1],
        ...(step.durationMs ? { durationMs: step.durationMs } : {}),
      };
    }
    if (step.do === "text") return { type: "text", text: interpolate(step.value, values) };
    if (step.do === "tap") {
      const recorded = step.at ? tapPoint(step.at) : ([step.x ?? 0, step.y ?? 0] as [number, number]);
      const [x, y] = natural.pointAt(recorded);
      return { type: "tap", x, y, ...(step.holdMs ? { holdMs: step.holdMs } : {}) };
    }
    throw new FlowStopped("unknown", `a step that cannot be played: ${step.do}`);
  };

  /** The step that commits the operation — the last tap, which a person pauses over. */
  const commitIndex = (() => {
    for (let index = flow.steps.length - 1; index >= 0; index -= 1) {
      if (flow.steps[index]!.do === "tap") return index;
    }
    return -1;
  })();

  const runSteps = async (list: readonly FlowStep[], values: Record<string, string>, depth: number): Promise<void> => {
    if (depth > 3) throw new FlowStopped("unknown", "sub-flows nested too deep");
    for (let index = 0; index < list.length; index += 1) {
      if (deps.signal?.aborted) throw new FlowStopped("aborted-by-person", "a person took the phone, so the operation stopped");
      const step = list[index]!;
      const stepStarted = now();
      const report = (extra: Partial<FlowStepReport> = {}) => {
        const one: FlowStepReport = { index: steps.length, do: step.do, ms: now() - stepStarted, ...extra };
        steps.push(one);
        deps.onStep?.(one);
      };

      // One gesture train, up to the lane's own batch limit: the pauses between them are the choreographer's.
      if (playable(step)) {
        const train = gestureTrain(list, index);
        const plays = train.map((one) => toPlay(one, values));
        for (const one of train) {
          // A tap that landed is the ladder's only evidence that this coordinate still means this control.
          if (one.do === "tap" && one.at) deps.sheets.record(deps.sheet, one.at, true);
        }
        if (!deps.dryRun) {
          const top = depth === 0 && list === flow.steps;
          const commits = top && commitIndex >= index && commitIndex < index + train.length;
          const writes = train.some((one) => one.do === "text");
          await natural.pause(commits ? "beforeCommit" : writes ? "beforeText" : "betweenSteps");
          await deps.play(deps.serial, plays);
          forgetFocus(port);
        }
        const each = Math.round((now() - stepStarted) / plays.length);
        for (const one of train) {
          const entry: FlowStepReport = { index: steps.length, do: one.do, ms: each };
          steps.push(entry);
          deps.onStep?.(entry);
        }
        index += train.length - 1;
        continue;
      }

      switch (step.do) {
        case "expect":
        case "waitFor": {
          const wanted = anchorOf(step);
          if (!wanted) throw new FlowStopped("unknown", `${step.do} has no anchor`);
          const filled = fillAnchor(wanted, values);
          const timeout = step.do === "expect" ? (wanted.timeoutMs ?? 2_000) : (step.timeoutMs ?? wanted.timeoutMs ?? 4_000);
          lastAnchor = await anchor(filled, timeout, step.do === "expect" ? "the screen is not the recorded one" : "that screen never came");
          // The screen changed under us: give the new one the beat a person gives it before pressing anything.
          if (!deps.dryRun) await natural.pause("afterNavigation");
          report({ anchor: lastAnchor });
          continue;
        }
        case "wait":
          if (!deps.dryRun) await sleep(step.ms);
          report();
          continue;
        case "launch": {
          if (deps.dryRun) {
            report();
            continue;
          }
          // Already in the app? A person who is looking at WeChat does not relaunch it before typing.
          // A sleeping or locked phone cannot bring an app to the front, and its focus reads back as `null`. A person
          // presses the power key and swipes up; `wm dismiss-keyguard` is that swipe, and it works only when the phone
          // has no PIN, pattern or password — which is the honest limit of a scripted flow.
          await deps.adb(["-s", deps.serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP"], { timeoutMs: QUERY_TIMEOUT_MS }).catch(() => undefined);
          await deps.adb(["-s", deps.serial, "shell", "wm", "dismiss-keyguard"], { timeoutMs: QUERY_TIMEOUT_MS }).catch(() => undefined);
          // Waking and dismissing take a beat, and a single focus read right after reads the transition, not the result:
          // poll briefly for a window that names a real app before concluding the phone is still locked.
          // MIUI reports mCurrentFocus=null for a while after wake even when unlocked (measured: >4s, screen drawn,
          // no keyguard, am start accepted), so null alone is not a lock — only another package, or systemui, is.
          let before: Awaited<ReturnType<typeof readFocus>> | null = null;
          let awake = false;
          for (let attempt = 0; attempt < 8; attempt += 1) {
            await sleep(500);
            before = await readFocus(port).catch(() => null);
            const packageName = before?.focus.package;
            if (packageName && packageName !== "com.android.systemui") {
              awake = true;
              break;
            }
          }
          if (!awake) {
            // The screen may still be usable with no named window (MIUI's wake state): offer the light and the lock as
            // the two things a person checks, rather than refusing outright.
            const lit = await deps.adb(["-s", deps.serial, "shell", "dumpsys", "power"], { timeoutMs: QUERY_TIMEOUT_MS })
              .then((out) => /mWakefulness=Awake/.test(out.toString("utf8")))
              .catch(() => false);
            if (!lit) {
              throw new FlowStopped("ui-changed", "the phone's screen would not come on: check the cable, then run this again");
            }
            // Awake with no named window: MIUI reports mCurrentFocus=null for seconds after wake even when unlocked
            // and usable (measured: am start accepted, screen drawn). The launch below pulls the app to the front, and
            // the expect anchor after it is the real check — refuse only when that fails.
            before = null;
          }
          const alreadyThere = before?.focus.package === deps.app.package;
          // A phone left mid-flow (the previous run stopped on a search page) has to be walked back to the app's front
          // door. `am start` resumes the existing task, so it does not do that on its own; a back press does.
          if (step.reset) {
            const target = step.activity ?? ".ui.LauncherUI";
            for (let attempt = 0; attempt < 5; attempt += 1) {
              const read = await readFocus(port).catch(() => null);
              const pkg = read?.focus.package;
              const activity = read?.focus.activity;
              if (pkg === deps.app.package && activity && focusMatches(read.focus, target)) break;
              if (pkg && pkg !== deps.app.package) break;
              await deps.adb(["-s", deps.serial, "shell", "input", "keyevent", "KEYCODE_BACK"], { timeoutMs: QUERY_TIMEOUT_MS }).catch(() => undefined);
              await sleep(700);
              forgetFocus(port);
            }
          }
          if (!alreadyThere) {
            const args = ["-s", deps.serial, "shell", "am", "start", "-W"];
            if (step.reset) args.push("--activity-clear-top");
            if (step.intent) {
              args.push("-a", step.intent.action);
              if (step.intent.type) args.push("-t", step.intent.type);
              if (step.intent.data) args.push("-d", step.intent.data);
              if (step.intent.stream) args.push("--eu", "android.intent.extra.STREAM", step.intent.stream);
              if (step.intent.text) args.push("--es", "android.intent.extra.TEXT", interpolate(step.intent.text, values));
              args.push("-p", deps.app.package);
            } else {
              args.push("-n", `${deps.app.package}/${step.activity ?? ".ui.LauncherUI"}`);
            }
            await deps.adb(args, { timeoutMs: PLAY_TIMEOUT_MS });
            forgetFocus(port);
          }
          await natural.pause(alreadyThere ? "afterNavigation" : "afterLaunch");
          if (step.expect) {
            lastAnchor = await anchor(fillAnchor(step.expect, values), step.expect.timeoutMs ?? 4_000, "the app did not open on the recorded screen");
            report({ anchor: lastAnchor });
            continue;
          }
          report();
          continue;
        }
        case "key":
          if (!deps.dryRun) {
            await natural.pause("betweenSteps");
            const code = {
              back: "KEYCODE_BACK",
              home: "KEYCODE_HOME",
              recent: "KEYCODE_APP_SWITCH",
              enter: "KEYCODE_ENTER",
              space: "KEYCODE_SPACE",
              delete: "KEYCODE_DEL",
              tab: "KEYCODE_TAB",
            }[step.key];
            await deps.adb(["-s", deps.serial, "shell", "input", "keyevent", code], { timeoutMs: QUERY_TIMEOUT_MS });
            forgetFocus(port);
          }
          report();
          continue;
        case "tap": {
          // A named control is found on the screen in front of this phone, not taken from the number recorded on
          // another one: the crop it was learned from is what makes both phones agree.
          const recorded = step.at ? await locate(step.at) : ([step.x ?? 0, step.y ?? 0] as [number, number]);
          // A section title is the same picture whatever is underneath it, so a row inside the section is found by
          // pressing below the title. The contact row is never its own crop: the name in it changes with who was
          // searched for, which is why pressing the row directly matched one person and nobody else.
          const shifted: [number, number] = step.offset
            ? [recorded[0] + step.offset[0], recorded[1] + step.offset[1]]
            : recorded;
          const [x, y] = natural.pointAt(shifted);
          if (step.at) deps.sheets.record(deps.sheet, step.at, true);
          if (step.until) {
            lastAnchor = await anchor(fillAnchor(step.until, values), step.until.timeoutMs ?? 2_000, "the control was not ready");
          }
          if (!deps.dryRun) {
            await natural.pause(depth === 0 && index === commitIndex ? "beforeCommit" : "betweenSteps");
            await deps.play(deps.serial, [{ type: "tap", x, y, ...(step.holdMs ? { holdMs: step.holdMs } : {}) }]);
            forgetFocus(port);
            // A row the layout moved: the press is only worth reporting once the screen says it landed, so sweep down
            // a row at a time until it does. This is what makes a list whose pitch nobody can pin down usable.
            if (step.confirm) {
              const wanted = fillAnchor(step.confirm, values);
              const baseY = y;
              const stepPx = step.sweepPx ?? 20;
              let landed = await checkAnchor(wanted, port, state);
              // A row can sit above the recorded point as easily as below it — a banner that was there when it was
              // learned and is gone now moves it up — so the sweep alternates instead of only walking downhill.
              for (let tries = 0; !landed.ok && tries < (step.sweep ?? 0); tries += 1) {
                const distance = Math.floor(tries / 2) + 1;
                const offset = (tries % 2 === 0 ? -distance : distance) * stepPx;
                await sleep(400);
                await deps.play(deps.serial, [{ type: "tap", x, y: baseY + offset }]);
                forgetFocus(port);
                landed = await checkAnchor(wanted, port, state);
              }
              lastAnchor = landed;
              if (!landed.ok) throw new FlowStopped("ui-changed", `the control was not where it was recorded (${landed.got ?? "no change"})`);
            }
          }
          report(lastAnchor ? { anchor: lastAnchor } : {});
          continue;
        }
        case "tapNode": {
          const { xml } = await readNodes(port);
          if (!xml) throw new FlowStopped("ui-changed", "the phone returned no screen tree");
          const wanted = {
            ...step.match,
            ...(step.match.text !== undefined ? { text: interpolate(step.match.text, values) } : {}),
          };
          const node = findNode(parseNodes(xml), wanted);
          if (!node) {
            throw new FlowStopped("target-missing", `nothing on screen says ${wanted.text ?? wanted.desc ?? "that"}`);
          }
          const center = nodeCenter(node);
          if (!center) throw new FlowStopped("ui-changed", `"${node.text || node.desc}" has no bounds to press`);
          const [x, y] = natural.pointAt(center);
          if (!deps.dryRun) {
            await natural.pause("betweenSteps");
            await deps.play(deps.serial, [{ type: "tap", x, y }]);
            forgetFocus(port);
          }
          if (step.after) {
            lastAnchor = await anchor(fillAnchor(step.after, values), step.after.timeoutMs ?? 3_000, "that control did not open anything");
          }
          report(lastAnchor ? { anchor: lastAnchor } : {});
          continue;
        }
        case "collect": {
          const { xml } = await readNodes(port);
          if (!xml) throw new FlowStopped("ui-changed", "the phone returned no screen tree");
          const nodes = parseNodes(xml);
          const limit = step.limit ?? 20;
          const matched = step.match?.text === undefined
            ? nodes
            : nodes.filter((node) => sameText(node.text || node.desc, step.match!.text!, step.match!.contains === true));
          const lines = matched
            .map((node) => (node.text || node.desc).trim())
            .filter(Boolean)
            .slice(0, limit);
          const previous = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
          result = { ...previous, collected: [...(Array.isArray(previous.collected) ? previous.collected as string[] : []), ...lines] };
          report();
          continue;
        }
        case "when": {
          const matches = Object.entries(step.args).every(([name, wanted]) =>
            wanted === true ? Boolean(values[name]) : String(values[name] ?? "") === String(wanted),
          );
          await runSteps(matches ? step.run : (step.otherwise ?? []), values, depth + 1);
          continue;
        }
        case "screenshot": {
          const screen = await readScreen(port);
          if (step.save || deps.dryRun) evidence.screenshot = save("screen.png", screen.png);
          report();
          continue;
        }
        case "dump": {
          const nodes = await readNodes(port);
          if (step.save) evidence.dump = save("screen.xml", nodes.xml);
          report();
          continue;
        }
        case "notifications": {
          const { items } = await readNotifications(port, step.package);
          const limit = step.limit ?? 20;
          result = {
            source: "notification",
            chats: items.slice(0, limit).map((item) => ({
              conversation: item.title ?? item.package,
              messages: item.text ? [{ text: item.text }] : [],
            })),
          };
          report();
          continue;
        }
        case "push": {
          if (!deps.dryRun) await deps.adb(["push", step.file, step.to], { timeoutMs: 30_000 });
          report();
          continue;
        }
        case "rescan": {
          if (!deps.dryRun) {
            await deps.adb(
              ["-s", deps.serial, "shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE", "-d", `file://${step.path}`],
              { timeoutMs: QUERY_TIMEOUT_MS },
            );
          }
          report();
          continue;
        }
        case "swipe":
          if (!deps.dryRun) {
            await natural.pause("betweenSteps");
            await deps.play(deps.serial, [toPlay(step, values)]);
            forgetFocus(port);
          }
          report();
          continue;
        case "text": {
          if (!deps.dryRun) {
            await natural.pause("beforeText");
            const typed = interpolate(step.value, values);
            // Whatever delivers the characters, the field has to be the one they land in: press it, and clear what an
            // earlier run left there. This runs before the branch because `input text` needs a focused field exactly as
            // much as a broadcast does — without it a box kept its old query and every run "typed" into nothing.
            if (step.focus !== undefined) {
              // The field can already be focused by the step before this one, and focusing it changes what it looks
              // like — the placeholder goes away. A miss here therefore means "already there", not "wrong screen".
              const at = await locate(step.focus).catch(() => undefined);
              if (at) {
                await deps.play(deps.serial, [{ type: "tap", x: at[0], y: at[1] }]);
                await sleep(700);
                if (step.clear !== false) {
                  await deps.adb(["-s", deps.serial, "shell", "input", "keyevent", "KEYCODE_MOVE_END"], { timeoutMs: QUERY_TIMEOUT_MS });
                  for (let cut = 0; cut < 40; cut += 1) {
                    await deps.adb(["-s", deps.serial, "shell", "input", "keyevent", "KEYCODE_DEL"], { timeoutMs: QUERY_TIMEOUT_MS });
                  }
                  await sleep(300);
                }
              } else {
              }
            }
            if (step.as === "keys") {
              // `input text` hands the field the input method's own key stream; a search box that composes pinyin into a
              // candidate needs that, and takes no suggestion from the clipboard. Spaces are `input text`'s own escape,
              // since a bare one separates its arguments.
              await deps.adb(["-s", deps.serial, "shell", "input", "text", typed.replaceAll(" ", "%s")], { timeoutMs: PLAY_TIMEOUT_MS });
            } else if (PRINTABLE_ASCII.test(typed)) {
              await deps.adb(["-s", deps.serial, "shell", "input", "text", typed.replaceAll(" ", "%s")], { timeoutMs: PLAY_TIMEOUT_MS });
            } else if (await keyboardText(deps.adb, deps.serial, typed)) {
              // The call above is what delivered the characters; nothing more to do.
            } else {
              await deps.play(deps.serial, [{ type: "text", text: typed }]);
            }
            forgetFocus(port);
          }
          report();
          continue;
        }
        default:
          throw new FlowStopped("unknown", `unknown step: ${(step as { do: string }).do}`);
      }
    }
  };

  const finish = (ok: boolean, reason?: FlowReason, message?: string): FlowRunReport => {
    const ms = now() - started;
    const report: FlowRunReport = {
      id: flow.id,
      serial: deps.serial,
      ok,
      ms,
      steps,
      ...(reason ? { reason } : {}),
      ...(message ? { message } : {}),
      ...(result !== undefined ? { result } : {}),
      ...(Object.keys(evidence).length ? { evidence } : {}),
      ...(deps.dryRun ? { dryRun: true } : {}),
    };
    if (flow.evidence?.on === "always") {
      save("report.json", `${JSON.stringify(report, null, 2)}\n`);
    }
    return report;
  };

  try {
    if (flow.tier === "tx") throw new FlowStopped("tx-blocked", "transactions are never scripted");

    // Every run asks the same questions first: installed, and (on a dry run) whether the positions are learned. A dry run
    // takes no arguments: it types nothing, so a flow that needs a caption can still be checked.
    const installed = (await deps.adb(["-s", deps.serial, "shell", "pm", "list", "packages", deps.app.package], { timeoutMs: QUERY_TIMEOUT_MS }))
      .toString("utf8");
    if (!installed.includes(`package:${deps.app.package}`)) {
      throw new FlowStopped("not-installed", `${deps.app.package} is not installed on this phone`);
    }
    if (deps.dryRun) {
      const missing = flowPoints(flow).filter((name) => !deps.sheets.point(deps.sheet, name));
      if (missing.length) {
        return finish(false, "ui-changed", `dry run: these positions are still unlearned (${missing.join(" / ")})`);
      }
      // A dry run reports which controls this screen already shows and which belong to other screens of the flow: a
      // flow crosses screens by nature, so a picture that is not here yet is normal, not a fault. Only a control with
      // no picture and no position at all is a real stop, and the missing-positions check above already says that.
      const templated = flowPoints(flow).filter((name) => deps.sheets.point(deps.sheet, name)?.template);
      if (templated.length) {
        const screen = await readScreen(port).catch(() => null);
        const haystack = screen ? (() => { try { return decodePng(screen.png); } catch { return null; } })() : null;
        if (haystack) {
          const gray = toGray(haystack);
          for (const name of templated) {
            const point = deps.sheets.point(deps.sheet, name)!;
            try {
              const needle = toGray(decodePng(readFileSync(join(port.templatesDir ?? "", `${point.template}.png`))));
              deps.sheets.record(deps.sheet, name, Boolean(findTemplate(gray, needle, { step: 3, minScore: 0.8 })));
            } catch {
              // An unreadable crop says nothing about the control; the page check above is the authority.
            }
          }
        }
      }
      return finish(true);
    }
    // A real run needs its arguments before it needs the quota: a refused typo must not spend an allowance.
    const { values } = checkArgs(flow, rawArgs ?? {});
    if (deps.policy) {
      const decision = deps.policy.check(deps.policyKey ?? flow.id, flow.tier, flow.limits, deps.channelAgeMs === undefined ? {} : { channelAgeMs: deps.channelAgeMs });
      if (!decision.ok) return finish(false, decision.reason, decision.message);
      deps.policy.record(deps.policyKey ?? flow.id);
    }

    await runSteps(flow.steps, values, 0);
    return finish(true);
  } catch (error) {
    const stopped = error instanceof FlowStopped
      ? error
      : new FlowStopped("unknown", error instanceof Error ? error.message : String(error));
    if (!evidence.screenshot) {
      const screen = await readScreen(port).catch(() => null);
      if (screen) evidence.screenshot = save("screen.png", screen.png);
      const nodes = await readNodes(port).catch(() => null);
      if (nodes?.xml) evidence.dump = save("screen.xml", nodes.xml);
    }
    return finish(false, stopped.reason, stopped.message);
  }
}

/** The focus in front right now, for a panel that wants to say which screen a phone is on. */
export async function focusNow(adb: Adb, serial: string): Promise<string> {
  const { focus } = await readFocus({ adb, serial });
  return focus.activity ?? focus.raw;
}
