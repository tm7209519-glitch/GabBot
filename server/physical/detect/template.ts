// Finding a control on a screenshot: normalised cross-correlation over greyscale pixels.
//
// No OpenCV here. NCC is the part of it this needs — it is insensitive to overall brightness, which a phone's auto
// brightness changes between two screenshots of the same screen.
import type { Rgba } from "./png.ts";

export type Gray = { width: number; height: number; data: Uint8Array };

export type Match = { x: number; y: number; score: number };

/** Luma, rounded: the eye's own weighting, cheap enough to run on every screenshot. */
export function toGray(image: Rgba): Gray {
  const data = new Uint8Array(image.width * image.height);
  for (let index = 0; index < data.length; index++) {
    const at = index * 4;
    data[index] = Math.round(0.299 * image.data[at]! + 0.587 * image.data[at + 1]! + 0.114 * image.data[at + 2]!);
  }
  return { width: image.width, height: image.height, data };
}

/** The crop a caller hands in as a template, taken from the same kind of screenshot. */
export function crop(image: Gray, x: number, y: number, w: number, h: number): Gray {
  const data = new Uint8Array(w * h);
  for (let row = 0; row < h; row++) {
    for (let column = 0; column < w; column++) {
      data[row * w + column] = image.data[(y + row) * image.width + (x + column)] ?? 0;
    }
  }
  return { width: w, height: h, data };
}

const mean = (values: Uint8Array) => {
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
};

/**
 * The best place `needle` sits inside `haystack`, or null when nothing reaches `minScore`.
 * `step` skips pixels while searching: a 1080-wide screenshot is 1M correlations per position otherwise.
 */
export function findTemplate(haystack: Gray, needle: Gray, options: { step?: number; minScore?: number; region?: { x: number; y: number; w: number; h: number } } = {}): Match | null {
  const step = Math.max(1, Math.round(options.step ?? 1));
  const minScore = options.minScore ?? 0.8;
  const region = options.region ?? { x: 0, y: 0, w: haystack.width, h: haystack.height };
  if (needle.width > region.w || needle.height > region.h) return null;

  const needleMean = mean(needle.data);
  let needleEnergy = 0;
  for (const value of needle.data) needleEnergy += (value - needleMean) ** 2;
  if (needleEnergy === 0) return null;

  let best: Match | null = null;
  const lastX = region.x + region.w - needle.width;
  const lastY = region.y + region.h - needle.height;
  for (let y = region.y; y <= lastY; y += step) {
    for (let x = region.x; x <= lastX; x += step) {
      let sum = 0;
      let patchEnergy = 0;
      let patchMean = 0;
      for (let row = 0; row < needle.height; row++) {
        for (let column = 0; column < needle.width; column++) {
          patchMean += haystack.data[(y + row) * haystack.width + (x + column)] ?? 0;
        }
      }
      patchMean /= needle.data.length;
      for (let row = 0; row < needle.height; row++) {
        for (let column = 0; column < needle.width; column++) {
          const patch = (haystack.data[(y + row) * haystack.width + (x + column)] ?? 0) - patchMean;
          const target = needle.data[row * needle.width + column]! - needleMean;
          sum += patch * target;
          patchEnergy += patch * patch;
        }
      }
      if (patchEnergy === 0) continue;
      const score = sum / Math.sqrt(patchEnergy * needleEnergy);
      if (score >= minScore && (!best || score > best.score)) best = { x, y, score };
    }
  }
  return best;
}
