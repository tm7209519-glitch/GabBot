import { describe, expect, it } from "vitest";

import type { TouchSpec } from "../types.ts";
import { scrcpyTouchBackend, SCRCPY_TOUCH_CAPS } from "./backend.ts";
import { createTouchStream, playTouchSpecs } from "./sender.ts";

const SIZE = { w: 1_080, h: 2_400 };

/** Reports as `[action, x, y, pressure]`, decoded from the bytes that would go on the wire. */
function recorder() {
  const sent: Array<{ action: number; x: number; y: number; pressure: number }> = [];
  const send = (message: Buffer) => {
    sent.push({
      action: message[1]!,
      x: message.readUInt32BE(10),
      y: message.readUInt32BE(14),
      pressure: message.readUInt16BE(22),
    });
    return true;
  };
  return { sent, send };
}

function seeded(seed = 1) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

describe("createTouchStream", () => {
  it("presses where the finger landed, with a pressure that rises", () => {
    const { sent, send } = recorder();
    let clock = 0;
    const stream = createTouchStream({ send, control: () => SIZE, rng: seeded(3), now: () => clock });

    stream.down(540, 1_200);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.action).toBe(0);
    expect([sent[0]!.x, sent[0]!.y]).toEqual([540, 1_200]);
    expect(sent[0]!.pressure).toBeGreaterThan(0);
    expect(sent[0]!.pressure).toBeLessThan(0xffff);
  });

  it("halves the step between two reports, because a panel moves faster than a finger reports", () => {
    const { sent, send } = recorder();
    let clock = 0;
    const stream = createTouchStream({ send, control: () => SIZE, rng: seeded(5), now: () => clock });

    stream.down(100, 100);
    clock = 20;
    stream.move(300, 100);

    // One report halfway, one at the finger: the phone sees a 100 px step instead of 200.
    expect(sent).toHaveLength(3);
    expect(sent[1]!.x).toBe(200);
    expect(sent[2]!.x).toBe(300);
  });

  it("drops a move that arrives faster than the phone samples", () => {
    const { sent, send } = recorder();
    let clock = 0;
    const stream = createTouchStream({ send, control: () => SIZE, rng: seeded(7), now: () => clock });

    stream.down(100, 100);
    clock = 2;
    stream.move(110, 100);

    expect(sent).toHaveLength(1);
  });

  it("lifts with no pressure, where the finger was", () => {
    const { sent, send } = recorder();
    let clock = 0;
    const stream = createTouchStream({ send, control: () => SIZE, rng: seeded(11), now: () => clock });

    stream.down(500, 500);
    clock = 40;
    stream.up(520, 510);

    const last = sent.at(-1)!;
    expect(last.action).toBe(1);
    expect([last.x, last.y]).toEqual([520, 510]);
    expect(last.pressure).toBe(0);
    expect(stream.pressed).toBe(false);
  });

  it("lifts a finger that is still down when the stream closes, so it does not stay down on the phone", () => {
    const { sent, send } = recorder();
    let clock = 0;
    const stream = createTouchStream({ send, control: () => SIZE, rng: seeded(13), now: () => clock });

    stream.down(10, 20);
    stream.cancel();

    expect(sent.at(-1)).toMatchObject({ action: 1, x: 10, y: 20, pressure: 0 });
  });

  it("sends nothing until the phone has announced a video size", () => {
    const { sent, send } = recorder();
    let size: { w: number; h: number } | undefined;
    const stream = createTouchStream({ send, control: () => size, rng: seeded(17), now: () => 0 });

    stream.down(10, 10);
    expect(sent).toHaveLength(0);

    size = SIZE;
    stream.down(10, 10);
    expect(sent).toHaveLength(1);
  });
});

describe("playTouchSpecs", () => {
  const specs: TouchSpec[] = [
    { x: 100, y: 200, holdMs: 8, pressure: 0, tip: true },
    { x: 200, y: 300, holdMs: 8, pressure: 0, tip: true },
    { x: 300, y: 400, holdMs: 8, pressure: 0, tip: true },
  ];

  it("presses once, moves, then lifts with no pressure", async () => {
    const { sent, send } = recorder();
    await playTouchSpecs(specs, { send, control: () => SIZE, rng: seeded(19), wait: async () => {}, now: () => 0 });

    expect(sent.map(({ action }) => action)).toEqual([0, 2, 2, 1]);
    expect(sent[0]!.pressure).toBeGreaterThan(0);
    expect(sent.at(-1)!.pressure).toBe(0);
    expect([sent.at(-1)!.x, sent.at(-1)!.y]).toEqual([300, 400]);
  });

  it("keeps the pressure axis alive across the whole gesture", async () => {
    const { sent, send } = recorder();
    await playTouchSpecs(specs, { send, control: () => SIZE, rng: seeded(23), wait: async () => {}, now: () => 0 });
    const pressed = sent.filter(({ action }) => action !== 1).map(({ pressure }) => pressure);

    expect(new Set(pressed).size).toBeGreaterThan(1);
    expect(Math.min(...pressed)).toBeGreaterThan(0);
  });

  it("waits on a monotonic schedule rather than after each report", async () => {
    const waits: number[] = [];
    let clock = 0;
    const { send } = recorder();
    await playTouchSpecs(specs, {
      send,
      control: () => SIZE,
      rng: seeded(29),
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });

    // Four waits for three reports plus the lift, and none of them grows: the accumulator pays a late wake-up back.
    expect(waits).toHaveLength(4);
    for (const ms of waits.slice(1)) expect(ms).toBeLessThan(30);
  });

  it("does nothing for an empty gesture", async () => {
    const { sent, send } = recorder();
    await playTouchSpecs([], { send, control: () => SIZE, wait: async () => {} });
    expect(sent).toHaveLength(0);
  });
});

describe("scrcpyTouchBackend", () => {
  it("says what this channel cannot do, instead of pretending", () => {
    expect(SCRCPY_TOUCH_CAPS).toMatchObject({ hasPressure: true, hasArea: false, maxFingers: 1, zeroFootprint: false });
  });

  it("plays only while it is open", async () => {
    const { send } = recorder();
    const backend = scrcpyTouchBackend({ send, control: () => SIZE, rng: seeded(31), wait: async () => {} });

    await expect(backend.play([{ x: 1, y: 1, holdMs: 8, pressure: 0, tip: true }])).rejects.toThrow(/not open/);
    await backend.open();
    await expect(backend.play([{ x: 1, y: 1, holdMs: 8, pressure: 0, tip: true }])).resolves.toBeUndefined();
    await backend.close();
    await expect(backend.play([{ x: 1, y: 1, holdMs: 8, pressure: 0, tip: true }])).rejects.toThrow(/not open/);
  });

  it("takes a rhythm from the caller when one is asked for", async () => {
    const { sent, send } = recorder();
    const backend = scrcpyTouchBackend({ send, control: () => SIZE, rng: seeded(37), wait: async () => {} });
    await backend.open();
    await backend.play([{ x: 5, y: 5, holdMs: 8, pressure: 0, tip: true }], { rateHz: 240, jitter: 0, dropP: 0 });

    expect(sent.length).toBeGreaterThan(0);
  });
});
