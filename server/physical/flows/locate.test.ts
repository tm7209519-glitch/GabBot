import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { Rgba } from "../detect/png.ts";
import { toGray } from "../detect/template.ts";
import { choosePoint, locate, panelOfSheet, scaleGray } from "./locate.ts";
import { encodePng } from "./png-encode.ts";
import { createSheets } from "./sheets.ts";

const made: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-locate-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A picture with one pattern the plain background around it cannot be confused with. */
function picture(width: number, height: number, patch: [number, number, number]): Rgba {
  const [left, top, side] = patch;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const index = (y * width + x) * 4;
    data[index] = 235;
    data[index + 1] = 235;
    data[index + 2] = 235;
    data[index + 3] = 255;
  }
  for (let y = top; y < top + side; y += 1) for (let x = left; x < left + side; x += 1) {
    const index = (y * width + x) * 4;
    const ink = (x - left) % 3 === 0 ? 15 : (y - top) % 4 === 0 ? 40 : 130;
    data[index] = ink;
    data[index + 1] = ink;
    data[index + 2] = ink;
    data[index + 3] = 255;
  }
  return { width, height, data };
}

function slice(image: Rgba, left: number, top: number, side: number): Rgba {
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) {
    const from = ((top + y) * image.width + left + x) * 4;
    const to = (y * side + x) * 4;
    for (let channel = 0; channel < 4; channel += 1) data[to + channel] = image.data[from + channel] ?? 0;
  }
  return { width: side, height: side, data };
}

describe("where a learned control is on this phone", () => {
  it("reads a bucket's panel size out of its key", () => {
    expect(panelOfSheet("com.tencent.mm@8.0.80|22122RK93C|1080x2400|420|zh-CN")).toEqual([1080, 2400]);
    expect(panelOfSheet("com.tencent.mm@8.0.80|phone|unknown|auto|default")).toBeUndefined();
  });

  it("scales a crop to another width, which is what lets one phone's lesson run on the next", () => {
    const crop = { width: 100, height: 40, data: new Uint8Array(100 * 40).fill(7) };
    expect([scaleGray(crop, 1.5).width, scaleGray(crop, 1.5).height]).toEqual([150, 60]);
    expect([scaleGray(crop, 0.5).width, scaleGray(crop, 0.5).height]).toEqual([50, 20]);
  });

  it("uses this phone's own bucket, and stands in another phone's when this one never learned the control", () => {
    const sheets = createSheets({ dir: tempDir(), now: () => 0 });
    sheets.learn("com.tencent.mm@8.0.80|other|1440x3200|560|zh-CN", { control: [700, 700] }, { control: "other/control" });
    sheets.learn("com.tencent.mm@8.0.80|this|1080x2400|420|zh-CN", { control: [520, 520] });
    expect(choosePoint(sheets, "com.tencent.mm", "control", "8.0.80", "com.tencent.mm@8.0.80|this|1080x2400|420|zh-CN")).toMatchObject({ point: [520, 520] });
    expect(choosePoint(sheets, "com.other.app", "control")).toBeUndefined();

    const fresh = createSheets({ dir: tempDir(), now: () => 0 });
    fresh.learn("com.tencent.mm@8.0.80|other|1440x3200|560|zh-CN", { control: [700, 700] }, { control: "other/control" });
    expect(choosePoint(fresh, "com.tencent.mm", "control", "8.0.80")).toMatchObject({ point: [700, 700], template: "other/control" });
  });

  it("finds a crop on a screen of the panel size it was taken on", () => {
    const dir = tempDir();
    const original = picture(360, 800, [150, 300, 40]);
    writeFileSync(join(dir, "control.png"), encodePng(slice(original, 150, 300, 40)));
    const learned = { point: [170, 320] as [number, number], sheet: "app@1|phone|360x800|420|zh-CN", template: "control", hits: 5 };
    const found = locate({ learned, screen: toGray(original), templatesDir: dir, step: 1 });
    expect(found?.how).toBe("template");
    expect(Math.abs((found?.point[0] ?? 0) - 170)).toBeLessThan(4);
    expect(Math.abs((found?.point[1] ?? 0) - 320)).toBeLessThan(4);
  });

  it("answers with the position scaled by the two panels when the screen is another size", () => {
    // A resampled picture scores like a look-alike row, so another panel gets the recorded position scaled instead.
    const dir = tempDir();
    const learned = { point: [170, 320] as [number, number], sheet: "app@1|phone|360x800|420|zh-CN", template: "control", hits: 5 };
    const found = locate({ learned, screen: { width: 240, height: 533, data: new Uint8Array(0) }, templatesDir: dir });
    expect(found?.how).toBe("learned");
    expect(found?.point).toEqual([113, 213]);
  });
  it("reports nothing rather than the old number when the crop is not on screen", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "control.png"), encodePng(picture(40, 40, [0, 0, 20])));
    const learned = { point: [100, 100] as [number, number], sheet: "app@1|phone|360x800|420|zh-CN", template: "control", hits: 0 };
    // A screen with none of that pattern on it: the crop must not be "found" anywhere here.
    const blank = { width: 360, height: 800, data: new Uint8Array(360 * 800 * 4).fill(255) };
    expect(locate({ learned, screen: toGray(blank), templatesDir: dir, step: 1 })).toBeUndefined();
  });

  it("stands in the recorded number when no crop was ever taken", () => {
    const learned = { point: [10, 20] as [number, number], sheet: "app@1|phone|1080x2400|420|zh-CN", hits: 1 };
    const screen = { width: 1080, height: 2400, data: new Uint8Array(0) };
    expect(locate({ learned, screen, templatesDir: tempDir() })).toEqual({ point: [10, 20], how: "learned" });
  });
});
