import { describe, expect, it } from "vitest";

import { keyboardText, PRINTABLE_ASCII } from "./keyboard.ts";

/** A phone whose answers depend on which command it is asked, so a test can say "installed" or "not installed". */
const phone = (answers: { packages?: string; base64?: string; plain?: string }) => {
  const calls: string[][] = [];
  const adb = async (args: string[]) => {
    calls.push(args);
    const line = args.join(" ");
    if (line.includes("pm list packages")) return Buffer.from(answers.packages ?? "");
    if (line.includes("ADB_INPUT_B64")) return Buffer.from(answers.base64 ?? "");
    if (line.includes("ADB_INPUT_TEXT")) return Buffer.from(answers.plain ?? "");
    return Buffer.alloc(0);
  };
  return { adb, calls };
};

const DONE = "Broadcast completed: result=0";

describe("typing text that `input text` cannot carry", () => {
  it("knows what the shell can already type", () => {
    expect(PRINTABLE_ASCII.test("honghonghuohuo")).toBe(true);
    expect(PRINTABLE_ASCII.test("红红火火")).toBe(false);
  });

  it("says nothing was typed on a phone whose input method takes no commands", async () => {
    const { adb, calls } = phone({ packages: "package:com.tencent.mm" });
    expect(await keyboardText(adb, "no-keyboard", "红红火火")).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("types the text through the keyboard that is installed, as base64", async () => {
    const encoded = Buffer.from("红红火火", "utf8").toString("base64");
    const { adb, calls } = phone({ packages: "package:com.android.adbkeyboard", base64: DONE });
    expect(await keyboardText(adb, "base64-keyboard", "红红火火")).toBe(true);
    expect(calls.at(-1)?.join(" ")).toContain(encoded);
  });

  it("falls back to the older keyboard that takes the string itself", async () => {
    const { adb, calls } = phone({ packages: "package:com.android.adbkeyboard", base64: "Error: no receiver", plain: DONE });
    expect(await keyboardText(adb, "older-keyboard", "红红火火")).toBe(true);
    expect(calls.at(-1)?.join(" ")).toContain("ADB_INPUT_TEXT");
  });
});
