// scrcpy's INJECT_TOUCH_EVENT, with the pressure axis filled in.
//
// server/phone-screen/scrcpy-wire.ts sends the same message with pressure pinned to 0xffff, which makes getPressure()
// return 1.0 for every touch — the signature the reference design names first. The 32-byte layout is unchanged; only
// bytes 22..23 (pressure) and the coordinates are ours. Kept out of scrcpy-wire.ts on purpose: that file's tests pin
// the USB phone's exact bytes, and this lane must not move them.
const INJECT_TOUCH_EVENT = 2;
// scrcpy's SC_POINTER_ID_GENERIC_FINGER.
const GENERIC_FINGER = 0xffff_ffff_ffff_fffen;
export const TOUCH_MESSAGE_BYTES = 32;
const ACTION = { down: 0, up: 1, move: 2 } as const;

export type TouchAction = keyof typeof ACTION;

/** One touch report. `x` and `y` are video pixels; `w` and `h` are the video's size, as scrcpy requires per report. */
export function touchMessage(
  action: TouchAction,
  x: number,
  y: number,
  w: number,
  h: number,
  pressure: number,
): Buffer {
  const message = Buffer.alloc(TOUCH_MESSAGE_BYTES);
  message[0] = INJECT_TOUCH_EVENT;
  message[1] = ACTION[action];
  message.writeBigUInt64BE(GENERIC_FINGER, 2);
  message.writeUInt32BE(clamp(Math.round(x), 0, Math.max(0, w - 1)), 10);
  message.writeUInt32BE(clamp(Math.round(y), 0, Math.max(0, h - 1)), 14);
  message.writeUInt16BE(clamp(Math.round(w), 1, 65_535), 18);
  message.writeUInt16BE(clamp(Math.round(h), 1, 65_535), 20);
  // A lift carries no pressure: the phone reads 0 as "this finger is gone".
  message.writeUInt16BE(action === "up" ? 0 : Math.round(clamp(pressure, 0.02, 1) * 0xffff), 22);
  return message;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
