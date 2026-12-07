// 侧栏预览必须和真实对话的展示逻辑一致：工具步骤默认不显示，误当成用户消息的也不显示。
import { describe, expect, it } from "vitest";

import { peekLines, spokenRow } from "./conversation-peek";
import type { Message } from "@/state/store";

const text = (role: Message["role"], body: string): Message => ({ id: `${role}:${body}`, role, kind: "text", text: body }) as Message;
const tool = (name: string): Message => ({ id: `tool:${name}`, role: "bot", kind: "activity", tool: { name } }) as Message;

describe("what the conversation peek shows", () => {
  it("shows what the person said and what the bot answered", () => {
    const lines = peekLines([text("user", "打开百度"), text("bot", "好的，我在手机上操作")], false);
    expect(lines.map((line) => line.text)).toEqual(["打开百度", "好的，我在手机上操作"]);
  });

  it("keeps tool steps out, as the chat does while they are off", () => {
    const lines = peekLines([text("user", "跑一下"), tool("android_batch"), tool("android_read_screen"), text("bot", "跑完了")], false);
    expect(lines.map((line) => line.text)).toEqual(["跑一下", "跑完了"]);
  });

  it("never lists a tool name even when the person turned tool calls on", () => {
    // The peek draws plain lines, not chips: a tool name here would read as something the bot said.
    expect(spokenRow(tool("android_batch"), true)).toBe(false);
  });

  it("drops a bot row that is nothing but a leaked harness notice, as the chat does", () => {
    // The chat applies this guard to bot rows only; a person's own row is theirs whatever it says.
    const leaked = { id: "leak", role: "bot", kind: "text", text: "<SYSTEM_MESSAGE>background task finished</SYSTEM_MESSAGE>" } as Message;
    expect(spokenRow(leaked, false)).toBe(false);
    const said = text("user", "看一下 <SYSTEM_MESSAGE> 这段");
    expect(spokenRow(said, false)).toBe(true);
  });

  it("keeps the newest lines, newest last", () => {
    const many = Array.from({ length: 5 }, (_, index) => text("bot", `line ${index}`));
    expect(peekLines(many, false, 3).map((line) => line.text)).toEqual(["line 2", "line 3", "line 4"]);
  });

  it("clips a very long line instead of flooding the panel", () => {
    const long = text("bot", "字".repeat(900));
    const [line] = peekLines([long], false);
    expect(line?.text.length).toBe(400);
    expect(line?.text.endsWith("…")).toBe(true);
  });
});
