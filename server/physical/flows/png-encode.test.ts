import { describe, expect, it } from "vitest";

import { decodePng } from "../detect/png.ts";
import { cropAround, encodePng } from "./png-encode.ts";

const image = (width: number, height: number): { width: number; height: number; data: Uint8Array } => {
  const data = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 4] = index % 256;
    data[index * 4 + 1] = (index * 7) % 256;
    data[index * 4 + 2] = 255 - (index % 256);
    data[index * 4 + 3] = 255;
  }
  return { width, height, data };
};

describe("writing a PNG", () => {
  it("round-trips through the decoder this project already has", () => {
    const source = image(7, 5);
    const back = decodePng(encodePng(source));

    expect(back.width).toBe(7);
    expect(back.height).toBe(5);
    expect(Buffer.from(back.data).equals(Buffer.from(source.data))).toBe(true);
  });

  it("writes a file the decoder accepts for a single pixel", () => {
    expect(() => decodePng(encodePng(image(1, 1)))).not.toThrow();
  });
});

describe("cutting a control out of a screenshot", () => {
  it("keeps the square around the point, clamped at the edges", () => {
    const source = image(100, 60);

    const middle = cropAround(source, [50, 30], 8);
    expect([middle.width, middle.height]).toEqual([17, 17]);
    expect(middle.data[0]).toBe(source.data[((30 - 8) * 100 + (50 - 8)) * 4]);

    const corner = cropAround(source, [0, 0], 8);
    // At an edge the square slides inward rather than shrinking to nothing: the control is still in frame.
    expect([corner.width, corner.height]).toEqual([17, 17]);
    expect(corner.data[0]).toBe(source.data[0]);
  });

  it("never reads outside the screenshot, even for a point at the far edge", () => {
    const source = image(40, 40);
    const far = cropAround(source, [999, 999], 32);
    expect(far.width).toBeLessThanOrEqual(40);
    expect(far.height).toBeLessThanOrEqual(40);
    expect(far.data.length).toBe(far.width * far.height * 4);
  });
});
