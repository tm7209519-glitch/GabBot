import { describe, expect, it } from "vitest";

import { descriptor, encodeReport, FINGERS, panelPoint, REPORT_BYTES, UHID_MESSAGE } from "./uhid.ts";

describe("descriptor", () => {
  const report = descriptor(1_080, 2_400);

  it("declares one ten-finger digitizer, and nothing that is not a touch screen", () => {
    expect(report.subarray(0, 8)).toEqual(Buffer.from([0x05, 0x0d, 0x09, 0x04, 0xa1, 0x01, 0x15, 0x00]));
    expect(report.at(-1)).toBe(0xc0);
    // One Usage(Finger) collection per finger.
    expect(report.filter((_byte, index) => report.subarray(index, index + 4).equals(Buffer.from([0x09, 0x22, 0xa1, 0x02])))).toHaveLength(FINGERS);
  });

  it("puts the panel's own size in the logical maximum, big-endian", () => {
    expect(report.includes(Buffer.from([0x09, 0x30, 0x26, 0x04, 0x38]))).toBe(true);   // X: 0x0438 = 1080
    expect(report.includes(Buffer.from([0x09, 0x31, 0x26, 0x09, 0x60]))).toBe(true);   // Y: 0x0960 = 2400
  });

  it("selects the Digitizer page before the pressure usage, whose 0x30 is not the X usage", () => {
    const pressure = report.indexOf(Buffer.from([0x05, 0x0d, 0x09, 0x30, 0x26, 0xff, 0x00, 0x75, 0x08, 0x81, 0x02]));
    expect(pressure).toBeGreaterThan(0);
  });
});

describe("encodeReport", () => {
  it("is always the same 80 bytes, whatever is touching the screen", () => {
    expect(encodeReport(new Map())).toHaveLength(FINGERS * REPORT_BYTES);
    expect(encodeReport(new Map([[0, { x: 1, y: 2, pressure: 0.5, major: 0.1, tip: true }]]))).toHaveLength(80);
  });

  it("writes one finger's contact id, little-endian coordinates, pressure and area", () => {
    const report = encodeReport(new Map([[3, { x: 0x1234, y: 0x5678, pressure: 0.5, major: 0.2, tip: true }]]));
    const at = 3 * REPORT_BYTES;

    expect(report[at]).toBe(0x33);
    expect(report.readUInt16LE(at + 1)).toBe(0x1234);
    expect(report.readUInt16LE(at + 3)).toBe(0x5678);
    expect(report[at + 5]).toBe(128);
    expect(report[at + 6]).toBe(51);
    expect(report[at + 7]).toBe(51);
  });

  it("leaves a finger that is not down entirely at zero", () => {
    const report = encodeReport(new Map([[0, { x: 10, y: 20, pressure: 0.5, major: 0.1, tip: false }]]));
    expect(report.subarray(0, REPORT_BYTES)).toEqual(Buffer.alloc(REPORT_BYTES));
  });

  it("keeps two fingers apart", () => {
    const report = encodeReport(new Map([
      [0, { x: 100, y: 200, pressure: 0.4, major: 0.1, tip: true }],
      [1, { x: 300, y: 400, pressure: 0.6, major: 0.15, tip: true }],
    ]));
    expect(report[0]).toBe(0x30);
    expect(report[REPORT_BYTES]).toBe(0x31);
    expect(report.readUInt16LE(REPORT_BYTES + 1)).toBe(300);
  });
});

describe("panelPoint", () => {
  const panel = { w: 1_080, h: 2_400 };

  it("scales a portrait point straight across", () => {
    expect(panelPoint({ x: 540, y: 1_200 }, { w: 540, h: 1_200 }, panel)).toEqual({ x: 1_080, y: 2_400 });
  });

  it("rotates a landscape point back into the portrait panel", () => {
    const turned = panelPoint({ x: 100, y: 0 }, { w: 2_400, h: 1_080 }, panel);
    expect(turned.x).toBeCloseTo(1_080, 5);
    expect(turned.y).toBeCloseTo(100, 5);
  });
});

describe("UHID_MESSAGE", () => {
  it("uses the fork's message kinds, not the kernel's", () => {
    expect(UHID_MESSAGE).toEqual({ create: 12, input: 13, destroy: 14 });
  });
});
