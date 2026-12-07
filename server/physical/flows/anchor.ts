// Reading the phone cheaply enough to check every step.
//
// The ladder already lives in `server/physical/detect/ladder.ts`: recorded coordinates first, a template match next,
// a model last. This module is the cheap end of it — one `dumpsys window` for "which screen is this" (about 190 ms),
// one `uiautomator dump` only when the question is about text (about 2.3 s), one screenshot when the question is about
// looks. Nothing here decides anything; the engine does, and it pays for the level it asked for.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { FlowAnchorReport } from "../../../shared/phone-flows.ts";
import { decodePng } from "../detect/png.ts";
import { findTemplate, toGray } from "../detect/template.ts";
import type { Anchor } from "./schema.ts";

type Adb = (args: string[], options?: { timeoutMs?: number }) => Promise<Buffer>;

const WINDOW_TIMEOUT_MS = 4_000;
const DUMP_TIMEOUT_MS = 12_000;
const CAPTURE_TIMEOUT_MS = 8_000;
const NOTIFICATIONS_TIMEOUT_MS = 6_000;

/** The activity in front, as adb names it: a package and the class inside it. */
export type Focus = { package?: string; activity?: string; raw: string };

const FOCUS_LINE = /\bm(?:CurrentFocus|FocusedApp)=(\S+)/;

/**
 * `mCurrentFocus=Window{b9c84b5 u0 com.tencent.mm/com.tencent.mm.ui.LauncherUI}` names the activity; a window without
 * a component (`StatusBar`) names none, so the package stays undefined rather than being read off the phone's UI.
 */
export function parseFocus(dumpsys: string): Focus {
  const window = /mCurrentFocus=(.+)/.exec(dumpsys)?.[1]?.trim();
  const component = /([a-zA-Z][\w.]*)\/([\w.$]+)/.exec(window ?? "") ?? /([a-zA-Z][\w.]*)\/([\w.$]+)/.exec(FOCUS_LINE.exec(dumpsys)?.[1] ?? "");
  if (!component) return { raw: window ?? "" };
  const [, packageName, activity] = component;
  return {
    package: packageName,
    activity: activity!.startsWith(".") ? `${packageName}${activity}` : activity,
    raw: window ?? "",
  };
}

/** A focus matches when the recorded activity is this one, whatever the package prefix adb printed. */
export function focusMatches(focus: Focus, needle: string): boolean {
  if (!focus.activity) return false;
  const wanted = needle.startsWith(".") ? needle : needle.includes(".") ? `.${needle.split(".").slice(1).join(".")}` : needle;
  return focus.activity === needle || focus.activity.endsWith(wanted) || focus.activity.endsWith(`.${needle}`);
}

/** The activity in front, read off the activity manager's stack: fixes a window that reports mCurrentFocus=null. */
export function parseActivity(dumpsys: string): Focus {
  // `dumpsys activity top` lists every task's own activity, and a task left behind by another app prints first; only
  // the resumed one is what the person is looking at. `topResumedActivity` appears once the stack has settled.
  const resumed = /\btopResumedActivity=ActivityRecord\{\S+\s+\S+\s+([a-zA-Z][\w.]*)\/([\w.$]+)/.exec(dumpsys)
    ?? /\bResumedActivity: ActivityRecord\{\S+\s+\S+\s+([a-zA-Z][\w.]*)\/([\w.$]+)/.exec(dumpsys);
  if (resumed) {
    const [, packageName, activity] = resumed;
    return {
      package: packageName,
      activity: activity!.startsWith(".") ? `${packageName}${activity}` : activity,
      raw: `${packageName}/${activity}`,
    };
  }
  // `dumpsys activity top` leads with `ACTIVITY com.tencent.mm/.ui.LauncherUI <hash> pid=…` for the task it prints first.
  const line = /ACTIVITY\s+([a-zA-Z][\w.]*)\/([\w.$]+)/.exec(dumpsys);
  if (!line) return { raw: dumpsys.trim().split(/\r?\n/)[0] ?? "" };
  const [, packageName, activity] = line;
  return {
    package: packageName,
    activity: activity!.startsWith(".") ? `${packageName}${activity}` : activity,
    raw: `${packageName}/${activity}`,
  };
}

export type AnchorPort = {
  adb: Adb;
  serial: string;
  now?: () => number;
  /** How long a focus read answers for. A flow asks the same question twice in a row right after launching. */
  focusCacheMs?: number;
  /** Where the learned crops live: `<templatesDir>/<anchor.template.name>.png`. */
  templatesDir?: string;
};

export type AnchorState = { lastFocus?: string };

const at = (port: AnchorPort) => (port.now ?? Date.now)();
const focusCache = new WeakMap<AnchorPort, { focus: Focus; at: number }>();

/** A gesture or a launch makes a remembered focus a guess: the next question has to go to the phone again. */
export function forgetFocus(port: AnchorPort): void {
  focusCache.delete(port);
}

export async function readFocus(port: AnchorPort): Promise<{ focus: Focus; ms: number }> {
  const started = at(port);
  const kept = focusCache.get(port);
  const maxAge = port.focusCacheMs ?? 150;
  if (kept && started - kept.at <= maxAge) return { focus: kept.focus, ms: 0 };
  const out = await port.adb(["-s", port.serial, "shell", "dumpsys", "window"], { timeoutMs: WINDOW_TIMEOUT_MS });
  let focus = parseFocus(out.toString("utf8"));
  // Some MIUI windows — WeChat's search page, and any app the moment after waking — report mCurrentFocus=null while the
  // activity manager plainly has the app on top. Reading null as "not open" refused real runs, so ask the stack.
  if (!focus.activity) {
    // `dumpsys activity activities` names the resumed activity; `activity top` prints every task's own activity first,
    // which can be a task another app left behind.
    const top = await port.adb(["-s", port.serial, "shell", "dumpsys", "activity", "activities"], { timeoutMs: WINDOW_TIMEOUT_MS }).catch(() => Buffer.alloc(0));
    const activity = parseActivity(top.toString("utf8"));
    if (activity.activity) focus = activity;
  }
  focusCache.set(port, { focus, at: started });
  return { focus, ms: at(port) - started };
}

/** The screen's nodes, decoded far enough to look for a word: entities in, text out. */
export async function readNodes(port: AnchorPort): Promise<{ xml: string; ms: number }> {
  const started = at(port);
  const out = await port.adb(
    ["-s", port.serial, "shell", "uiautomator dump /dev/tty"],
    { timeoutMs: DUMP_TIMEOUT_MS },
  );
  const xml = out.toString("utf8");
  return { xml: xml.includes("<?xml") ? xml : "", ms: at(port) - started };
}

export async function readScreen(port: AnchorPort): Promise<{ png: Buffer; ms: number }> {
  const started = at(port);
  const png = await port.adb(["-s", port.serial, "exec-out", "screencap", "-p"], { timeoutMs: CAPTURE_TIMEOUT_MS });
  return { png, ms: at(port) - started };
}

export type NotificationDigest = {
  package: string;
  title?: string;
  text?: string;
  at?: string;
};

const decodeEntities = (value: string) =>
  value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/** Whether the dumped screen carries this text or accessibility label. Case-insensitive, entities decoded. */
export function nodesHaveText(xml: string, needle: string): boolean {
  if (!xml) return false;
  const wanted = needle.toLowerCase();
  const decoded = decodeEntities(xml).toLowerCase();
  return decoded.includes(wanted);
}

/**
 * Unread chats without opening the app.
 *
 * `dumpsys notification --noredact` prints one record per notification. The fields below are the ones Android 14
 * keeps for every record; a phone whose owner muted the app simply answers with nothing, which is why the caller
 * treats an empty answer as "nothing here" rather than as a failure.
 */
export async function readNotifications(port: AnchorPort, packageName: string): Promise<{ items: NotificationDigest[]; ms: number }> {
  const started = at(port);
  const out = await port.adb(["-s", port.serial, "shell", "dumpsys", "notification", "--noredact"], {
    timeoutMs: NOTIFICATIONS_TIMEOUT_MS,
  });
  return { items: parseNotifications(out.toString("utf8"), packageName), ms: at(port) - started };
}

export function parseNotifications(dumpsys: string, packageName: string): NotificationDigest[] {
  const items: NotificationDigest[] = [];
  const wanted = `pkg=${packageName}`;
  const lines = dumpsys.split(/\r?\n/);
  let current: NotificationDigest | undefined;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("NotificationRecord{")) {
      current = undefined;
      continue;
    }
    if (trimmed === wanted || trimmed.startsWith(`${wanted} `) || trimmed.startsWith(`${wanted},`)) {
      current = { package: packageName };
      items.push(current);
      continue;
    }
    if (!current) continue;
    const field = /^(android\.(?:title|text|subText))=(.*)$/.exec(trimmed);
    if (!field) continue;
    const value = field[2]!.replace(/^String \((.*)\)$/, "$1").trim();
    if (!value) continue;
    if (field[1] === "android.title" && current.title === undefined) current.title = value;
    if (field[1] === "android.text" && current.text === undefined) current.text = value;
  }
  return items;
}

/**
 * One anchor, answered at the cheapest level that can answer it.
 *
 * `focusChanged` needs the focus the previous anchor saw, so the engine hands its own state in: the whole point is
 * that the phone changed screens, and a remembered string is cheaper than a screenshot.
 */
export async function checkAnchor(
  anchor: Anchor,
  port: AnchorPort,
  state: AnchorState,
): Promise<FlowAnchorReport> {
  const started = at(port);
  const done = (kind: string, ok: boolean, got?: string): FlowAnchorReport => ({
    kind,
    ok,
    ms: at(port) - started,
    ...(got !== undefined ? { got } : {}),
  });

  if (anchor.text !== undefined) {
    const { xml } = await readNodes(port);
    if (!xml) return done("text", false, "the phone returned no screen tree");
    const ok = nodesHaveText(xml, anchor.text);
    return done("text", ok, ok ? anchor.text : `no "${anchor.text}" on screen`);
  }

  if (anchor.notification) {
    const { items } = await readNotifications(port, anchor.notification.package);
    const min = anchor.notification.min ?? 1;
    return done("notification", items.length >= min, `${items.length} notification(s)`);
  }

  if (anchor.template) {
    const crop = join(port.templatesDir ?? "", `${anchor.template.name}.png`);
    let needle;
    try {
      needle = decodePng(readFileSync(crop));
    } catch {
      return done("template", false, `no learned crop at ${anchor.template.name}`);
    }
    const screen = await readScreen(port);
    let haystack;
    try {
      haystack = decodePng(screen.png);
    } catch {
      return done("template", false, "the phone's screenshot is not a PNG this build can read");
    }
    const match = findTemplate(toGray(haystack), toGray(needle), {
      // A declared region is small enough to check every pixel; the whole screen is not, so it is sampled coarsely.
      step: anchor.template.region ? 1 : 3,
      minScore: anchor.template.minScore ?? 0.82,
      ...(anchor.template.region
        ? { region: { x: anchor.template.region[0], y: anchor.template.region[1], w: anchor.template.region[2], h: anchor.template.region[3] } }
        : {}),
    });
    return done("template", Boolean(match), match ? `matched at ${match.x},${match.y} (${match.score.toFixed(2)})` : "not on screen");
  }

  if (anchor.focus !== undefined || anchor.focusChanged === true || anchor.package !== undefined) {
    const { focus } = await readFocus(port);
    const now = focus.activity ?? "";
    if (anchor.focus !== undefined && !focusMatches(focus, anchor.focus)) {
      return done("focus", false, now || focus.raw || "no window in front");
    }
    if (anchor.package !== undefined) {
      // Only a window that names another package proves the app is gone. A popup, a dialog or the import banner names no
      // component at all, and reading that as "not signed in" refuses a run on a phone that is plainly in the app.
      if (focus.package === undefined) return done("focus", true, "no window names a package");
      if (focus.package !== anchor.package) return done("focus", false, focus.package);
    }
    if (anchor.focusChanged === true && state.lastFocus !== undefined && now === state.lastFocus) {
      return done("focus-changed", false, now || "unchanged");
    }
    // Some MIUI windows (WeChat's search page) report mCurrentFocus=null while plainly being the screen. That is
    // inconclusive, not a refusal: the caller decides whether a changed screen needs a named one.
    if (now) state.lastFocus = now;
    return done("focus", true, now);
  }

  // An anchor with nothing in it cannot be false; the authoring check refuses those files instead.
  return done("none", true);
}
