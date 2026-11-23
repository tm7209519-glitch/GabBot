// PNG decoding for screenshots, with no image library.
//
// `adb exec-out screencap -p` answers with an 8-bit non-interlaced PNG, and this project ships no decoder (no sharp, no
// jimp, no pngjs). The subset below is all a screenshot ever uses: colour types 6 (RGBA), 2 (RGB) and 0 (grey), and
// the five scanline filters. CRCs are not verified — the bytes came from adb over its own socket, not from a network.
import { inflateSync } from "node:zlib";

export type Rgba = { width: number; height: number; data: Uint8Array };

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 6: 4 };

export class PngError extends Error {}

export function decodePng(bytes: Buffer): Rgba {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(SIGNATURE)) throw new PngError("Not a PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Buffer[] = [];

  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8] ?? 0;
      colorType = body[9] ?? 0;
      interlace = body[12] ?? 0;
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }

  if (!width || !height) throw new PngError("The PNG has no size");
  if (bitDepth !== 8) throw new PngError(`Only 8-bit PNGs are read, not ${bitDepth}-bit`);
  if (interlace !== 0) throw new PngError("Interlaced PNGs are not read");
  const channels = CHANNELS[colorType];
  if (!channels) throw new PngError(`Colour type ${colorType} is not read`);
  if (!idat.length) throw new PngError("The PNG has no image data");

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new PngError("The PNG's image data is short");

  const data = new Uint8Array(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    const filter = raw[at]!;
    const line = Buffer.from(raw.subarray(at + 1, at + 1 + stride));
    unfilter(filter, line, previous, channels);
    for (let x = 0; x < width; x++) {
      const from = x * channels;
      const to = (y * width + x) * 4;
      if (channels === 4) {
        data[to] = line[from]!;
        data[to + 1] = line[from + 1]!;
        data[to + 2] = line[from + 2]!;
        data[to + 3] = line[from + 3]!;
      } else if (channels === 3) {
        data[to] = line[from]!;
        data[to + 1] = line[from + 1]!;
        data[to + 2] = line[from + 2]!;
        data[to + 3] = 255;
      } else {
        const grey = line[from]!;
        data[to] = grey;
        data[to + 1] = grey;
        data[to + 2] = grey;
        data[to + 3] = 255;
      }
    }
    previous = line;
  }
  return { width, height, data };
}

function unfilter(filter: number, line: Buffer, previous: Buffer, channels: number): void {
  for (let index = 0; index < line.length; index++) {
    const left = index >= channels ? line[index - channels]! : 0;
    const up = previous[index] ?? 0;
    const upLeft = index >= channels ? previous[index - channels]! : 0;
    switch (filter) {
      case 0:
        break;
      case 1:
        line[index] = (line[index]! + left) & 0xff;
        break;
      case 2:
        line[index] = (line[index]! + up) & 0xff;
        break;
      case 3:
        line[index] = (line[index]! + ((left + up) >> 1)) & 0xff;
        break;
      case 4: {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        line[index] = (line[index]! + predictor) & 0xff;
        break;
      }
      default:
        throw new PngError(`Unknown scanline filter ${filter}`);
    }
  }
}
