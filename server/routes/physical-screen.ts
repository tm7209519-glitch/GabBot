// /api/physical-phones/:serial/stream: the real phone's screen and input, over the same scrcpy channel the bots'
// USB phone already uses (server/routes/phone-screen.ts).
//
// A hub of its own, and a hold per phone: the real lane never shares state with the container lane or with the USB
// phone, so a bug here cannot stop a bot's own phone from working.
import { WebSocket, WebSocketServer, type RawData } from "ws";

import { STREAM_CLOSE } from "../browser/viewers/stream-v2.ts";
import { createPhoneHold, type PhoneHold } from "../phone-screen/hold.ts";
import { ADB_MISSING, createPhoneScreenHub, type PhoneInput } from "../phone-screen/hub.ts";
import { ensureScrcpyServer } from "../phone-screen/scrcpy-server-file.ts";
import { KEYCODES } from "../phone-screen/scrcpy-wire.ts";
import { runAdb } from "../phone-screen/session.ts";
import { resolveAdbPath } from "../drivers/phone-proxy.ts";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createTouchStream } from "../physical/inject/sender.ts";
import { scrcpyTouchBackend } from "../physical/inject/backend.ts";
import { setFlowPlayer } from "../physical/flows/port.ts";
import { planPress, planSwipeWithOvershoot, pressMs } from "../physical/inject/choreography.ts";
import { textMessage } from "../phone-screen/scrcpy-wire.ts";
import type { Kinematics } from "../physical/types.ts";
import { sharedPhysicalPhones } from "../physical-phones.ts";
import { isSameOrigin } from "../request-auth.ts";
import { androidAllowed } from "./android.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";
import type { Upgrades } from "./upgrades.ts";
import { isPhysicalSerial } from "../physical-phones.ts";

const STREAM = /^\/api\/physical-phones\/([\w.:-]{1,64})\/stream$/;
/** A bot's gesture, sent by the phone driver in its own process. Its own prefix, so no `/api/bots/**` route claims it. */
const BOT_GESTURE = /^\/api\/physical-gesture\/([^/]+)$/;
const MAX_MESSAGE_BYTES = 4 * 1024;
const MAX_TEXT_LENGTH = 300;
const MAX_VIDEO_SIDE = 65_535;
const RECHECK_MS = 5_000;
const PING_MS = 15_000;
const MAX_REASON_BYTES = 123;
const TAG = { config: Buffer.from([1]), key: Buffer.from([2]), delta: Buffer.from([3]) };
const NO_LONGER_AVAILABLE = "This phone view is no longer available.";
/** One request can queue at most this many gestures; more than a handful is a script, not a session. */
const MAX_BATCH_STEPS = 10;

/**
 * The pause a person would take between two gestures.
 *
 * Drawn from the same numbers the choreographer uses for between-action gaps: a log-normal torso with an occasional
 * longer hesitation. Uniform spacing inside a batch would be its own fingerprint — real use is bursty.
 */
function humanGap(kinematics: Kinematics | undefined): number {
  const median = kinematics?.gapMedianMs ?? 380;
  const sigma = kinematics?.gapSigma ?? 0.55;
  const tau = kinematics?.gapTauMs ?? 220;
  const z = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  const gap = median * Math.exp(sigma * z);
  return Math.random() < 0.15 ? gap + tau : gap;
}

/** What a bot asks the phone to do. Coordinates are the panel's own pixels, as `adb shell input` takes them. */
export type Gesture =
  | { type: "tap"; x: number; y: number; holdMs?: number }
  | { type: "swipe"; fromX: number; fromY: number; toX: number; toY: number; durationMs?: number }
  /** Any UTF-8 text, delivered through scrcpy's clipboard: one paste, not one key event per character. */
  | { type: "text"; text: string }
  /**
   * Several gestures in one request, played one at a time with a human gap between them.
   *
   * A bot that has to spend a round trip per gesture writes its own `adb shell input` script instead, which loses the
   * pressure envelope, the clock and the path shape. This exists so batching costs it nothing — and the gaps are drawn
   * from the same distribution a person's pauses are, because firing them back to back would be its own tell.
   */
  | { type: "batch"; steps: Gesture[] };
/**
 * Send this lane's touches through the choreographer and the pressure axis instead of scrcpy's pinned 0xffff.
 *
 * On, because the alternative is measurably a machine: a constant pressure, an interval with no jitter, and a step per
 * frame limited only by the cursor. The numbers it uses are layered — this phone's own fit, then its SoC family's, then
 * the reference priors — so a phone nobody calibrated still gets a human-shaped envelope, and the panel says which.
 */
const CHOREOGRAPHED_TOUCH = true;

/** A bot's request, checked the same way `adb shell input`'s arguments were. */
export function parseGesture(payload: unknown): Gesture | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = payload as Record<string, unknown>;
  const num = (input: unknown): number | null => (typeof input === "number" && Number.isFinite(input) ? input : null);
  if (value.type === "batch") {
    // Flat on purpose: a nested batch would let one request queue an unbounded amount of work behind a single await.
    const steps = Array.isArray(value.steps) ? value.steps : [];
    if (steps.length === 0 || steps.length > MAX_BATCH_STEPS) return null;
    const parsed: Gesture[] = [];
    for (const step of steps) {
      const one = parseGesture(step);
      if (!one || one.type === "batch") return null;
      parsed.push(one);
    }
    return { type: "batch", steps: parsed };
  }
  if (value.type === "tap") {
    const x = num(value.x);
    const y = num(value.y);
    if (x === null || y === null || x < 0 || y < 0 || x > 10_000 || y > 10_000) return null;
    const holdMs = num(value.holdMs);
    return { type: "tap", x, y, ...(holdMs !== null ? { holdMs } : {}) };
  }
  if (value.type === "text") {
    return typeof value.text === "string" && value.text.length > 0 && value.text.length <= 4_000 ? { type: "text", text: value.text } : null;
  }
  if (value.type === "swipe") {
    const fromX = num(value.fromX);
    const fromY = num(value.fromY);
    const toX = num(value.toX);
    const toY = num(value.toY);
    if (fromX === null || fromY === null || toX === null || toY === null) return null;
    return { type: "swipe", fromX, fromY, toX, toY };
  }
  return null;
}

/**
 * This lane's own server build when it is present, the pinned official one otherwise.
 *
 * The build reports a contact size (AXIS_SIZE and AXIS_TOUCH_MAJOR derived from the pressure) where the official jar
 * leaves both at zero — an axis a real digitizer always fills in, and one a target can test with a single comparison.
 * A phone without the custom jar keeps working, just without that axis.
 */
async function thisLanesServer(dataDir: string): Promise<string> {
  const custom = join(dataDir, "scrcpy", "scrcpy-server-omb-size");
  if (existsSync(custom)) return custom;
  return ensureScrcpyServer(dataDir);
}

export interface PhysicalScreenDeps {
  upgrades: Upgrades;
  /** Whether this serial is one this computer paired or adopted. */
  known(serial: string): boolean;
  dataDir: string;
  serverFile?: () => Promise<string>;
  adbPath?: () => string | null;
}

type Hud = { serial: string; close(): void };

async function deviceState(adbPath: string, serial: string): Promise<string | undefined> {
  try {
    return (await runAdb(adbPath, ["-s", serial, "get-state"])).trim();
  } catch {
    return undefined;
  }
}

function closeReason(text: string): string {
  let reason = text.slice(0, MAX_REASON_BYTES);
  while (Buffer.byteLength(reason) > MAX_REASON_BYTES) reason = reason.slice(0, -1);
  return reason;
}

const controlMessage = (held: boolean) => JSON.stringify({ type: "control", held });

function clientMessage(data: RawData, isBinary: boolean): Record<string, unknown> | undefined {
  if (isBinary) return undefined;
  try {
    const message: unknown = JSON.parse(data.toString());
    return typeof message === "object" && message !== null ? (message as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const isSide = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_VIDEO_SIDE;
const isWithin = (value: unknown, side: number): value is number => Number.isFinite(value) && (value as number) >= 0 && (value as number) < side;

/** What a client asks the phone to do, in the same shape the USB phone's stream accepts. */
function phoneInput({ type, action, x, y, w, h, key, text }: Record<string, unknown>): PhoneInput | undefined {
  if (type === "key") return typeof key === "string" && Object.hasOwn(KEYCODES, key) ? { type, key: key as keyof typeof KEYCODES } : undefined;
  if (type === "text") return typeof text === "string" && text.length >= 1 && text.length <= MAX_TEXT_LENGTH ? { type, text } : undefined;
  if (type !== "touch" || (action !== "down" && action !== "move" && action !== "up")) return undefined;
  if (!isSide(w) || !isSide(h) || !isWithin(x, w) || !isWithin(y, h)) return undefined;
  return { type, action, x: Math.floor(x), y: Math.floor(y), w, h };
}

export function createPhysicalScreenRoutes(deps: PhysicalScreenDeps): {
  route: RouteHandler;
  /** Plays a bot's gesture through the choreographer; false when the phone cannot take it right now. */
  gesture(serial: string, asked: Gesture): Promise<boolean>;
  closeAll(): Promise<void>;
} {
  const adbPath = deps.adbPath ?? (() => resolveAdbPath());
  const hub = createPhoneScreenHub({
    adbPath,
    serverFile: deps.serverFile ?? (() => thisLanesServer(deps.dataDir)),
  });
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: MAX_MESSAGE_BYTES });
  const streams = new Map<WebSocket, Hud>();
  const holds = new Map<string, PhoneHold>();
  deps.upgrades.route((path) => STREAM.test(path));

  const holdFor = (serial: string): PhoneHold => {
    let hold = holds.get(serial);
    if (!hold) {
      // One hold per phone: two real phones must never wait on each other. Lifting fingers is hub-wide because the hub
      // tracks each viewer's press; at most one phone is being touched at a time, so the extra lift does nothing.
      hold = createPhoneHold({ onChange: (held) => { if (!held) hub.liftAll(); broadcast(serial, held); } });
      holds.set(serial, hold);
    }
    return hold;
  };

  const broadcast = (serial: string, held: boolean) => {
    for (const [ws, hud] of streams) {
      if (hud.serial === serial && ws.readyState === WebSocket.OPEN) ws.send(controlMessage(held));
    }
  };

  /**
   * A session nobody watches, so a bot's gesture does not depend on someone having the panel open.
   *
   * scrcpy must be running on the phone for any control message to land, and it only runs while a viewer is attached.
   * This attaches an invisible one and keeps it for a while: opening scrcpy costs a push, a forward and a process start,
   * which is far more than the gesture itself.
   */
  const idle = new Map<string, { viewer: { send: () => void; close: () => void; buffered: () => number }; leave: () => void; lastAt: number; frames: () => number }>();
  const IDLE_MS = 3 * 60_000;

  function ensureHeadless(serial: string) {
    const kept = idle.get(serial);
    if (kept) {
      kept.lastAt = Date.now();
      return kept;
    }
    // The viewer counts what the hub pushes to it: the first push means a picture exists, which is the moment the
    // server's controller listens — sending a report before that lands on a socket nothing reads yet.
    let frames = 0;
    const viewer = { send: () => { frames += 1; }, close: () => {}, buffered: () => 0 };
    const entry = { viewer, leave: hub.watch(serial, viewer), lastAt: Date.now(), frames: () => frames };
    idle.set(serial, entry);
    return entry;
  }

  /**
   * The video's size, once a picture has actually arrived.
   *
   * A session packet carries the size before the encoder has produced anything; a control message written then is
   * silently lost. Waiting for the first key frame is what makes a gesture land.
   */
  async function waitForPicture(serial: string, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const size = hub.videoSize(serial);
      const picture = (idle.get(serial)?.frames() ?? 0) > 0;
      if (size && picture) return size;
      if (Date.now() >= deadline) return undefined;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const releaseIdle = () => {
    const now = Date.now();
    for (const [serial, entry] of idle) {
      if (now - entry.lastAt < IDLE_MS) continue;
      entry.leave();
      idle.delete(serial);
    }
  };

  const route: RouteHandler = async ({ req, res, path, method, auth, json, readBody }: RouteContext) => {
    const botGesture = BOT_GESTURE.exec(path);
    if (botGesture) {
      if (!androidAllowed(auth)) return json(res, 403, { error: "Only OpenMausBot on this computer can drive a real phone." });
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const botId = decodeURIComponent(botGesture[1]!);
      const bound = sharedPhysicalPhones().serialFor(botId);
      if (!bound) return json(res, 404, { error: "That bot has no real phone bound to it" });
      const asked = parseGesture(await readBody(req, 4_096).catch(() => null));
      if (!asked) return json(res, 400, { error: "Invalid gesture" });
      // A refusal here is not an error the bot has to handle: its driver falls back to `adb shell input`.
      return (await playGesture(bound, asked))
        ? json(res, 200, { ok: true })
        : json(res, 409, { error: "The phone could not take that gesture right now" });
    }

    /** Answers with a status and a line of text, and returns nothing, so the handler's own return type stays void. */
    const stop = (status: number, reason?: string): void => {
      res.setHeader("cache-control", "no-store");
      if (reason === undefined) res.writeHead(status).end();
      else res.writeHead(status).end(reason);
    };
    const serial = STREAM.exec(path)?.[1];
    if (!serial) return PASS;
    res.setHeader("cache-control", "no-store");
    if (method !== "GET") return stop(405);
    const wanted = decodeURIComponent(serial);
    if (!isPhysicalSerial(wanted)) return stop(404);
    if (!deps.known(wanted)) return stop(404);
    const pending = deps.upgrades.pending(req);
    if (!pending) return stop(426);
    if (!isSameOrigin(req)) return stop(403);
    const adb = adbPath();
    if (!adb) return stop(409, ADB_MISSING);
    const state = await deviceState(adb, wanted);
    if (state !== "device") {
      return stop(409, state === "unauthorized"
        ? "Unlock the phone and accept Allow USB debugging"
        : `The Android device is ${state ?? "not connected"}`);
    }
    if (pending.socket.destroyed) return;
    pending.release();
    const hold = holdFor(wanted);
    sockets.handleUpgrade(req, pending.socket, pending.head, (ws) => {
      let leave = () => {};
      const close = (code: number, reason: string) => {
        leave();
        try { ws.close(code, closeReason(reason)); } catch { ws.terminate(); }
      };
      ws.on("error", () => leave());
      streams.set(ws, { serial: wanted, close: () => close(STREAM_CLOSE.gone, NO_LONGER_AVAILABLE) });
      hold.watched(true);
      ws.send(controlMessage(hold.held));
      const viewer = {
        send: (kind: keyof typeof TAG, data: Buffer) => ws.send(Buffer.concat([TAG[kind], data])),
        close,
        buffered: () => ws.bufferedAmount,
      };
      leave = hub.watch(wanted, viewer);
      const stream = CHOREOGRAPHED_TOUCH
        ? createTouchStream({
            send: (message) => hub.sendRaw(wanted, message),
            control: () => {
              const size = hub.videoSize(wanted);
              return size ? { w: size.width, h: size.height } : undefined;
            },
          })
        : null;
      const stillAllowed = () => {
        if (deps.known(wanted)) return true;
        close(STREAM_CLOSE.gone, NO_LONGER_AVAILABLE);
        return false;
      };
      const recheck = setInterval(stillAllowed, RECHECK_MS);
      recheck.unref();
      ws.on("message", (data, isBinary) => {
        const message = clientMessage(data, isBinary);
        if (!message || ws.readyState !== WebSocket.OPEN || !stillAllowed()) return;
        if (message.type === "take") return hold.take();
        if (message.type === "handBack") return hold.release();
        const input = phoneInput(message);
        if (!input || !hold.held) return;
        hold.used();
        if (stream && input.type === "touch") {
          if (input.action === "down") {
            stream.down(input.x, input.y);
            return;
          }
          if (input.action === "move") stream.move(input.x, input.y);
          else stream.up(input.x, input.y);
          return;
        }
        hub.input(wanted, viewer, input);
      });
      let answered = true;
      const ping = setInterval(() => {
        if (!answered) return ws.terminate();
        answered = false;
        ws.ping();
      }, PING_MS);
      ping.unref();
      ws.on("pong", () => { answered = true; });
      ws.once("close", () => {
        clearInterval(recheck);
        clearInterval(ping);
        // A finger left down stays down on the phone: lift it before the session goes.
        stream?.cancel();
        leave();
        streams.delete(ws);
        if (![...streams.values()].some((hud) => hud.serial === wanted)) {
          hold.watched(false);
          hold.release();
        }
      });
    });
    res.detachSocket(pending.socket);
  };

  /**
   * Plays one gesture through the choreographer rather than `adb shell input`.
   *
   * A bot is the only operator this lane exists for: a person who wants to touch the phone picks it up. So this is the
   * path that has to look human — a press of a human length, a minimum-jerk swipe with the overshoot a hand makes, the
   * pressure envelope, and the report clock. False means "not now": unknown phone, no profile, no picture, or a person
   * holding it. A bot must never fight a person for the phone.
   */
  // Phones whose scrcpy control channel accepts writes and drops them: the session streams video but no touch lands.
  // Probed once per session with a screenshot before and after a tap; after that every gesture takes the adb path,
  // which is slower but actually moves the screen.
  const controlBroken = new Set<string>();
  const controlProven = new Set<string>();

  const screenHash = async (serial: string): Promise<string> => {
    const path = adbPath();
    if (!path) return "";
    const png = await runAdb(path, ["-s", serial, "exec-out", "screencap", "-p"]).catch(() => "");
    return createHash("sha1").update(png).digest("hex");
  };

  async function playGesture(serial: string, asked: Gesture): Promise<boolean> {
    if (!deps.known(serial)) return false;
    if (holds.get(serial)?.held) return false;
    // A phone whose control channel was proven dead: answer false so the caller takes the adb path at once.
    if (controlBroken.has(serial)) return false;
    // Text needs no profile and no plan: scrcpy's clipboard carries the whole string in one message, where a key event
    // per character (what `adb shell input text` degrades to on a phone without a paste path) takes seconds.
    if (asked.type === "text") {
      // Try the scrcpy clipboard paste first: it is one message and carries any UTF-8. Even when the phone does not
      // paste by itself, the SET half still leaves the text on the clipboard, which the paste key below then delivers.
      const written = hub.sendRaw(serial, textMessage(asked.text));
      if (written) {
        await new Promise((resolve) => setTimeout(resolve, 350));
        // The copy_key=1 paste usually lands here; when the field stayed empty (some apps ignore it), the phone's own
        // paste key pastes what the message set. One keyevent, still no per-letter typing.
        await runAdb(adbPath() ?? "", ["-s", serial, "shell", "input", "keyevent", "279"]).catch(() => undefined);
        releaseIdle();
        return true;
      }
      ensureHeadless(serial);
      const picture = await waitForPicture(serial);
      if (!picture) return false;
      const retried = hub.sendRaw(serial, textMessage(asked.text));
      releaseIdle();
      return retried;
    }
    if (asked.type === "batch") {
      const measured = await sharedPhysicalPhones().profile(serial);
      for (let index = 0; index < asked.steps.length; index += 1) {
        // A person does not fire actions back to back; the pause is part of the shape.
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, humanGap(measured?.kinematics.kinematics)));
        if (!(await playGesture(serial, asked.steps[index]!))) return false;
      }
      return true;
    }
    const measured = await sharedPhysicalPhones().profile(serial);
    const panel = measured?.profile.panel;
    const kinematics = measured?.kinematics.kinematics;
    if (!panel || !kinematics) return false;
    ensureHeadless(serial);
    const size = await waitForPicture(serial);
    if (!size) return false;
    // A bot speaks the panel's own pixels, the way `adb shell input` does; a scrcpy report is in video pixels.
    const toVideo = (x: number, y: number) => ({
      x: panel.w > 0 ? (x * size.width) / panel.w : x,
      y: panel.h > 0 ? (y * size.height) / panel.h : y,
    });
    const rng = Math.random;
    let sent = 0;
    // The "before" of the one probe this phone gets: a screenshot the tap must change.
    const before = asked.type === "tap" && !controlProven.has(serial) && !controlBroken.has(serial)
      ? await screenHash(serial)
      : undefined;
    const specs = asked.type === "tap"
      ? planPress(toVideo(asked.x, asked.y), asked.holdMs ?? pressMs(kinematics, rng), kinematics)
      : planSwipeWithOvershoot(toVideo(asked.fromX, asked.fromY), toVideo(asked.toX, asked.toY), { w: size.width, h: size.height }, kinematics, rng);
    const backend = scrcpyTouchBackend({      // Count what actually left: a report the hub refused (no session) must not read as a gesture that happened.
      send: (message: Buffer) => {
        const written = hub.sendRaw(serial, message);
        if (written) sent += 1;
        return written;
      },
      control: () => ({ w: size.width, h: size.height }),
    });
    await backend.open();
    try {
      await backend.play(specs);
    } finally {
      await backend.close();
      releaseIdle();
    }
    // A tap is a press and a lift; anything less than two reports reached nothing.
    if (sent < 2) return false;
    // Proof that it landed: the screen moved. One screenshot pair per phone, once, because a session that silently
    // drops control writes looks exactly like a working one from this side.
    if (asked.type === "tap" && !controlBroken.has(serial) && !controlProven.has(serial)) {
      const after = await screenHash(serial);
      // Two empty hashes are a failed capture, not an unchanged screen: only a real pair can prove the channel dead.
      if (before && after && after === before) {
        controlBroken.add(serial);
        return false;
      }
      if (before && after) controlProven.add(serial);
    }
    return true;
  }

  // The unit-operation engine replays its steps through this same session, so a flow never opens a second one.
  setFlowPlayer(async (serial, steps) => {
    const played = await playGesture(serial, { type: "batch", steps: steps as Gesture[] });
    if (played) return;
    // The control channel answered false: this phone's scrcpy session accepts writes and drops them (video keeps
    // playing). The screen still moves for `input`, so the flow replays its steps that way rather than failing whole.
    const path = adbPath();
    if (!path) throw new Error("Android platform tools are unavailable, so the flow cannot fall back to adb input");
    for (const step of steps) {
      if (step.type === "tap") {
        await runAdb(path, ["-s", serial, "shell", "input", "tap", String(Math.round(step.x)), String(Math.round(step.y))]);
      } else if (step.type === "swipe") {
        await runAdb(path, ["-s", serial, "shell", "input", "swipe",
          String(Math.round(step.fromX)), String(Math.round(step.fromY)),
          String(Math.round(step.toX)), String(Math.round(step.toY)), String(Math.round(step.durationMs ?? 260))]);
      } else {
        // Text: scrcpy's clipboard paste is the only path that carries UTF-8 in one call, but its control channel is
        // not always writable. `cmd clipboard` does not exist on MIUI, so the fallback is the paste key over whatever
        // the scrcpy message already set on the clipboard — and for ASCII, `input text` needs no clipboard at all.
        if (step.type !== "text") throw new Error("this step has no adb path");
        if (/^[\x20-\x7e]*$/.test(step.text) && step.text.length > 0) {
          await runAdb(path, ["-s", serial, "shell", "input", "text", step.text.replaceAll(" ", "%s")]);
        } else {
          await runAdb(path, ["-s", serial, "shell", "input", "keyevent", "279"]);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  });

  return {
    route,
    gesture: playGesture,
    async closeAll() {
      setFlowPlayer(null);
      for (const entry of idle.values()) entry.leave();
      idle.clear();
      for (const hud of streams.values()) hud.close();
      streams.clear();
      for (const hold of holds.values()) hold.stop();
      holds.clear();
      await hub.closeAll();
    },
  };
}
