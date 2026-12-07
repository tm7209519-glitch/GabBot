import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { checkFlows, summarise, type FlowHealth } from "./health.ts";
import { defineOperation, type Operation } from "../operations/types.ts";
import { createSheets, sheetKeyFor } from "./sheets.ts";
import { OPERATIONS } from "../operations/index.ts";
import { flowPoints } from "./schema.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SEND = defineOperation({
  id: "wechat.send_message",
  title: "微信发消息",
  app: "wechat",
  tier: "social",
  steps: [{ do: "tap", at: "home.search" }, { do: "tap", at: "chat.send" }],
});

const DM = defineOperation({
  id: "douyin.dm",
  title: "抖音私信",
  app: "douyin",
  tier: "social",
  steps: [{ do: "tap", at: "chat.send" }],
});

const OPS: Operation[] = [SEND, DM];

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "omb-health-"));
  made.push(dir);
  const sheets = createSheets({ dir: join(dir, "sheets") });
  return { dir, sheets, sheet: sheetKeyFor({ app: "com.tencent.mm" }), other: sheetKeyFor({ app: "com.ss.android.ugc.aweme" }) };
}

describe("what the record says", () => {
  it("names the controls this phone still has to learn, per app", () => {
    const { sheets, sheet, other } = workspace();
    sheets.learn(sheet, { "home.search": [1, 2] });
    sheets.learn(other, { "chat.send": [3, 4] });

    const health: FlowHealth[] = summarise(OPS, sheets, (app) =>
      app === "com.tencent.mm" ? sheet : other,
    );
    const send = health.find((one) => one.id === "wechat.send_message")!;
    expect(send.known).toEqual(["home.search"]);
    expect(send.missing).toEqual(["chat.send"]);
    const dm = health.find((one) => one.id === "douyin.dm")!;
    expect(dm.known).toEqual(["chat.send"]);
    expect(dm.missing).toEqual([]);
  });

  it("reports the last run's verdict rather than inventing one", () => {
    const { sheets, sheet, other } = workspace();
    sheets.recordRun(sheet, "wechat.send_message", { ok: true, ms: 900 });
    sheets.recordRun(other, "douyin.dm", { ok: false, ms: 1_400, reason: "ui-changed" });
    const health = summarise(OPS, sheets, (app) => (app === "com.tencent.mm" ? sheet : other));
    const send = health.find((one) => one.id === "wechat.send_message")!;
    expect(send.runs).toBe(1);
    expect(send.last?.ok).toBe(true);
    const dm = health.find((one) => one.id === "douyin.dm")!;
    expect(dm.last?.reason).toBe("ui-changed");
  });
});

describe("the dry-run check", () => {
  it("checks only the ids a caller names", async () => {
    const { sheets, sheet } = workspace();
    const checks = await checkFlows(["wechat.send_message"], async () => ({
      adb: async () => Buffer.alloc(0),
      serial: "S",
      sheets,
      sheet,
      app: { package: "com.tencent.mm" },
      play: async () => undefined,
      dataDir: "/tmp/omb-health-run",
      dryRun: true,
    }));
    expect(checks.map((one) => one.id)).toEqual(["wechat.send_message"]);
  });

  it("names the missing pictures when a control was never learned", async () => {
    const { sheets, sheet } = workspace();
    const checks = await checkFlows(["wechat.send_message"], async () => ({
      adb: async () => Buffer.alloc(0),
      serial: "S",
      sheets,
      sheet,
      app: { package: "com.tencent.mm" },
      play: async () => undefined,
      dataDir: "/tmp/omb-health-run",
      dryRun: true,
    }));
    // checkFlows reads the module's own list, so the expectation comes from the same operation it checked.
    const real = OPERATIONS.find((one) => one.id === "wechat.send_message")!;
    expect(checks[0]?.missing).toEqual(flowPoints(real as never));
  });
});
