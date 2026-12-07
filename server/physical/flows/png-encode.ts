// Writing the crop a template anchor later matches.
//
// The project decodes PNG in `detect/png.ts` and matches in `detect/template.ts`; this is the one direction that was
// missing, so a learning run can cut a control out of a screenshot and keep it. It writes the smallest valid file — one
// IDAT, no palette, no interlace — because the only reader is this project.
import { deflateSync } from "node:zlib";

import type { Rgba } from "../detect/png.ts";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffff_ffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffff_ffff) >>> 0;
}

function chunk(type: string, body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/** RGBA, 8 bits per channel, no filter: what `decodePng` reads back byte for byte. */
export function encodePng(image: Rgba): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc(image.height * (1 + image.width * 4));
  for (let y = 0; y < image.height; y += 1) {
    const row = y * (1 + image.width * 4);
    raw[row] = 0;
    raw.set(image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4), row + 1);
  }
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** The square a hand would look at around a control, clamped to the screenshot. */
export function cropAround(image: Rgba, point: [number, number], half = 32): Rgba {
  const x = Math.max(0, Math.min(image.width - 1, Math.round(point[0])));
  const y = Math.max(0, Math.min(image.height - 1, Math.round(point[1])));
  const left = Math.max(0, x - half);
  const top = Math.max(0, y - half);
  const width = Math.min(image.width - left, Math.min(image.width, half * 2 + 1));
  const height = Math.min(image.height - top, Math.min(image.height, half * 2 + 1));
  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const from = ((top + row) * image.width + left) * 4;
    data.set(image.data.subarray(from, from + width * 4), row * width * 4);
  }
  return { width, height, data };
}
