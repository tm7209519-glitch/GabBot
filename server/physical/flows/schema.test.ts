import { describe, expect, it } from "vitest";

import { flowArgs, flowPoints, parseFlow, parseMacros, parsePack } from "./schema.ts";

const SEND = `
id: wechat.send_message
title: 微信发消息
tier: social
args:
  to: {type: string, required: true, maxLength: 40, label: 联系人}
  note: {type: text, required: false, maxLength: 200}
steps:
  - {do: launch, activity: .ui.LauncherUI, expect: {focus: LauncherUI}}
  - {do: tap, at: home.search}
  - {do: when, args: {note: true}, run: [{do: text, value: "{{note}}"}]}
  - {do: tap, at: chat.send}
`;

describe("a flow file", () => {
  it("parses, keeps its app, and names the points it needs", () => {
    const flow = parseFlow(SEND, "wechat");
    expect(flow.id).toBe("wechat.send_message");
    expect(flow.app).toBe("wechat");
    expect(flow.tier).toBe("social");
    expect(flowPoints(flow)).toEqual(["chat.send", "home.search"]);
    expect(flowArgs(flow)).toEqual([
      { name: "to", kind: "string", required: true, label: "联系人", maxLength: 40 },
      { name: "note", kind: "text", required: false, maxLength: 200 },
    ]);
  });

  it("refuses a name from another app, a transaction, and a broken step", () => {
    expect(() => parseFlow(SEND.replace("wechat.send_message", "douyin.send_message"), "wechat")).toThrow(/must be named after its app/);
    expect(() => parseFlow(SEND.replace("tier: social", "tier: tx"), "wechat")).toThrow(/transaction/);
    expect(() => parseFlow(SEND.replace("{do: tap, at: chat.send}", "{do: tap, at: }"), "wechat")).toThrow(/flow:/);
  });

  it("refuses a branch inside a branch: one level is all a repair can follow", () => {
    const nested = SEND.replace(
      "{do: text, value: \"{{note}}\"}",
      "{do: when, args: {note: true}, run: [{do: tap, at: chat.send}]}",
    );
    expect(() => parseFlow(nested, "wechat")).toThrow();
  });
});

describe("a pack file", () => {
  const pack = `
id: wechat
name: 微信
package: com.tencent.mm
version: 0.1.0
schemaVersion: 1
requires: {engine: ">=0.4.0"}
loginAnchor: {focus: .ui.LauncherUI}
`;

  it("parses with its login anchor", () => {
    expect(parsePack(pack)).toMatchObject({ id: "wechat", package: "com.tencent.mm", schemaVersion: 1 });
  });

  it("refuses a schema this build does not know, so an old server never half-runs a new pack", () => {
    expect(() => parsePack(pack.replace("schemaVersion: 1", "schemaVersion: 9"))).toThrow(/newer OpenMausBot/);
  });

  it("refuses a package name that is not one", () => {
    expect(() => parsePack(pack.replace("com.tencent.mm", "../../etc/passwd"))).toThrow(/Android package/);
  });
});

describe("a pack's macros", () => {
  it("reads named step lists", () => {
    expect(parseMacros("open: [{do: wait, ms: 1}]\n")).toEqual({ open: [{ do: "wait", ms: 1 }] });
  });

  it("refuses a name a flow could not say", () => {
    expect(() => parseMacros("Not A Name: [{do: wait, ms: 1}]\n")).toThrow(/macros:/);
  });
});
