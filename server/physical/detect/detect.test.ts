import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { chooseLevel } from "./ladder.ts";
import { decodePng, PngError } from "./png.ts";
import { crop, findTemplate, toGray } from "./template.ts";

/** A PNG of the shape adb's screencap sends: 8-bit, colour type 6, one filter byte per scanline. */
function png(width: number, height: number, rgba: number[], filter = 0): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    // The decoder reads lengths, not checksums: the bytes came from adb, not from a network.
    return Buffer.concat([length, Buffer.from(type, "ascii"), body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = filter;
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      const to = y * (1 + width * 4) + 1 + x * 4;
      for (let channel = 0; channel < 4; channel++) raw[to + channel] = rgba[from + channel]!;
    }
  }
  return Buffer.concat([signature, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

describe("decodePng", () => {
  it("reads the pixels of a screenshot", () => {
    const image = decodePng(png(2, 2, [
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 10, 20, 30, 255,
    ]));

    expect([image.width, image.height]).toEqual([2, 2]);
    expect([...image.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...image.data.subarray(4, 8)]).toEqual([0, 255, 0, 255]);
    expect([...image.data.subarray(12, 16)]).toEqual([10, 20, 30, 255]);
  });

  it("undoes the scanline filter a real encoder uses", () => {
    // Filter 1 (Sub): each byte is stored as its difference from the one before it, so the second pixel of a row
    // arrives as (150-100, 0, 0, 255-255).
    const image = decodePng(png(2, 1, [100, 0, 0, 255, 50, 0, 0, 0], 1));
    expect([...image.data.subarray(0, 4)]).toEqual([100, 0, 0, 255]);
    expect([...image.data.subarray(4, 8)]).toEqual([150, 0, 0, 255]);
  });

  it("says what it cannot read instead of guessing", () => {
    expect(() => decodePng(Buffer.from("not a png at all"))).toThrow(PngError);
    const sixteenBit = png(1, 1, [0, 0, 0, 255]);
    sixteenBit[24] = 16;
    expect(() => decodePng(sixteenBit)).toThrow(/8-bit/);
  });
});

describe("findTemplate", () => {
  const haystack = (() => {
    const width = 24;
    const height = 24;
    const data = new Uint8Array(width * height).fill(40);
    // A control at (9, 11): a 4x4 patch with its own texture, which is what a correlation can follow.
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) data[(11 + y) * width + (9 + x)] = 120 + ((x * 20 + y * 10) % 120);
    return { width, height, data };
  })();

  it("finds where a control sits, even when the screen is brighter or darker", () => {
    const needle = crop(haystack, 9, 11, 4, 4);
    const found = findTemplate(haystack, needle);

    expect(found).not.toBeNull();
    expect([found!.x, found!.y]).toEqual([9, 11]);
    expect(found!.score).toBeGreaterThan(0.99);

    const brighter = { ...haystack, data: haystack.data.map((value) => Math.min(255, value + 20)) };
    expect(findTemplate(brighter, needle)?.x).toBe(9);
  });

  it("says nothing when the control is not on this screen", () => {
    const elsewhere = crop(haystack, 0, 0, 4, 4);
    expect(findTemplate(haystack, elsewhere, { minScore: 0.9 })).toBeNull();
  });

  it("refuses a flat template, which no correlation can place", () => {
    const flat = { width: 4, height: 4, data: new Uint8Array(16).fill(128) };
    expect(findTemplate(haystack, flat)).toBeNull();
  });

  it("looks only where it was told to, so one screen can hold two of the same control", () => {
    const needle = crop(haystack, 9, 11, 4, 4);
    expect(findTemplate(haystack, needle, { region: { x: 0, y: 0, w: 8, h: 8 } })).toBeNull();
  });

  it("turns a screenshot into the grey it correlates", () => {
    const grey = toGray({ width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) });
    expect(grey.data[0]).toBe(255);
    expect(toGray({ width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }).data[0]).toBe(0);
  });
});

describe("chooseLevel", () => {
  it("stays on recorded coordinates while they keep working", () => {
    expect(chooseLevel({ l0HitRate: 0.96, l1Failures: 0 })).toBe(0);
  });

  it("moves to a template match once the coordinates start missing", () => {
    expect(chooseLevel({ l0HitRate: 0.7, l1Failures: 0 })).toBe(1);
  });

  it("asks a model only after two template matches in a row found nothing", () => {
    expect(chooseLevel({ l0HitRate: 0.7, l1Failures: 1 })).toBe(1);
    expect(chooseLevel({ l0HitRate: 0.7, l1Failures: 2 })).toBe(4);
  });
});
