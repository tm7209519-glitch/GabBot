import { describe, expect, it } from "vitest";

import { TOUCH_MESSAGE_BYTES, touchMessage } from "./touch-message.ts";

describe("touchMessage", () => {
  it("writes scrcpy's 32-byte touch report, big-endian, with the generic finger", () => {
    const message = touchMessage("down", 100, 200, 1080, 2400, 0.5);

    expect(message).toHaveLength(TOUCH_MESSAGE_BYTES);
    expect([message[0], message[1]]).toEqual([2, 0]);
    expect(message.subarray(2, 10).toString("hex")).toBe("fffffffffffffffe");
    expect(message.readUInt32BE(10)).toBe(100);
    expect(message.readUInt32BE(14)).toBe(200);
    expect(message.readUInt16BE(18)).toBe(1080);
    expect(message.readUInt16BE(20)).toBe(2400);
    expect(message.readUInt16BE(22)).toBe(0x8000);
    expect(message.subarray(24)).toEqual(Buffer.alloc(8));
  });

  it("carries the pressure a person's finger has, not the constant a script sends", () => {
    const light = touchMessage("move", 10, 10, 1080, 2400, 0.1).readUInt16BE(22);
    const heavy = touchMessage("move", 10, 10, 1080, 2400, 0.95).readUInt16BE(22);

    expect(light).toBeLessThan(heavy);
    expect(light).toBeGreaterThan(0);
    expect(heavy).toBeLessThan(0xffff);
  });

  it("sends no pressure on the lift, because that is how the phone knows the finger is gone", () => {
    expect(touchMessage("up", 10, 10, 1080, 2400, 0.9).readUInt16BE(22)).toBe(0);
  });

  it("keeps a rounded coordinate inside the video it belongs to", () => {
    const beyond = touchMessage("move", 1080.4, 2400.4, 1080, 2400, 0.5);
    expect(beyond.readUInt32BE(10)).toBe(1079);
    expect(beyond.readUInt32BE(14)).toBe(2399);

    const before = touchMessage("move", -3, -9, 1080, 2400, 0.5);
    expect(before.readUInt32BE(10)).toBe(0);
    expect(before.readUInt32BE(14)).toBe(0);
  });

  it("never sends a zero pressure while the finger is down", () => {
    expect(touchMessage("down", 1, 1, 1080, 2400, 0).readUInt16BE(22)).toBeGreaterThan(0);
    expect(touchMessage("down", 1, 1, 1080, 2400, 2).readUInt16BE(22)).toBe(0xffff);
  });
});
