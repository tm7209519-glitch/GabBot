import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runFlow, type FlowDeps } from "./engine.ts";
import { createNatural as makeNatural, type PauseKind } from "./natural.ts";
import { createPolicy } from "./policy.ts";
import { parseFlow } from "./schema.ts";
import { createSheets, sheetKeyFor } from "./sheets.ts";
import type { PlayStep } from "./port.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-flows-"));
  made.push(dir);
  return dir;
}

const FOCUS = (component: string) => `  mCurrentFocus=Window{1 u0 ${component}}\n`;

type PhoneOptions = {
  packages?: string;
  focus?: string[];
  dump?: string;
  notifications?: string;
  missingScreencap?: boolean;
};

/** adb as a script: `focus` walks a list so one run can see the screen change. */
function fakePhone(options: PhoneOptions = {}) {
  const calls: string[][] = [];
  let read = 0;
  const adb = async (args: string[]): Promise<Buffer> => {
    calls.push(args);
    const line = args.join(" ");
    if (line.includes("pm list packages")) return Buffer.from(`package:${options.packages ?? "com.tencent.mm"}\n`);
    if (line.includes("dumpsys notification")) return Buffer.from(options.notifications ?? "No result found.");
    if (line.includes("dumpsys window")) {
      const list = options.focus ?? ["com.tencent.mm/com.tencent.mm.ui.LauncherUI"];
      const component = list[Math.min(read++, list.length - 1)];
      return Buffer.from(FOCUS(component!));
    }
    if (line.includes("uiautomator dump")) {
      return Buffer.from(options.dump ?? '<?xml version="1.0"?><hierarchy><node text="张三"/></hierarchy>');
    }
    if (line.includes("screencap")) return options.missingScreencap ? Buffer.alloc(0) : Buffer.from("png");
    if (line.includes("exec-out")) return Buffer.from("png");
    return Buffer.alloc(0);
  };
  return { adb, calls };
}

const SEND = `
id: wechat.send_message
title: 微信发消息
tier: social
args:
  to: {type: string, required: true, label: 联系人}
  text: {type: text, required: true, label: 正文}
steps:
  - {do: launch, activity: .ui.LauncherUI, expect: {focus: LauncherUI, timeoutMs: 400}}
  - {do: tap, at: home.search}
  - {do: waitFor, anchor: {focus: FTSMainUI}, timeoutMs: 400}
  - {do: text, value: "{{to}}"}
  - {do: tap, at: search.first}
  - {do: expect, anchor: {focusChanged: true}, timeoutMs: 400}
`;

const LEARNED = { "home.search": [928, 132] as [number, number], "search.first": [540, 420] as [number, number] };
/** One read per screen, in the order the flow meets them: the port answers twice-in-a-row questions from its cache. */
const FOCUSES = [
  "com.tencent.mm/com.tencent.mm.ui.LauncherUI",
  "com.tencent.mm/com.tencent.mm.plugin.fts.ui.FTSMainUI",
  "com.tencent.mm/com.tencent.mm.plugin.chat.ui.ChattingUI",
  "com.tencent.mm/com.tencent.mm.ui.LauncherUI",
];

function rig(options: {
  flow?: string;
  phone?: PhoneOptions;
  points?: Record<string, [number, number]>;
  tier?: string;
} = {}) {
  const dir = workspace();
  const sheets = createSheets({ dir: join(dir, "sheets") });
  const key = sheetKeyFor({ app: "com.tencent.mm", appVersion: "8.0.80", model: "22122RK93C" });
  if (options.points !== LEARNED) sheets.learn(key, options.points ?? LEARNED);
  else sheets.learn(key, LEARNED);
  const phone = fakePhone(options.phone ?? { focus: FOCUSES });
  const plays: PlayStep[][] = [];
  const flow = parseFlow((options.flow ?? SEND).replace("tier: social", `tier: ${options.tier ?? "social"}`), "wechat");
  const deps: FlowDeps = {
    adb: phone.adb,
    serial: "MZR8QOEYWWGE9TNJ",
    sheets,
    sheet: key,
    app: { package: "com.tencent.mm", loginAnchor: { focus: ".ui.LauncherUI" } },
    play: async (_serial, steps) => {
      plays.push(steps);
    },
    dataDir: dir,
    sleep: async () => undefined,
    natural: makeNatural({ tier: "social", enabled: false }),
  };
  return { deps, plays, phone, sheets, key, flow, dir };
}

describe("running a unit operation", () => {
  it("plays the learned steps, batches what needs nothing between them, and lands where it should", async () => {
    const { deps, plays, flow } = rig();

    const report = await runFlow(flow, { to: "张三", text: "在吗" }, deps);

    expect(report.ok).toBe(true);
    expect(report.reason).toBeUndefined();
    // home.search on its own, then the search text and the result tap as one gesture train.
    expect(plays).toEqual([
      [{ type: "tap", x: 928, y: 132 }],
      [{ type: "text", text: "张三" }, { type: "tap", x: 540, y: 420 }],
    ]);
    expect(report.steps.map((step) => step.do)).toEqual(["launch", "tap", "waitFor", "text", "tap", "expect"]);
    expect(report.steps.every((step) => step.ms >= 0)).toBe(true);
  });

  it("refuses before touching the phone when an argument is missing", async () => {
    const { deps, plays, flow, phone } = rig();

    const report = await runFlow(flow, { text: "在吗" }, deps);

    expect(report.ok).toBe(false);
    expect(report.reason).toBe("arg-invalid");
    expect(plays).toEqual([]);
    expect(phone.calls.some((args) => args.includes("start"))).toBe(false);
  });

  it("says the app is missing instead of running a flow against nothing", async () => {
    const { deps, flow } = rig({ phone: { packages: "com.something.else" } });

    const report = await runFlow(flow, { to: "张三", text: "在吗" }, deps);

    expect(report).toMatchObject({ ok: false, reason: "not-installed" });
  });

  it("stops on a screen it does not recognise, and keeps a picture of it", async () => {
    const { deps, flow } = rig({
      phone: { focus: ["com.tencent.mm/com.tencent.mm.ui.LauncherUI", "com.miui.home/.launcher.Launcher"] },
    });

    const report = await runFlow(flow, { to: "张三", text: "在吗" }, deps);

    expect(report).toMatchObject({ ok: false, reason: "ui-changed" });
    expect(report.evidence?.screenshot).toBeTruthy();
  });

  it("will not guess a control nobody learned, and leaves the phone alone", async () => {
    const { deps, plays, flow } = rig({ points: { "home.search": [928, 132] } });

    const report = await runFlow(flow, { to: "张三", text: "在吗" }, deps);

    expect(report).toMatchObject({ ok: false, reason: "ui-changed" });
    expect(report.message).toMatch(/search\.first/);
    expect(plays).toEqual([[{ type: "tap", x: 928, y: 132 }]]);
  });

  it("checks the coordinates in a dry run and touches nothing", async () => {
    const { deps, plays, flow, phone } = rig({ points: { "home.search": [928, 132] } });

    const report = await runFlow(flow, { to: "张三", text: "在吗" }, { ...deps, dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.ok).toBe(false);
    expect(report.message).toMatch(/search\.first/);
    expect(plays).toEqual([]);
    expect(phone.calls.some((args) => args.includes("start"))).toBe(false);
  });

  it("checks a flow in a dry run without demanding the arguments a real run would need", async () => {
    const { deps, flow } = rig();

    const report = await runFlow(flow, {}, { ...deps, dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.ok).toBe(true);
    expect(report.reason).toBeUndefined();
  });

  it("counts against the hour and stops at the limit", async () => {
    const limitedFlow = parseFlow(SEND.replace("tier: social", "tier: social\nlimits: {perHour: 1}"), "wechat");
    const { deps, plays } = rig();
    const policy = createPolicy();
    const withPolicy = { ...deps, policy, policyKey: "flow:wechat.send_message" };

    expect((await runFlow(limitedFlow, { to: "张三", text: "1" }, withPolicy)).ok).toBe(true);

    const before = plays.length;
    const second = await runFlow(limitedFlow, { to: "张三", text: "2" }, withPolicy);

    expect(second).toMatchObject({ ok: false, reason: "rate-limited" });
    expect(plays.length).toBe(before);
  });

  it("records the hit so the ladder can demote a coordinate that keeps missing", async () => {
    const { deps, flow, sheets, key } = rig();

    await runFlow(flow, { to: "张三", text: "在吗" }, deps);

    expect(sheets.read(key).at["home.search"]?.hits).toBe(1);
    expect(sheets.read(key).at["search.first"]?.hits).toBe(1);
  });

  it("stops the moment the person takes the phone", async () => {
    const { deps, flow } = rig();
    const controller = new AbortController();
    controller.abort();

    const report = await runFlow(flow, { to: "张三", text: "在吗" }, { ...deps, signal: controller.signal });

    expect(report).toMatchObject({ ok: false, reason: "aborted-by-person" });
  });

  it("waits like a person between the moves, and lands a little off the recorded centre", async () => {
    const { deps, flow, plays } = rig();
    const kinds: PauseKind[] = [];

    const report = await runFlow(flow, { to: "张三", text: "在吗" }, {
      ...deps,
      natural: {
        pause: async (kind) => {
          kinds.push(kind);
        },
        pointAt: ([x, y]) => [x + 3, y - 2],
      },
    });

    expect(report.ok).toBe(true);
    // Already in WeChat, so the launch step only gives the screen the beat a person gives it; then the search page, the
    // gesture train that writes and taps the result, and the chat page each get theirs; the tap that sends is paused longest.
    expect(kinds).toEqual(["afterNavigation", "betweenSteps", "afterNavigation", "beforeCommit", "afterNavigation"]);
    expect(plays[0]).toEqual([{ type: "tap", x: 931, y: 130 }]);
  });

  it("waits longer when the app had to be opened first", async () => {
    const { deps, flow, phone } = rig({
      phone: {
        focus: [
          "com.miui.home/.launcher.Launcher",
          "com.tencent.mm/com.tencent.mm.ui.LauncherUI",
          "com.tencent.mm/com.tencent.mm.plugin.fts.ui.FTSMainUI",
          "com.tencent.mm/com.tencent.mm.plugin.chat.ui.ChattingUI",
        ],
      },
    });
    const kinds: PauseKind[] = [];

    const report = await runFlow(flow, { to: "张三", text: "在吗" }, {
      ...deps,
      natural: { pause: async (kind) => { kinds.push(kind); }, pointAt: ([x, y]) => [x, y] },
    });

    expect(report.ok).toBe(true);
    expect(kinds[0]).toBe("afterLaunch");
    expect(phone.calls.some((args) => args.includes("start"))).toBe(true);
  });

  it("presses a row by its text instead of a learned coordinate, then reads what is on it", async () => {
    const flow = parseFlow(
      [
        "id: wechat.read_unread_ui",
        "title: 微信读未读（界面）",
        "tier: social",
        "args: {who: {type: string, required: true}}",
        "steps:",
        "  - {do: launch, activity: .ui.LauncherUI, expect: {focus: LauncherUI, timeoutMs: 400}}",
        "  - {do: tapNode, match: {text: \"{{who}}\", contains: true}, after: {focusChanged: true, timeoutMs: 400}}",
        "  - {do: collect, all: true, limit: 3}",
      ].join("\n"),
      "wechat",
    );
    const { deps, plays } = rig({
      phone: {
        focus: [
          "com.tencent.mm/com.tencent.mm.ui.LauncherUI",
          "com.tencent.mm/com.tencent.mm.plugin.chat.ui.ChattingUI",
        ],
        dump: '<?xml version="1.0"?><hierarchy><node text="张三" bounds="[120,300][900,420]" class="" /><node text="在吗" bounds="[120,420][600,500]" class="" /></hierarchy>',
      },
    });

    const report = await runFlow(flow, { who: "张三" }, deps);

    expect(report.ok).toBe(true);
    // The centre of the row the dump gave, not a coordinate from the sheet.
    expect(plays[0]).toEqual([{ type: "tap", x: 510, y: 360 }]);
    expect(report.result).toEqual({ collected: ["张三", "在吗"] });
  });

  it("stops when the person it was told to read is not on screen", async () => {
    const flow = parseFlow(
      "id: wechat.read_unread_ui\ntitle: 微信读未读（界面）\ntier: social\nargs: {who: {type: string, required: true}}\nsteps:\n  - {do: tapNode, match: {text: \"{{who}}\"}}\n",
      "wechat",
    );
    const { deps, plays } = rig({
      phone: { dump: '<?xml version="1.0"?><hierarchy><node text="李四" bounds="[0,0][10,10]" class="" /></hierarchy>' },
    });

    const report = await runFlow(flow, { who: "张三" }, deps);

    expect(report).toMatchObject({ ok: false, reason: "target-missing" });
    expect(plays).toEqual([]);
  });

  it("reads unread chats from notifications without touching the screen", async () => {
    const flow = parseFlow(
      "id: wechat.read_unread\ntitle: 微信读未读\ntier: social\nsteps:\n  - {do: notifications, package: com.tencent.mm}\n",
      "wechat",
    );
    const { deps, plays } = rig({
      phone: {
        notifications: "  NotificationRecord{abc}\n    pkg=com.tencent.mm\n    android.title=String (张三)\n    android.text=String (在吗)\n",
      },
    });

    const report = await runFlow(flow, {}, deps);

    expect(report.ok).toBe(true);
    expect(report.result).toEqual({ source: "notification", chats: [{ conversation: "张三", messages: [{ text: "在吗" }] }] });
    expect(plays).toEqual([]);
  });
});
