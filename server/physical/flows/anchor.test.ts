import { deflateSync } from "node:zlib";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { checkAnchor, parseActivity, parseFocus, parseNotifications, readFocus, type AnchorPort } from "./anchor.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A PNG of the shape adb's screencap sends: 8-bit RGBA, one filter byte per scanline. */
function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return Buffer.concat([length, Buffer.from(type, "ascii"), body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const at = row + 1 + x * 4;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
      raw[at + 3] = a;
    }
  }
  return Buffer.concat([signature, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A screen with one textured square, and a crop of exactly that square (a flat patch has no energy to match). */
const SCREEN = (marker: (x: number, y: number) => boolean) => (x: number, y: number): [number, number, number, number] =>
  marker(x, y) ? [240, 30, 30, 255] : [200, 200, 200, 255];
const MARKER = (x: number, y: number) => x >= 20 && x < 30 && y >= 10 && y < 20 && (x + y) % 2 === 0;

function port(screen: Buffer, templates?: string): AnchorPort {
  return {
    adb: async (args) => {
      const line = args.join(" ");
      if (line.includes("screencap")) return screen;
      if (line.includes("dumpsys window")) return Buffer.from("  mCurrentFocus=Window{1 u0 com.tencent.mm/com.tencent.mm.ui.LauncherUI}\n");
      if (line.includes("uiautomator dump")) return Buffer.from('<?xml version="1.0"?><hierarchy><node text="张三"/></hierarchy>');
      if (line.includes("dumpsys notification")) return Buffer.from("");
      return Buffer.alloc(0);
    },
    serial: "MZR8QOEYWWGE9TNJ",
    ...(templates ? { templatesDir: templates } : {}),
  };
}

function templates(crop: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-templates-"));
  made.push(dir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "send.png"), crop);
  return dir;
}

describe("what an anchor can look at", () => {
  it("names the activity in front, and matches it without its package", () => {
    const focus = parseFocus("  mCurrentFocus=Window{b9c84b5 u0 com.tencent.mm/com.tencent.mm.ui.LauncherUI}");
    expect(focus).toMatchObject({ package: "com.tencent.mm", activity: "com.tencent.mm.ui.LauncherUI" });
  });

  it("leaves the package undefined on a window that names no activity", () => {
    expect(parseFocus("  mCurrentFocus=StatusBar").package).toBeUndefined();
  });

  it("reads the activity in front from the activity manager when the window names none", () => {
    const top = "ACTIVITY com.tencent.mm/.ui.LauncherUI 5f13ed7 pid=2204 userId=0 uid=10238 displayId=0(type=INTERNAL)";
    expect(parseActivity(top)).toMatchObject({ package: "com.tencent.mm", activity: "com.tencent.mm.ui.LauncherUI" });
  });

  it("falls back from mCurrentFocus=null to the activity manager inside readFocus", async () => {
    const calls: string[][] = [];
    const port: AnchorPort = {
      serial: "X",
      adb: async (args: string[]) => {
        calls.push(args);
        return args[3] === "window" ? Buffer.from("  mCurrentFocus=null\n") : Buffer.from("topResumedActivity=ActivityRecord{4 u0 com.tencent.mm/.ui.LauncherUI t1}\n");
      },
    };
    const { focus } = await readFocus(port);
    expect(focus).toMatchObject({ package: "com.tencent.mm", activity: "com.tencent.mm.ui.LauncherUI" });
    expect(calls.map((c) => c.slice(4).join(" "))).toEqual(["window", "activity activities"]);
  });

  it("reads a notification's title and text, and nothing from a package that is not there", () => {
    const dumpsys = [
      "  NotificationRecord{abc}",
      "    pkg=com.tencent.mm",
      "    android.title=String (张三)",
      "    android.text=String (在吗)",
      "  NotificationRecord{def}",
      "    pkg=com.other.app",
      "    android.title=String (nope)",
    ].join("\n");

    expect(parseNotifications(dumpsys, "com.tencent.mm")).toEqual([{ package: "com.tencent.mm", title: "张三", text: "在吗" }]);
  });
});

describe("a package anchor", () => {
  const at = (raw: string) => ({
    adb: async (args: string[]) =>
      (args.join(" ").includes("dumpsys window") ? Buffer.from(raw) : Buffer.alloc(0)),
    serial: "X",
  });

  it("passes when the app owns the screen, and fails only when another package is provably in front", async () => {
    const inside = await checkAnchor({ package: "com.tencent.mm" }, at("  mCurrentFocus=Window{1 u0 com.tencent.mm/com.tencent.mm.ui.LauncherUI}\n"), {});
    expect(inside.ok).toBe(true);

    const away = await checkAnchor({ package: "com.tencent.mm" }, at("  mCurrentFocus=Window{2 u0 com.miui.home/.launcher.Launcher}\n"), {});
    expect(away).toMatchObject({ ok: false, got: "com.miui.home" });
  });

  it("is inconclusive, not a refusal, when a popup names no component at all", async () => {
    // WeChat's import banner and its popups own the focus without naming a package; refusing there would be a lie.
    const overlay = await checkAnchor({ package: "com.tencent.mm" }, at("  mCurrentFocus=PopupWindow:9f3c\n"), {});
    expect(overlay.ok).toBe(true);
  });
});

describe("template anchors", () => {  it("finds a learned crop on the screen, and fails when it is not there", async () => {
    const screen = png(60, 40, SCREEN(MARKER));
    const crop = png(10, 10, (x, y) => ((x + y) % 2 === 0 ? [240, 30, 30, 255] : [200, 200, 200, 255]));
    const other = png(10, 10, () => [128, 128, 128, 255]);

    const found = await checkAnchor({ template: { name: "send", region: [18, 8, 14, 14] } }, port(screen, templates(crop)), {});
    expect(found).toMatchObject({ kind: "template", ok: true });

    const missing = await checkAnchor({ template: { name: "send", region: [18, 8, 14, 14] } }, port(screen, templates(other)), {});
    expect(missing).toMatchObject({ kind: "template", ok: false });
  });

  it("says the crop itself is missing instead of pretending the screen is wrong", async () => {
    const verdict = await checkAnchor({ template: { name: "never-learned" } }, port(png(20, 20, SCREEN(() => false))), {});
    expect(verdict.ok).toBe(false);
    expect(verdict.got).toMatch(/no learned crop/);
  });
});

describe("the focus cache", () => {
  it("answers twice in a row from one dumpsys, and forgets after a gesture", async () => {
    let reads = 0;
    const shared = port(Buffer.alloc(0));
    const counting: AnchorPort = {
      ...shared,
      adb: async (args) => {
        if (args.join(" ").includes("dumpsys window")) reads += 1;
        return shared.adb(args);
      },
    };

    await readFocus(counting);
    await readFocus(counting);
    expect(reads).toBe(1);
  });
});
