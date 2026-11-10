/** Made with Blob Studio. */
import React, { useEffect, useId, useMemo, useRef } from 'react'

import { MASCOT_BODIES } from "../../shared/mascot-bodies"
import {
  EXPRESSIONS,
  EXPRESSION_COUNT,
  FACE_BOX,
  FACE_CENTRE,
  GAZE,
  GAZE_TRAVEL,
  MOUTHS,
  MOUTH_STROKE,
  mouthFrame,
  type Ring,
} from "./cursor-face-data"
import { GLYPH_EASE_MS, MOTION, VIEW_SPAN, bodyTransform, faceTravelUnits, frameFloorMs, morphUnitsPerMs, nextFrameAt, nextMascotFrame, type BodyMotion } from "./mascot-motion"
import { mascotClock, usePrefersReducedMotion, type MascotTicket } from "./mascot-clock"

export { MOTION, bodyTransform }
export type { BodyMotion }
export {
  EXPRESSIONS,
  EXPRESSION_COUNT,
  FACE_BOX,
  FACE_CENTRE,
  GAZE,
  GAZE_TRAVEL,
  MOUTHS,
  MOUTH_STROKE,
  mouthFrame,
}
export type { Ring }


export interface CursorSilhouette {
  name: string
  fit: string
  /** SVG markup for the body. The token {{GRADIENT}} is replaced with the instance gradient. */
  body: string
  clip: string
  anchor: { x: number; y: number; scale: number }
  /**
   * 胡扯AI 定制：这具身体还能把脸整体放大到多少倍（1 = 已顶到上限）。
   * 由 `pnpm gen:bodies` 用同一条裁剪判据算出来 —— cursor 是 1，H 有 1.28。
   * 放大会按这个值封顶，否则箭头形和星形会被裁掉。
   */
  maxFaceZoom?: number
}

const { id: _cursorBodyId, ...cursorSilhouette } = MASCOT_BODIES.cursor;
export const DEFAULT_SILHOUETTE: CursorSilhouette = cursorSilhouette;

export const DEFAULT_GRADIENT: [string, string, string] = ["#9FE6B5","#3FAE6E","#1C7A4C"]

const VIEW_BOX = `-15 -15 ${VIEW_SPAN} ${VIEW_SPAN}`
const SPHERE_C = 114.2705
const SPHERE_R = 105


const TAU = Math.PI * 2

const hash01 = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

const CONFETTI_COLORS = ['#F472B6', '#C084FC', '#818CF8', '#38BDF8', '#34D399', '#FACC15', '#FB7185']
const RIBBON_COLORS = ['#4ADE80', '#34D399', '#22D3EE', '#60A5FA']

// 胡扯AI 定制：身体纹理的绘制层。
// 格子边长取 viewBox 的六分之一：纹理跟着身体一起缩放，44px 头像上仍是 7px 左右一格。
// 写死用户单位会让线宽在 44px 渲染时只剩 0.4px，浏览器画不出来。
const TEXTURE_CELL = VIEW_SPAN / 6;
const TEXTURE_OPACITY = 0.3;
// 小头像要粗一档：20px 头像上按比例缩放只剩 3.3px 一格、线宽 0.7px，糊成一片灰。
// 给线宽一个「屏幕上不低于 1.4px」的下限再反推格子大小：细线纹理（grid / crosshatch /
// waves / scales 都乘了 0.72~0.8 的系数）换算回来才不会掉到 1px 以下。
// 44px 及以上不受影响（下限换算回来比 1/6 还小），保持已经确认过的观感。
const TEXTURE_STROKE_RATIO = 0.22;
const TEXTURE_MIN_STROKE_PX = 1.4;

interface TextureMetrics {
  cell: number;
  stroke: number;
}

function textureMetrics(size: number | string | undefined): TextureMetrics {
  const sizePx = typeof size === "number" ? size : 160;
  const scale = sizePx / VIEW_SPAN;
  const minCell = TEXTURE_MIN_STROKE_PX / TEXTURE_STROKE_RATIO / scale;
  const cell = Math.max(TEXTURE_CELL, minCell);
  return { cell, stroke: cell * TEXTURE_STROKE_RATIO };
}

type TexturePaint = (id: string, metrics: TextureMetrics) => string;

// 每种纹理只描述「一格」怎么画，尺寸一律走 metrics，保证 20px 到 200px 都能看清。
const TEXTURE_MARKUP: Record<string, TexturePaint> = {
  dots: (id, { cell }) =>
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${cell}" height="${cell}">` +
    `<circle cx="${cell / 2}" cy="${cell / 2}" r="${cell * 0.2}" fill="black" opacity="${TEXTURE_OPACITY}"/></pattern>`,

  stripes: (id, { cell, stroke }) =>
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${cell}" height="${cell}" patternTransform="rotate(45)">` +
    `<line x1="0" y1="0" x2="0" y2="${cell}" stroke="black" stroke-width="${stroke}" opacity="${TEXTURE_OPACITY}"/></pattern>`,

  columns: (id, { cell, stroke }) =>
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${cell}" height="${cell}">` +
    `<path d="M0 0V${cell}" fill="none" stroke="black" stroke-width="${stroke}" opacity="${TEXTURE_OPACITY}"/></pattern>`,

  grid: (id, { cell, stroke }) =>
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${cell}" height="${cell}">` +
    `<path d="M0 0H${cell}M0 0V${cell}" fill="none" stroke="black" stroke-width="${stroke * 0.72}" opacity="${TEXTURE_OPACITY}"/></pattern>`,

  crosshatch: (id, { cell, stroke }) =>
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${cell}" height="${cell}">` +
    `<path d="M0 0L${cell} ${cell}M${cell} 0L0 ${cell}" fill="none" stroke="black" stroke-width="${stroke * 0.8}" opacity="${TEXTURE_OPACITY}"/></pattern>`,

  checks: (id, { cell }) =>
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${cell}" height="${cell}">` +
    `<rect x="0" y="0" width="${cell / 2}" height="${cell / 2}" fill="black" opacity="${TEXTURE_OPACITY * 0.55}"/>` +
    `<rect x="${cell / 2}" y="${cell / 2}" width="${cell / 2}" height="${cell / 2}" fill="black" opacity="${TEXTURE_OPACITY * 0.55}"/></pattern>`,

  waves: (id, { cell, stroke }) =>
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${cell}" height="${cell / 2}">` +
    `<path d="M0 ${cell / 4}Q${cell / 4} 0 ${cell / 2} ${cell / 4}T${cell} ${cell / 4}" fill="none" stroke="black" stroke-width="${stroke * 0.8}" opacity="${TEXTURE_OPACITY}"/></pattern>`,

  scales: (id, { cell, stroke }) =>
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${cell}" height="${cell}">` +
    `<path d="M0 ${cell} A ${cell / 2} ${cell / 2} 0 0 1 ${cell} ${cell}" fill="none" stroke="black" stroke-width="${stroke * 0.8}" opacity="${TEXTURE_OPACITY}"/>` +
    `<path d="M${-cell / 2} ${cell / 2} A ${cell / 2} ${cell / 2} 0 0 1 ${cell / 2} ${cell / 2}" fill="none" stroke="black" stroke-width="${stroke * 0.8}" opacity="${TEXTURE_OPACITY}"/>` +
    `<path d="M${cell / 2} ${cell / 2} A ${cell / 2} ${cell / 2} 0 0 1 ${cell * 1.5} ${cell / 2}" fill="none" stroke="black" stroke-width="${stroke * 0.8}" opacity="${TEXTURE_OPACITY}"/></pattern>`,
};

// 胡扯AI 定制：配件绘制层 —— 第三个识别维度（形状）。
//
// 坐标一律用脸部坐标系（FACE_CENTRE = 120, 122.5），和五官完全同一套，所以配件自动跟着身体
// 一起缩放、跟着脸一起定位，换体型不用另算一套数字。
//
// ★ 别把身体几何的 viewBox 坐标当成脸部坐标。两者换算（H 体型）：
//     face_y = 122.5 + (viewBox_y - 97.27) / 0.791
//   于是横杠顶面在 face_y ≈ 57.3、眼睛最高点（极端表情）在 face_y ≈ 67.6、嘴最低点在 ≈ 196.7。
//   帽子/王冠必须画在 62 以上，否则帽檐会横切眼睛。
//
// 实心件（帽/王冠/领结/天线/耳罩）走 fill，不用描边：44px 头像上描边只剩 1px 出头，细线在
// 20px 上直接糊成灰。只有镜片框和耳机横梁用描边，并给一个「屏幕上不低于 1.5px」的下限
// —— 和纹理层同一个思路。
//
// ★ 戴头上的件（head）必须整颗留在 H 的轮廓内。轮廓顶边在 face_y ≈ 0.4，再往上是画布但
//   **没有身体**，而配件墨色和五官同色（浅底上就是白）—— 探出去的那截白对白直接消失，
//   看起来就像被削平了。这比「被 viewBox 裁掉」更隐蔽：画布还够，是底色吃掉了它。
//
// 这一层画在身体的 clipPath 之外：耳罩本来就要压过两侧竖杠，被裁掉就没形状了。
const ACCESSORY_STROKE = 13;
const ACCESSORY_MIN_STROKE_PX = 1.5;

/**
 * 胡扯AI 定制：默认的五官放大档位。用户反馈「眼睛、嘴巴有点小」，所以要整体放大。
 * 但各体型的余量差很多（箭头形已顶到上限、H 还有 28%），所以这只是一个「请求值」，
 * 真正生效的倍数由每具身体自己烘焙的 maxFaceZoom 夹住。
 */
const FACE_ZOOM = 1.15;

/** 脸部坐标系的原点，同时也是配件坐标系的基准。 */
const FACE_CENTRE_XY = { x: FACE_CENTRE[0], y: FACE_CENTRE[1] };

interface AccessoryMetrics {
  stroke: number;
}

function accessoryMetrics(
  size: number | string | undefined,
  anchorScale: number,
  stroke = ACCESSORY_STROKE
): AccessoryMetrics {
  const sizePx = typeof size === "number" ? size : 160;
  const scale = Math.max((sizePx / VIEW_SPAN) * anchorScale, 1e-6);
  return { stroke: Math.max(stroke, ACCESSORY_MIN_STROKE_PX / scale) };
}

type AccessoryPaint = (ink: string, metrics: AccessoryMetrics) => string;

/**
 * 配件分两类，放大时待遇不同：
 * - `head`（帽/王冠/耳机/天线）挂在头形上，不能跟着脸放大 —— 脸一放大，帽子就被顶出凹口。
 * - `face`（眼镜/领结）是贴在五官上的，必须跟着一起放大，否则脸放大了镜框还留在原处，瞳孔
 *   会跑到镜片外面去。
 */
type AccessoryPlacement = "head" | "face";

interface Accessory {
  placement: AccessoryPlacement;
  /** 描边件自己的线宽；不填用默认的 ACCESSORY_STROKE。镜框要细得多。 */
  stroke?: number;
  paint: AccessoryPaint;
}

// 眼睛的横向位置来自对 25 个表情逐一统计：左右眼中心 x 分别落在 84.2–100.4 / 139.6–155.8，
// 取区间中点 92.3 / 147.7 而不是均值 —— 均值会让瞳孔偏在镜片一侧，区间中点才让瞳孔在每个
// 表情下都落在框内。眼距 55.4、单眼约 29×48，这两个数决定了下面镜框的画法。
/**
 * 镜框：一片横跨双眼的圆角框 + 中间一道鼻梁分隔。
 *
 * ★ 不做「两片独立镜片」。这是被眼睛的尺寸逼出来的：眼距只有 55.4，而单只眼睛在脸坐标里
 * 约 29×48 —— 每片镜框内净空至少得 37×56，两片并排就要 90 宽，55.4 的眼距根本装不下。
 * 硬画的结果是两片框互相咬合成一个 8 字，框壁和同色的瞳孔连成一片白，中间没有余量分得开。
 * 一片框 + 一道竖分隔，既装得下眼睛，又靠分隔线保住「两片镜片」的读法。
 */
const GLASSES_FRAME = { x: 74, y: 88, w: 92, h: 64, r: 28 };

const ACCESSORY_MARKUP: Record<string, Accessory> = {
  none: { placement: "head", paint: () => "" },

  // 帽顶落在 H 上方那道凹口里，帽檐压在横杠顶面上、不碰眼睛。
  // ★ 帽檐不能带「一侧探出的帽舌」：H 是正视的对称体型，单侧探出会被读成画歪了。
  // 帽檐左右都收在凹口内（40–200，中心 120），和帽顶（58–182）同轴。
  cap: {
    placement: "head",
    paint: (ink) =>
      `<path fill="${ink}" d="M58 44C58 -10 182 -10 182 44Z"/>` +
      `<rect fill="${ink}" x="40" y="38" width="160" height="18" rx="9"/>`,
  },

  // 三尖王冠。
  // ★ 尖顶不许高过 face_y 0：H 的轮廓顶边就在 face_y ≈ 0.4，再往上是画布但**没有身体**，
  // 而配件的墨色和五官同色（浅底上就是白），探出轮廓的那截会白对白直接看不见 —— 表现出来
  // 就是三个尖被削平、读成城墙垛口。
  // 所以尖顶压到 8–10，靠「两侧斜坡」而不是「高度」把尖画出来：左右两条边先竖直上到 34，
  // 再斜着收到尖上，尖才是尖而不是方角。凹口落差 22–24 单位，20px 上仍能看出起伏。
  crown: {
    placement: "head",
    paint: (ink) =>
      `<path fill="${ink}" d="M50 58V34L74 10L97 32L120 8L143 32L166 10L190 34V58Z"/>` +
      `<path fill="${ink}" d="M44 42H196V50C196 55 191 58 185 58H55C49 58 44 55 44 50Z"/>`,
  },

  // 眼镜：一片横跨双眼的圆角框 + 鼻梁分隔 + 镜腿（理由见 GLASSES_FRAME 的注释）。
  // 镜腿只画一小截向外的短杆：画到身体边缘会变成一条横贯脑袋的直线，正视图里那是不该看见的。
  glasses: {
    placement: "face",
    stroke: 7,
    paint: (ink, { stroke }) => {
      const f = GLASSES_FRAME;
      return (
        `<g fill="none" stroke="${ink}" stroke-width="${stroke}" stroke-linecap="round">` +
        `<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" rx="${f.r}"/>` +
        `<path d="M120 ${f.y + 6}V${f.y + f.h - 6}"/>` +
        `<path d="M${f.x} 112L48 124"/>` +
        `<path d="M${f.x + f.w} 112L192 124"/>` +
        `</g>`
      );
    },
  },

  // 领结，落在嘴的下方、横杠之内（横杠底面在 face_y ≈ 230）。
  bowtie: {
    placement: "face",
    paint: (ink) =>
      `<path fill="${ink}" d="M120 212L78 198V226Z"/>` +
      `<path fill="${ink}" d="M120 212L162 198V226Z"/>` +
      `<rect fill="${ink}" x="110" y="202" width="20" height="20" rx="8"/>`,
  },

  // 头戴式耳机：横梁跨过凹口，两个耳罩压在两侧竖杠上（耳罩内缘避开眼睛外缘）。
  headphones: {
    placement: "head",
    paint: (ink, { stroke }) =>
      `<path fill="none" stroke="${ink}" stroke-width="${stroke}" stroke-linecap="round" d="M34 120C34 0 206 0 206 120"/>` +
      `<rect fill="${ink}" x="0" y="96" width="58" height="76" rx="26"/>` +
      `<rect fill="${ink}" x="182" y="96" width="58" height="76" rx="26"/>`,
  },

  // 单杆天线。★ 球顶整颗必须留在 H 轮廓内（face_y > 0.4）：探出轮廓的那半颗会白对白消失，
  // 剩下半圆读成「被削平的头」。所以球心压到 16、半径 11（顶在 5），杆子从球心里穿出来。
  antenna: {
    placement: "head",
    paint: (ink) =>
      `<rect fill="${ink}" x="113" y="18" width="14" height="46" rx="7"/>` +
      `<rect fill="${ink}" x="96" y="58" width="48" height="16" rx="8"/>` +
      `<circle fill="${ink}" cx="120" cy="16" r="11"/>`,
  },
};

export interface ConfettiSpec {
  count: number
  period: number
  life: number
  origin: number
  spread: number
}

export interface TrailSpec {
  count: number
  period: number
  radius: number
}

export interface GlyphSpec {
  markup: string
  period: number
  hold: number
}

export interface StateEffects {
  confetti?: ConfettiSpec
  trails?: TrailSpec
  glyph?: GlyphSpec
}

interface EffectsByState extends Partial<Record<CursorState, StateEffects>> {}

const GLYPH_BANG =
  '<path fill="{{GRADIENT}}" d="M99 58 Q99 43 114.3 43 Q129.6 43 129.6 58 L123 150 Q122 161 114.3 161 Q106.6 161 105.6 150 Z"/>' +
  '<circle fill="{{GRADIENT}}" cx="114.3" cy="188" r="15"/>'

const GLYPH_QUERY =
  '<path fill="none" stroke="{{GRADIENT}}" stroke-width="19" stroke-linecap="round" ' +
  'd="M88 76 A27 27 0 1 1 114.3 112 L114.3 132"/>' +
  '<circle fill="{{GRADIENT}}" cx="114.3" cy="170" r="13"/>'

export const EFFECTS: EffectsByState = {
  // Bounded by the viewBox's 15-unit margin: a piece thrown much past ~130 from centre is clipped mid-flight.
  celebrate: { confetti: { count: 16, period: 1500, life: 1300, origin: 74, spread: 54 } },
  excited: { confetti: { count: 9, period: 2000, life: 1100, origin: 72, spread: 44 } },
  laughing: { confetti: { count: 7, period: 2400, life: 1000, origin: 70, spread: 38 } },

  orbit: { trails: { count: 3, period: 2600, radius: 128 } },
  radar: { trails: { count: 2, period: 2000, radius: 132 } },
  progress: { trails: { count: 3, period: 1800, radius: 124 } },
  loading: { trails: { count: 2, period: 2200, radius: 126 } },
  uploading: { trails: { count: 2, period: 1700, radius: 122 } },
  sending: { trails: { count: 2, period: 1500, radius: 120 } },
  receiving: { trails: { count: 2, period: 1500, radius: 120 } },

  alerting: { glyph: { markup: GLYPH_BANG, period: 2600, hold: 1100 } },
  notifying: { glyph: { markup: GLYPH_BANG, period: 4200, hold: 900 } },
  confused: { glyph: { markup: GLYPH_QUERY, period: 5200, hold: 1200 } },
}

const SVG_NS = 'http://www.w3.org/2000/svg'

function poolPaths(layer: SVGGElement, count: number): SVGPathElement[] {
  while (layer.childNodes.length > count) layer.removeChild(layer.lastChild!)
  while (layer.childNodes.length < count) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('stroke-linecap', 'round')
    path.setAttribute('fill', 'none')
    layer.appendChild(path)
  }
  return Array.from(layer.querySelectorAll<SVGPathElement>(':scope > path'))
}

function drawConfetti(
  layer: SVGGElement,
  spec: ConfettiSpec,
  elapsed: number,
  strength: number,
  cx: number,
  cy: number
) {
  const paths = poolPaths(layer, spec.count)
  for (let i = 0; i < spec.count; i++) {
    const path = paths[i]
    const seedA = hash01(i + 1)
    const seedB = hash01(i + 41)
    const seedC = hash01(i + 91)

    const t = (((elapsed + seedC * spec.period) % spec.period) / spec.life) * 1
    if (t > 1) {
      path.setAttribute('opacity', '0')
      continue
    }

    const angle = seedA * TAU
    const travel = spec.spread * (0.45 + seedB * 0.55) * (1 - (1 - t) * (1 - t))
    const distance = (spec.origin + travel) * strength
    const gravity = 34 * strength * t * t
    const x = cx + Math.cos(angle) * distance
    const y = cy + Math.sin(angle) * distance + gravity
    const length = 11 + seedB * 12
    const spin = angle + (seedC - 0.5) * 5 * t
    const ex = x + Math.cos(spin) * length
    const ey = y + Math.sin(spin) * length
    const bend = (seedA - 0.5) * length * 0.7
    const mx = (x + ex) / 2 - Math.sin(spin) * bend
    const my = (y + ey) / 2 + Math.cos(spin) * bend

    path.setAttribute('d', `M${x.toFixed(1)} ${y.toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`)
    path.setAttribute('stroke', CONFETTI_COLORS[i % CONFETTI_COLORS.length])
    path.setAttribute('stroke-width', (4 + seedB * 2.4).toFixed(1))
    path.setAttribute('opacity', (t < 0.12 ? t / 0.12 : 1 - (t - 0.12) / 0.88).toFixed(3))
  }
}

function drawTrails(
  layer: SVGGElement,
  spec: TrailSpec,
  elapsed: number,
  strength: number,
  cx: number,
  cy: number
) {
  const paths = poolPaths(layer, spec.count)
  const SAMPLES = 12
  for (let i = 0; i < spec.count; i++) {
    const path = paths[i]
    const seedA = hash01(i + 3)
    const seedB = hash01(i + 29)
    const direction = i % 2 === 0 ? 1 : -1
    const period = spec.period * (0.8 + seedA * 0.5)
    const radius = spec.radius * strength * (0.78 + seedB * 0.4)
    const start = direction * (elapsed / period) * TAU + seedA * TAU
    const span = 0.85 + seedB * 0.7

    let d = ''
    for (let s = 0; s <= SAMPLES; s++) {
      const k = s / SAMPLES
      const angle = start + span * k
      const r = radius * (1 + Math.sin(k * Math.PI) * 0.14)
      const x = cx + Math.cos(angle) * r
      const y = cy + Math.sin(angle) * r * 0.78
      d += (s === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1)
    }
    path.setAttribute('d', d)
    path.setAttribute('stroke', RIBBON_COLORS[i % RIBBON_COLORS.length])
    path.setAttribute('stroke-width', (5 + seedA * 3).toFixed(1))
    path.setAttribute('opacity', '0.85')
  }
}

function glyphAmount(spec: GlyphSpec, elapsed: number): number {
  const position = elapsed % spec.period
  const start = spec.period - spec.hold
  if (position < start) return 0
  const into = position - start
  const remaining = spec.hold - into
  return Math.max(0, Math.min(1, Math.min(into, remaining) / GLYPH_EASE_MS))
}

export interface EffectFrame {
  trails: SVGGElement | null
  confetti: SVGGElement | null
  glyph: SVGGElement | null
  bodyContent: SVGGElement | null
  state: CursorState
  elapsed: number
  strength: number
  paint: string
  showEffects: boolean
  showGlyphs: boolean
}

export function updateEffects(frame: EffectFrame) {
  const spec = EFFECTS[frame.state]
  const centre = FACE_BOX / 2
  const strength = frame.strength

  if (frame.trails) {
    if (spec?.trails && frame.showEffects && strength > 0) {
      drawTrails(frame.trails, spec.trails, frame.elapsed, strength, centre, centre)
    } else if (frame.trails.childNodes.length) {
      frame.trails.replaceChildren()
    }
  }

  if (frame.confetti) {
    if (spec?.confetti && frame.showEffects && strength > 0) {
      drawConfetti(frame.confetti, spec.confetti, frame.elapsed, strength, centre, centre)
    } else if (frame.confetti.childNodes.length) {
      frame.confetti.replaceChildren()
    }
  }

  if (frame.glyph && frame.bodyContent) {
    if (spec?.glyph && frame.showGlyphs) {
      const amount = glyphAmount(spec.glyph, frame.elapsed)
      const markup = spec.glyph.markup.replace(/\{\{GRADIENT\}\}/g, frame.paint)
      if (frame.glyph.getAttribute('data-glyph') !== markup) {
        frame.glyph.setAttribute('data-glyph', markup)
        frame.glyph.innerHTML = markup
      }
      frame.glyph.style.opacity = String(amount)
      const scale = 0.72 + 0.28 * amount
      frame.glyph.setAttribute(
        'transform',
        `translate(${centre} ${centre}) scale(${scale.toFixed(3)}) translate(${-centre} ${-centre})`
      )
      frame.bodyContent.style.opacity = String(1 - amount)
    } else {
      if (frame.glyph.getAttribute('data-glyph')) {
        frame.glyph.removeAttribute('data-glyph')
        frame.glyph.replaceChildren()
      }
      frame.glyph.style.opacity = '0'
      frame.bodyContent.style.opacity = '1'
    }
  }
}


export type CursorState =
  | "sleeping"
  | "waking"
  | "idle"
  | "listening"
  | "thinking"
  | "searching"
  | "working"
  | "excited"
  | "surprised"
  | "suspicious"
  | "angry"
  | "drowsy"
  | "happy"
  | "curious"
  | "confused"
  | "bored"
  | "proud"
  | "shy"
  | "sad"
  | "laughing"
  | "scared"
  | "playful"
  | "celebrate"
  | "orbit"
  | "radar"
  | "progress"
  | "spawning"
  | "humming"
  | "loading"
  | "dictating"
  | "sending"
  | "receiving"
  | "uploading"
  | "writing"
  | "notifying"
  | "alerting"
  | "bouncing"
  | "dragging"
  | "powering-down"

export const POOLS = {
  sleeping: [
    22,
    13,
    4
  ],
  waking: [
    13
  ],
  idle: [
    6,
    0,
    8
  ],
  listening: [
    1,
    10,
    19
  ],
  thinking: [
    17,
    8,
    16,
    14,
    5
  ],
  searching: [
    20,
    15,
    9,
    3,
    12,
    18
  ],
  working: [
    10,
    7,
    16,
    11
  ],
  excited: [
    2,
    17,
    21,
    3,
    11
  ],
  surprised: [
    21,
    3
  ],
  suspicious: [
    5,
    14,
    23
  ],
  angry: [
    7,
    16
  ],
  drowsy: [
    22,
    4,
    13
  ],
  happy: [
    19,
    2,
    11,
    17
  ],
  curious: [
    21,
    3,
    0,
    15
  ],
  confused: [
    8,
    14,
    5
  ],
  bored: [
    0,
    4,
    22
  ],
  proud: [
    2,
    15,
    8
  ],
  shy: [
    24,
    0,
    13
  ],
  sad: [
    22,
    4,
    13
  ],
  laughing: [
    2,
    11,
    17
  ],
  scared: [
    21,
    3
  ],
  playful: [
    2,
    17,
    11,
    8
  ],
  celebrate: [
    2,
    8,
    17
  ],
  orbit: [
    6,
    0,
    8
  ],
  radar: [
    6,
    0,
    8
  ],
  progress: [
    6,
    0,
    8
  ],
  spawning: [
    3,
    0
  ],
  humming: [
    6,
    0,
    8
  ],
  loading: [
    6,
    0,
    8
  ],
  dictating: [
    1,
    10,
    19
  ],
  sending: [
    6,
    0,
    8
  ],
  receiving: [
    19,
    0,
    8
  ],
  uploading: [
    15,
    9,
    8
  ],
  writing: [
    15,
    9
  ],
  notifying: [
    21,
    3,
    0
  ],
  alerting: [
    21,
    3
  ],
  bouncing: [
    2,
    17
  ],
  dragging: [
    3,
    15,
    0
  ],
  "powering-down": [
    22,
    13
  ]
} satisfies Record<CursorState, number[]>

const EXPR_CADENCE = {
  sleeping: [
    6000,
    10000
  ],
  waking: [
    800,
    800
  ],
  idle: [
    9000,
    16000
  ],
  listening: [
    2800,
    5000
  ],
  thinking: [
    2000,
    3600
  ],
  searching: [
    1000,
    1800
  ],
  working: [
    1800,
    3200
  ],
  excited: [
    1100,
    2000
  ],
  surprised: [
    2500,
    4000
  ],
  suspicious: [
    2600,
    4500
  ],
  angry: [
    2200,
    3800
  ],
  drowsy: [
    4000,
    8000
  ],
  happy: [
    2500,
    4500
  ],
  curious: [
    1800,
    3200
  ],
  confused: [
    2200,
    3800
  ],
  bored: [
    3500,
    6000
  ],
  proud: [
    3500,
    6000
  ],
  shy: [
    3000,
    5500
  ],
  sad: [
    4000,
    7000
  ],
  laughing: [
    1200,
    2400
  ],
  scared: [
    900,
    1800
  ],
  playful: [
    1500,
    3000
  ],
  celebrate: [
    1400,
    2600
  ],
  orbit: [
    4000,
    8000
  ],
  radar: [
    4000,
    8000
  ],
  progress: [
    4000,
    8000
  ],
  spawning: [
    1200,
    1200
  ],
  humming: [
    5000,
    9000
  ],
  loading: [
    6000,
    10000
  ],
  dictating: [
    4000,
    8000
  ],
  sending: [
    4000,
    8000
  ],
  receiving: [
    4000,
    8000
  ],
  uploading: [
    4000,
    8000
  ],
  writing: [
    4000,
    8000
  ],
  notifying: [
    1500,
    2600
  ],
  alerting: [
    2000,
    3600
  ],
  bouncing: [
    3000,
    6000
  ],
  dragging: [
    1600,
    3000
  ],
  "powering-down": [
    6000,
    9000
  ]
} satisfies Record<CursorState, [number, number]>

const BLINK = {
  sleeping: null,
  waking: null,
  idle: [
    6000,
    14000
  ],
  listening: [
    3000,
    7000
  ],
  thinking: [
    3500,
    7000
  ],
  searching: [
    1600,
    4000
  ],
  working: [
    2800,
    5500
  ],
  excited: [
    2000,
    4000
  ],
  surprised: [
    1800,
    3500
  ],
  suspicious: [
    4500,
    8000
  ],
  angry: [
    3500,
    7000
  ],
  drowsy: null,
  happy: [
    2500,
    5000
  ],
  curious: [
    2500,
    5500
  ],
  confused: [
    2800,
    5500
  ],
  bored: [
    4000,
    8000
  ],
  proud: [
    3500,
    7000
  ],
  shy: [
    3000,
    6000
  ],
  sad: [
    4000,
    8000
  ],
  laughing: [
    2500,
    5000
  ],
  scared: [
    1200,
    3000
  ],
  playful: [
    2000,
    4500
  ],
  celebrate: [
    2200,
    4500
  ],
  orbit: null,
  radar: null,
  progress: null,
  spawning: null,
  humming: [
    4000,
    8000
  ],
  loading: null,
  dictating: null,
  sending: null,
  receiving: null,
  uploading: null,
  writing: null,
  notifying: [
    2000,
    4000
  ],
  alerting: null,
  bouncing: null,
  dragging: [
    2200,
    4500
  ],
  "powering-down": null
} satisfies Record<CursorState, [number, number] | null>

export const STATE_GROUPS = {
  "Cycle de vie": [
    "sleeping",
    "waking",
    "idle",
    "listening",
    "thinking",
    "searching",
    "working"
  ],
  "Réactions": [
    "excited",
    "surprised",
    "suspicious",
    "angry",
    "drowsy",
    "happy",
    "curious",
    "confused",
    "bored",
    "proud",
    "shy",
    "sad",
    "laughing",
    "scared",
    "playful",
    "celebrate"
  ],
  "Morphes agent": [
    "orbit",
    "radar",
    "progress"
  ],
  "Cycle produit": [
    "spawning",
    "humming",
    "loading",
    "dictating",
    "writing",
    "sending",
    "receiving",
    "uploading",
    "notifying",
    "alerting",
    "dragging",
    "bouncing",
    "powering-down"
  ]
} satisfies Record<string, CursorState[]>

const isCursorState = (state: string): state is CursorState => state in POOLS
export const CURSOR_STATES = Object.keys(POOLS).filter(isCursorState)


const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const noTimestamp = (): number | null => null

const toPath = (ring: Ring) =>
  'M' + ring.map(p => p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join('L') + 'Z'

const clone = (rings: Ring[]): Ring[] =>
  rings.map(r => r.map((p): [number, number] => [p[0], p[1]]))

const ringCentre = (ring: Ring): [number, number] => {
  let x = 0
  let y = 0
  for (const p of ring) {
    x += p[0]
    y += p[1]
  }
  return [x / ring.length, y / ring.length]
}

export function mouthPath(frame: { x: number; y: number; angle: number }, spec: number[]) {
  const ca = Math.cos(frame.angle)
  const sa = Math.sin(frame.angle)
  const at = (lx: number, ly: number): [number, number] => [
    frame.x + lx * ca - ly * sa,
    frame.y + lx * sa + ly * ca,
  ]
  const a = at(-spec[0], 0)
  const c = at(0, spec[1])
  const b = at(spec[0], 0)
  return (
    'M' + a[0].toFixed(2) + ' ' + a[1].toFixed(2) +
    ' Q' + c[0].toFixed(2) + ' ' + c[1].toFixed(2) +
    ' ' + b[0].toFixed(2) + ' ' + b[1].toFixed(2)
  )
}

// 胡扯AI 定制：`faceScale` 沿用身体自己的锚点，缩放后仍以身体摆放的脸部中点为原点。
// 直接用 FACE_CENTRE 会跟着放大后的坐标系一起漂（五官的绘制原点并不正好在 FACE_CENTRE），
// 42px 头像上能漂出 1px 多，20px 上相对误差更大。
export const anchorTransform = (
  a: { x: number; y: number; scale: number },
  faceScale = 1,
  centre?: { x: number; y: number }
) => {
  const cx = centre ? centre.x : FACE_CENTRE[0]
  const cy = centre ? centre.y : FACE_CENTRE[1]
  const s = a.scale * faceScale
  return `translate(${(a.x - cx * s).toFixed(2)} ${(a.y - cy * s).toFixed(2)}) scale(${s.toFixed(4)})`
}


export interface CursorAvatarProps {
  state?: CursorState
  expression?: number
  size?: number | string
  gaze?: { x?: number; y?: number }
  turn?: number
  lookAround?: number
  flip?: boolean
  spring?: number
  eyeScale?: number
  showMouth?: boolean
  mouthStroke?: number
  motion?: number
  effects?: boolean
  glyphs?: boolean
  autoBlink?: boolean
  autoExpression?: boolean
  paused?: boolean
  silhouette?: CursorSilhouette
  gradient?: [string, string, string]
  picture?: string | null
  eyeColor?: string
  texture?: string | null
  accessory?: string | null
  faceScale?: number
  title?: string | null
  className?: string
  style?: React.CSSProperties
}

export interface CursorAvatarHandle {
  blink: () => void
  spin: (durationMs?: number) => void
  setExpression: (index: number) => void
}

export const CursorAvatar = React.forwardRef<CursorAvatarHandle, CursorAvatarProps>(
  function CursorAvatar(
    {
      state = 'idle',
      expression,
      size = 160,
      gaze,
      turn = 0,
      lookAround = 0.5,
      flip = false,
      spring = 7,
      eyeScale = 1,
      showMouth = true,
      mouthStroke = MOUTH_STROKE,
      motion,
      effects = true,
      glyphs = true,
      autoBlink = true,
      autoExpression = true,
      paused = false,
      silhouette = DEFAULT_SILHOUETTE,
      gradient = DEFAULT_GRADIENT, picture,
      eyeColor = "#ffffff",
      texture,
      accessory,
      faceScale,
      title,
      className,
      style,
    },
    ref
  ) {
    const reactId = useId()
    const uid = useMemo(() => 'mascot' + reactId.replace(/[^a-zA-Z0-9]/g, ''), [reactId])
    const textureId = `${uid}-texture`
    // 胡扯AI 定制：五官放大。上限由身体目录烘焙（见 CursorSilhouette.maxFaceZoom）：
    // 箭头形与盾牌形只能到 1，H 能到 1.28。超出上限的请求一律夹回，保证脸不被身体裁掉。
    const faceZoom = useMemo(() => {
      const cap = silhouette.maxFaceZoom ?? 1
      return clamp(faceScale ?? FACE_ZOOM, 1, cap)
    }, [faceScale, silhouette.maxFaceZoom])
    const svg = useRef<SVGSVGElement | null>(null)
    const eye0 = useRef<SVGPathElement | null>(null)
    const eye1 = useRef<SVGPathElement | null>(null)
    const mouth = useRef<SVGPathElement | null>(null)
    const bodyGroup = useRef<SVGGElement | null>(null)
    const bodyContent = useRef<SVGGElement | null>(null)
    const trailLayer = useRef<SVGGElement | null>(null)
    const confettiLayer = useRef<SVGGElement | null>(null)
    const glyphLayer = useRef<SVGGElement | null>(null)
    const ticket = useRef<MascotTicket | null>(null)
    const wake = () => ticket.current?.wake(nextFrameAt(performance.now(), frameFloorMs(engine.current.props.sizePx)))

    const reduced = usePrefersReducedMotion()
    const motionStrength = motion ?? (reduced ? 0 : 1)
    const paint = `url(#${uid}-grad)`
    const props = {
      state,
      expression,
      gaze,
      turn,
      spring,
      eyeScale,
      paused,
      reduced,
      lookAround,
      motionStrength,
      effects,
      glyphs,
      paint,
      sizePx: typeof size === 'number' ? size : 160,
    }

    const engine = useRef({
      current: clone(EXPRESSIONS[0]),
      target: EXPRESSIONS[0],
      currentMouth: MOUTHS[0].slice(),
      targetMouth: MOUTHS[0],
      currentGaze: [...GAZE[0]],
      targetGaze: [...GAZE[0]],
      expression: 0,
      morph: 1,
      velocity: 0,
      travel: 0,
      blinkStart: noTimestamp(),
      spinStart: noTimestamp(),
      spinDuration: 900,
      last: 0,
      stateStart: 0,
      lastState: state,
      lastBodyTransform: '',
      faceStale: true,
      faceMoving: false,
      effectsStill: '',
      props,
    })
    engine.current.props = props

    const selectExpression = (index: number) => {
      const e = engine.current
      const i = ((index % EXPRESSION_COUNT) + EXPRESSION_COUNT) % EXPRESSION_COUNT
      if (i === e.expression && e.morph >= 1) return
      const from = { rings: displayed(e), mouth: displayedMouth(e), gaze: displayedGaze(e) }
      e.current = from.rings
      e.currentMouth = from.mouth
      e.currentGaze = from.gaze
      e.target = EXPRESSIONS[i]
      e.targetMouth = MOUTHS[i]
      e.targetGaze = GAZE[i]
      e.travel = faceTravelUnits(from, { rings: e.target, mouth: e.targetMouth, gaze: e.targetGaze })
      e.expression = i
      e.morph = 0
      e.velocity = 0
      e.last = performance.now()
      wake()
    }

    React.useImperativeHandle(
      ref,
      () => ({
        blink: () => {
          if (engine.current.props.reduced) return
          engine.current.blinkStart = performance.now()
          wake()
        },
        spin: (durationMs = 900) => {
          if (engine.current.props.reduced) return
          engine.current.spinDuration = durationMs
          engine.current.spinStart = performance.now()
          wake()
        },
        setExpression: selectExpression,
      }),
      []
    )

    useEffect(() => {
      selectExpression(expression ?? POOLS[state][0])
    }, [state, expression])

    useEffect(() => {
      if (!autoExpression || expression !== undefined || paused || reduced) return
      let timer: ReturnType<typeof setTimeout>
      const tick = () => {
        const [lo, hi] = EXPR_CADENCE[state]
        timer = setTimeout(() => {
          const pool = POOLS[state]
          const alternatives = pool.filter(x => x !== engine.current.expression)
          selectExpression(
            alternatives.length
              ? alternatives[Math.floor(Math.random() * alternatives.length)]
              : pool[0]
          )
          tick()
        }, lo + Math.random() * (hi - lo))
      }
      tick()
      return () => clearTimeout(timer)
    }, [state, autoExpression, expression, paused, reduced])

    useEffect(() => {
      const cadence = BLINK[state]
      if (!autoBlink || !cadence || paused || reduced) return
      let timer: ReturnType<typeof setTimeout>
      const tick = () => {
        timer = setTimeout(() => {
          engine.current.blinkStart = performance.now()
          wake()
          tick()
        }, cadence[0] + Math.random() * (cadence[1] - cadence[0]))
      }
      tick()
      return () => clearTimeout(timer)
    }, [state, autoBlink, paused, reduced])

    useEffect(() => {
      engine.current.faceStale = true
      wake()
    }, [state, expression, gaze?.x, gaze?.y, turn, eyeScale, lookAround, paused, reduced, motionStrength, effects, glyphs, paint, showMouth, size])

    useEffect(() => {
      const drawFace = (e: typeof engine.current, now: number, spinTurn: number) => {
        const p = e.props
        const g = displayedGaze(e)
        const look = p.lookAround ?? 0.35
        const ox = g[0] * look
        const oy = g[1] * look
        const rings = displayed(e).map(ring =>
          ring.map((pt): [number, number] => [pt[0] + ox, pt[1] + oy])
        )
        const gx = clamp(p.gaze?.x ?? 0, -1, 1) * GAZE_TRAVEL.x
        const gy = clamp(p.gaze?.y ?? 0, -1, 1) * GAZE_TRAVEL.y
        const radians = (((p.turn ?? 0) + spinTurn) * Math.PI) / 180
        const base = p.eyeScale ?? 1
        const blink = blinkScale(e, now)

        rings.forEach((ring, index) => {
          const el = index === 0 ? eye0.current : eye1.current
          if (!el) return
          const c = ringCentre(ring)
          const baseLongitude = Math.asin(clamp((c[0] - SPHERE_C) / SPHERE_R, -1, 1))
          const longitude = baseLongitude + radians
          const depth = Math.cos(longitude)
          const perspective = Math.max(depth, 0.02) / Math.max(Math.cos(baseLongitude), 0.02)
          el.setAttribute('d', toPath(ring))
          el.setAttribute(
            'transform',
            `translate(${(SPHERE_C + SPHERE_R * Math.sin(longitude) + gx).toFixed(2)} ${(
              c[1] + gy
            ).toFixed(2)}) scale(${clamp(perspective * base, 0.02, 2.4).toFixed(4)} ${clamp(
              blink * base,
              0.02,
              2.4
            ).toFixed(4)}) translate(${(-c[0]).toFixed(2)} ${(-c[1]).toFixed(2)})`
          )
          el.style.opacity = depth > 0.02 ? '1' : '0'
        })

        const mouthEl = mouth.current
        if (mouthEl) {
          const spec = displayedMouth(e)
          const frameGeom = mouthFrame(rings, spec)
          const baseLongitude = Math.asin(clamp((frameGeom.x - SPHERE_C) / SPHERE_R, -1, 1))
          const longitude = baseLongitude + radians
          const depth = Math.cos(longitude)
          const perspective = Math.max(depth, 0.02) / Math.max(Math.cos(baseLongitude), 0.02)
          mouthEl.setAttribute('d', mouthPath(frameGeom, spec))
          mouthEl.setAttribute(
            'transform',
            `translate(${(SPHERE_C + SPHERE_R * Math.sin(longitude) + gx).toFixed(2)} ${(
              frameGeom.y + gy
            ).toFixed(2)}) scale(${clamp(perspective, 0.02, 2.4).toFixed(4)} 1) translate(${(
              -frameGeom.x
            ).toFixed(2)} ${(-frameGeom.y).toFixed(2)})`
          )
          mouthEl.style.opacity = depth > 0.02 ? '1' : '0'
        }
      }

      const drawBody = (e: typeof engine.current, now: number, showEffects: boolean, showGlyphs: boolean) => {
        const p = e.props
        if (p.state !== e.lastState) {
          e.lastState = p.state
          e.stateStart = now
        }
        const bodyEl = bodyGroup.current
        if (bodyEl) {
          const transform = bodyTransform(MOTION[p.state] ?? {}, now - e.stateStart, p.motionStrength ?? 1)
          if (transform !== e.lastBodyTransform) {
            e.lastBodyTransform = transform
            if (transform) bodyEl.setAttribute('transform', transform)
            else bodyEl.removeAttribute('transform')
          }
        }
        const spec = EFFECTS[p.state]
        const glyph = spec?.glyph && showGlyphs ? glyphAmount(spec.glyph, now - e.stateStart) : 0
        const still = `${p.state}|${showEffects}|${showGlyphs}|${glyph}|${p.paint}`
        if (!spec?.confetti && !spec?.trails && e.effectsStill === still) return
        e.effectsStill = still
        updateEffects({
          trails: trailLayer.current,
          confetti: confettiLayer.current,
          glyph: glyphLayer.current,
          bodyContent: bodyContent.current,
          state: p.state,
          elapsed: now - e.stateStart,
          strength: p.motionStrength ?? 1,
          paint: p.paint,
          showEffects,
          showGlyphs,
        })
      }

      const frame = (now: number): number => {
        const e = engine.current
        const p = e.props
        const dt = Math.min(Math.max(now - e.last, 0) / 1000, 0.05)
        const f = p.spring ?? 7
        e.last = now
        if (p.paused || p.reduced) {
          e.morph = 1
          e.velocity = 0
          e.blinkStart = null
          e.spinStart = null
        } else {
          e.velocity += (-2 * f * e.velocity - f * f * (e.morph - 1)) * dt
          e.morph += e.velocity * dt
          const settled = Math.abs(1 - e.morph) * e.travel < 0.05 && Math.abs(e.velocity) * e.travel < 0.5
          if (settled || !Number.isFinite(e.morph)) {
            e.morph = 1
            e.velocity = 0
          }
        }

        let spinTurn = 0
        if (e.spinStart !== null) {
          const tt = (now - e.spinStart) / e.spinDuration
          if (tt >= 1) e.spinStart = null
          else spinTurn = 360 * tt
        }

        const faceMoving = () => e.morph < 1 || e.blinkStart !== null || e.spinStart !== null
        if (e.faceStale || e.faceMoving || faceMoving()) drawFace(e, now, spinTurn)
        e.faceStale = false
        e.faceMoving = faceMoving()
        const showEffects = p.effects !== false && !p.paused
        const showGlyphs = p.glyphs !== false && !p.paused && !p.reduced
        drawBody(e, now, showEffects, showGlyphs)
        if (p.paused) return Infinity
        return nextMascotFrame(now, {
          motion: MOTION[p.state] ?? {},
          effects: EFFECTS[p.state],
          stateElapsedMs: now - e.stateStart,
          strength: p.motionStrength ?? 1,
          showEffects,
          showGlyphs,
          sizePx: p.sizePx,
          faceUnitsPerMs: morphUnitsPerMs(e.velocity, e.morph, f, e.travel),
          blinkingOrSpinning: e.blinkStart !== null || e.spinStart !== null,
        })
      }

      engine.current.last = performance.now()
      const added = mascotClock().add(frame, svg.current)
      ticket.current = added
      return () => {
        added.remove()
        ticket.current = null
      }
    }, [])

    const dimension = typeof size === 'number' ? `${size}px` : size
    const label = title === undefined ? `${silhouette.name} mascot` : title
    const body = silhouette.body.replace(/\{\{GRADIENT\}\}/g, `url(#${uid}-grad)`)

    return (
      <svg
        ref={svg}
        viewBox={VIEW_BOX}
        width={dimension}
        height={dimension}
        className={className}
        style={style}
        role={label ? 'img' : undefined}
        aria-label={label ?? undefined}
        aria-hidden={label ? undefined : true}
      >
        <defs>
          <linearGradient id={`${uid}-grad`} x1="1" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={gradient[0]} />
            <stop offset="55%" stopColor={gradient[1]} />
            <stop offset="100%" stopColor={gradient[2]} />
          </linearGradient>
          {/* The fit goes on the clipPath itself: browsers ignore a <g> inside one, which is also why silhouette.clip is pre-flattened. */}
          <clipPath
            id={`${uid}-clip`}
            transform={silhouette.fit || undefined}
            dangerouslySetInnerHTML={{ __html: silhouette.clip }}
          />
          {texture && TEXTURE_MARKUP[texture]
            ? <g dangerouslySetInnerHTML={{ __html: TEXTURE_MARKUP[texture](textureId, textureMetrics(size)) }} />
            : null}
        </defs>
        <g transform={flip ? `translate(${FACE_BOX} 0) scale(-1 1)` : undefined}>
          <g ref={trailLayer} />
          <g ref={bodyGroup}>
          <g ref={bodyContent}>
          {picture ? <image href={picture} x="-15" y="-15" width={VIEW_SPAN} height={VIEW_SPAN} preserveAspectRatio="none" /> : <g transform={silhouette.fit || undefined} dangerouslySetInnerHTML={{ __html: body }} />}
          <g clipPath={`url(#${uid}-clip)`} visibility={picture ? 'hidden' : undefined}>
            {texture ? (
              <rect
                x="-15" y="-15" width={VIEW_SPAN} height={VIEW_SPAN}
                fill={`url(#${textureId})`}
                style={{ pointerEvents: "none" }}
              />
            ) : null}
            <g data-role="face" transform={anchorTransform(silhouette.anchor, faceZoom, FACE_CENTRE_XY)}>
              <path ref={eye0} fill={eyeColor} />
              <path ref={eye1} fill={eyeColor} />
              {showMouth && (
                <path
                  ref={mouth}
                  fill="none"
                  stroke={eyeColor}
                  strokeWidth={mouthStroke}
                  strokeLinecap="round"
                />
              )}
            </g>
          </g>
          {/* 配件层刻意留在 clipPath 外：帽檐、耳机罩、王冠本来就要探出 H 的轮廓。
              贴脸的件（眼镜/领结）跟着 faceZoom 一起放大，戴头上的件用原锚点。 */}
          {accessory && ACCESSORY_MARKUP[accessory] && accessory !== "none"
            ? <g
                data-role="accessory"
                transform={anchorTransform(
                  silhouette.anchor,
                  ACCESSORY_MARKUP[accessory].placement === "face" ? faceZoom : 1,
                  FACE_CENTRE_XY
                )}
                dangerouslySetInnerHTML={{
                  __html: ACCESSORY_MARKUP[accessory].paint(
                    eyeColor,
                    accessoryMetrics(
                      size,
                      silhouette.anchor.scale,
                      ACCESSORY_MARKUP[accessory].stroke
                    )
                  ),
                }}
              />
            : null}
          </g>
          <g ref={glyphLayer} style={{ opacity: 0 }} />
          </g>
          <g ref={confettiLayer} />
        </g>
      </svg>
    )
  }
)


function displayed(e: { current: Ring[]; target: Ring[]; morph: number }): Ring[] {
  const m = clamp(e.morph, 0, 1)
  return e.current.map((ring, eye) =>
    ring.map((p, i): [number, number] => [
      p[0] + (e.target[eye][i][0] - p[0]) * m,
      p[1] + (e.target[eye][i][1] - p[1]) * m,
    ])
  )
}

const towards = (from: number[], to: number[], morph: number) => from.map((v, i) => v + (to[i] - v) * clamp(morph, 0, 1))
const displayedMouth = (e: { currentMouth: number[]; targetMouth: number[]; morph: number }) => towards(e.currentMouth, e.targetMouth, e.morph)
const displayedGaze = (e: { currentGaze: number[]; targetGaze: number[]; morph: number }) => towards(e.currentGaze, e.targetGaze, e.morph)

function blinkScale(e: { blinkStart: number | null }, now: number) {
  if (e.blinkStart === null) return 1
  const t = (now - e.blinkStart) / 320
  if (t >= 1) {
    e.blinkStart = null
    return 1
  }
  return Math.max(t < 0.42 ? 1 - t / 0.42 : (t - 0.42) / 0.58, 0.04)
}

export default CursorAvatar
