// The UHID digitizer: a report descriptor with the three axes a real panel has, and the 80-byte reports it expects.
//
// This is the P2 lane, and it is written now because it is arithmetic, not hardware: the descriptor is a fixed byte
// string, the report layout is fixed, and both can be pinned by tests before any phone or fork of scrcpy exists.
//
// Three things the reference design warns about, all of them here:
//   1. X and Y are 16-bit little-endian in the report;
//   2. the pressure page's usage 0x30 is not the Generic Desktop X usage 0x30 — the page must be selected first;
//   3. the logical maximum is the panel's portrait size, so a landscape point has to be rotated into it.
export const FINGERS = 10;
export const REPORT_BYTES = 8;
export const MAX_COORD = 65_535;

/** The HID report descriptor for a ten-finger digitizer with pressure, width and height. */
export function descriptor(panelWidth: number, panelHeight: number): Buffer {
  const u16 = (value: number) => {
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16BE(Math.min(MAX_COORD, Math.max(1, Math.round(value))), 0);
    return bytes;
  };
  const finger = Buffer.concat([
    Buffer.from([0x09, 0x22, 0xa1, 0x02]),                         // Usage(Finger), Collection(Logical)
    Buffer.from([0x09, 0x51, 0x75, 0x04, 0x95, 0x01, 0x25, 0x09, 0x81, 0x02]),   // Contact ID, 4 bits
    Buffer.from([0x09, 0x42, 0x25, 0x01, 0x75, 0x01, 0x81, 0x02]),               // Tip Switch
    Buffer.from([0x09, 0x32, 0x25, 0x01, 0x81, 0x02]),                           // In Range
    Buffer.from([0x75, 0x02, 0x81, 0x01]),                                       // two pad bits
    Buffer.from([0x05, 0x01, 0x09, 0x30, 0x26]), Buffer.from(u16(panelWidth)),   // Generic Desktop X
    Buffer.from([0x75, 0x10, 0x81, 0x02]),
    Buffer.from([0x09, 0x31, 0x26]), Buffer.from(u16(panelHeight)),              // Y
    Buffer.from([0x81, 0x02]),
    Buffer.from([0x05, 0x0d]),                                                   // back to the Digitizer page
    Buffer.from([0x09, 0x30, 0x26, 0xff, 0x00, 0x75, 0x08, 0x81, 0x02]),         // Tip Pressure
    Buffer.from([0x09, 0x48, 0x26, 0xff, 0x00, 0x81, 0x02]),                     // Width
    Buffer.from([0x09, 0x49, 0x26, 0xff, 0x00, 0x81, 0x02]),                     // Height
    Buffer.from([0xc0]),                                                         // End Collection
  ]);
  return Buffer.concat([
    Buffer.from([0x05, 0x0d, 0x09, 0x04, 0xa1, 0x01, 0x15, 0x00]),               // Digitizer, Touch Screen
    ...Array.from({ length: FINGERS }, () => finger),
    Buffer.from([0xc0]),
  ]);
}

export type UhidContact = { x: number; y: number; pressure: number; major: number; tip: boolean };

const byte = (value: number) => Math.max(0, Math.min(255, Math.round(value * 255)));

/** One report: eight bytes per finger, ten fingers, always the same length. */
export function encodeReport(contacts: Map<number, UhidContact>): Buffer {
  const report = Buffer.alloc(FINGERS * REPORT_BYTES);
  for (let finger = 0; finger < FINGERS; finger++) {
    const at = finger * REPORT_BYTES;
    const contact = contacts.get(finger);
    if (!contact || !contact.tip) continue;   // status 0: no contact, and every axis reads 0
    report[at] = (finger & 0x0f) | 0x30;      // contact id, tip switch and in-range set
    report.writeUInt16LE(Math.min(MAX_COORD, Math.max(0, Math.round(contact.x))), at + 1);
    report.writeUInt16LE(Math.min(MAX_COORD, Math.max(0, Math.round(contact.y))), at + 3);
    report[at + 5] = byte(contact.pressure);
    report[at + 6] = byte(contact.major);
    report[at + 7] = byte(contact.major);
  }
  return report;
}

/**
 * A screen point in the panel's own coordinates. The descriptor's logical maximum is the portrait panel, so a point
 * taken while the screen is turned has to be mapped back into it.
 */
export function panelPoint(
  point: { x: number; y: number },
  video: { w: number; h: number },
  panel: { w: number; h: number },
): { x: number; y: number } {
  const turned = video.w > video.h !== panel.w > panel.h;
  if (!turned) {
    return { x: (point.x / video.w) * panel.w, y: (point.y / video.h) * panel.h };
  }
  // Landscape video on a portrait panel: (x, y) becomes (panelWidth - y, x). The video's width runs down the panel's
  // height, so each axis is scaled by the panel side it lands on.
  return { x: panel.w - (point.y / video.h) * panel.w, y: (point.x / video.w) * panel.h };
}

/** scrcpy's own UHID message kinds, which are not the kernel's (`UHID_CREATE2` is 11, `UHID_INPUT2` is 12). */
export const UHID_MESSAGE = { create: 12, input: 13, destroy: 14 } as const;
