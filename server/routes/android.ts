// /api/android: the same Android screen the desktop shell shows in its Computer panel, for a browser on this computer.
// The desktop build drives adb over its preload bridge (electron/android-device.mjs); a browser has no bridge, so this
// route hands the panel status, frames and input over HTTP instead. adb itself is already first-party code: the work
// goes through server/drivers/phone-proxy.ts, the same functions the android_* MCP tools call.
//
// Loopback only. adb can type into and tap anything the phone shows, so a Cloud home, a hosted workspace, or a
// browser pointed at this machine from elsewhere never reaches it — the same boundary electron's trustedMainFrame
// draws for the desktop window.
import { KEYCODES, connectedDevices, onDevice, readySerial, resolveAdbPath } from "../drivers/phone-proxy.ts";
import type { AndroidInstanceState } from "../android-instances.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

const STATUS = "/api/android/status";
const FRAME = /^\/api\/android\/frame\/(.+)$/;
const INPUT = /^\/api\/android\/input\/(.+)$/;
/** A per-bot phone is addressed under its bot, so one bot's panel never reaches another's container. */
const BOT_STATUS = /^\/api\/bots\/([^/]+)\/android\/status$/;
const BOT_START = /^\/api\/bots\/([^/]+)\/android\/start$/;
const BOT_STOP = /^\/api\/bots\/([^/]+)\/android\/stop$/;
const BOT_FRAME = /^\/api\/bots\/([^/]+)\/android\/frame\/(.+)$/;
const BOT_INPUT = /^\/api\/bots\/([^/]+)\/android\/input\/(.+)$/;

const ONLY_THIS_COMPUTER = "Only OpenMausBot on this computer can control the Android screen.";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A frame is a full screenshot; the desktop shell reads one every 850ms while the tab is open. */
const FRAME_TIMEOUT_MS = 8_000;
const INPUT_TIMEOUT_MS = 6_000;
const MAX_TEXT = 64;
const SAFE_TEXT = /^[A-Za-z0-9 _.,@-]+$/;

/** The desktop shell trusts its own window; over HTTP the equivalent is the person's own browser on this machine.
 * A `service`-trust loopback caller is refused: that is a MausBot Cloud home, a hosted workspace, or a deliberate
 * OMB_LOOPBACK_TRUST=service (see request-auth's trust resolution), where the machine is not the person's own.
 * A paired phone's companion loopback keeps its admin scopes and is allowed, like the desktop window. */
export function androidAllowed(auth: RequestAuth): boolean {
  return auth.kind === "loopback" && auth.trust !== "service";
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const unit = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null);
const dimension = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 100 && value <= 10_000 ? Math.round(value) : null);

/** One tap/swipe/key/text from the panel's unit coordinates, in the same shape electron applies. */
export async function adbDeviceInput(serial: string, payload: unknown): Promise<void> {
  if (!isRecord(payload)) throw new Error("Invalid Android input");
  const width = dimension(payload.width);
  const height = dimension(payload.height);
  const point = (x: unknown, y: unknown): [number, number] => {
    const unitX = unit(x);
    const unitY = unit(y);
    if (unitX === null || unitY === null || width === null || height === null) throw new Error("Invalid Android coordinates");
    return [Math.round(unitX * width), Math.round(unitY * height)];
  };
  if (payload.type === "tap") {
    const [x, y] = point(payload.x, payload.y);
    await onDevice(serial, ["shell", "input", "tap", String(x), String(y)], false);
    return;
  }
  if (payload.type === "swipe") {
    const [fromX, fromY] = point(payload.fromX, payload.fromY);
    const [toX, toY] = point(payload.toX, payload.toY);
    const duration = typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)
      ? Math.max(80, Math.min(1_500, Math.round(payload.durationMs)))
      : 260;
    await onDevice(serial, ["shell", "input", "swipe", String(fromX), String(fromY), String(toX), String(toY), String(duration)], false);
    return;
  }
  if (payload.type === "key") {
    const keycode = KEYCODES[String(payload.key ?? "").toLowerCase()];
    if (!keycode) throw new Error("Unsupported Android key");
    await onDevice(serial, ["shell", "input", "keyevent", keycode], false);
    return;
  }
  if (payload.type === "text") {
    const value = typeof payload.text === "string" ? payload.text : "";
    if (!value || value.length > MAX_TEXT || !SAFE_TEXT.test(value)) {
      throw new Error("Android text currently supports letters, numbers, spaces, and basic punctuation");
    }
    await onDevice(serial, ["shell", "input", "text", value.replaceAll(" ", "%s")], false);
    return;
  }
  throw new Error("Unsupported Android input");
}

/** The per-bot manager, injected so tests drive it without docker or WSL. */
export interface AndroidBotPhones {
  state(botId: string): Promise<AndroidInstanceState>;
  ensure(botId: string): Promise<AndroidInstanceState>;
  stop(botId: string): Promise<void>;
  touch(botId: string): void;
}

export function createAndroidRoutes(phones?: AndroidBotPhones): RouteHandler {
  /** A bot may only drive the phone the manager hands its own bot id. */
  async function botSerial(botId: string): Promise<string> {
    if (!phones) throw new Error("Per-bot Android phones are unavailable on this server");
    phones.touch(botId);
    return (await phones.ensure(botId)).serial;
  }

  return async ({ req, res, path, method, auth, json, readBody }: RouteContext): Promise<typeof PASS | void> => {
    const scoped = path.startsWith("/api/bots/") && path.includes("/android/");
    if (!path.startsWith("/api/android/") && !scoped) return PASS;
    if (!androidAllowed(auth)) return json(res, 403, { error: ONLY_THIS_COMPUTER });
    res.setHeader("Cache-Control", "no-store");

    if (scoped) {
      const status = BOT_STATUS.exec(path);
      if (status && method === "GET") {
        if (!phones) return json(res, 200, { available: false, reasonCode: "adb-unavailable", devices: [] });
        const botId = decodeURIComponent(status[1]!);
        // The panel polls this while it is on screen, so a status read counts as using the phone.
        phones.touch(botId);
        try {
          const instance = await phones.state(botId);
          return json(res, 200, {
            available: true,
            devices: [{ serial: instance.serial, state: instance.ready ? "device" : "offline", connection: "network", model: "ReDroid (this bot's phone)" }],
            container: instance.container,
            running: instance.status === "running",
          });
        } catch (error) {
          return json(res, 200, { available: false, reasonCode: "adb-failed", message: error instanceof Error ? error.message : String(error), devices: [] });
        }
      }

      const start = BOT_START.exec(path);
      if (start && method === "POST") {
        try {
          const instance = await phones!.ensure(decodeURIComponent(start[1]!));
          return json(res, 200, { ok: instance.ready, serial: instance.serial, ready: instance.ready });
        } catch (error) {
          return json(res, 503, { error: error instanceof Error ? error.message : String(error) });
        }
      }

      const stop = BOT_STOP.exec(path);
      if (stop && method === "POST") {
        try {
          await phones!.stop(decodeURIComponent(stop[1]!));
          return json(res, 200, { ok: true });
        } catch (error) {
          return json(res, 503, { error: error instanceof Error ? error.message : String(error) });
        }
      }

      const frame = BOT_FRAME.exec(path);
      if (frame && method === "GET") {
        try {
          const serial = await botSerial(decodeURIComponent(frame[1]!));
          const png = await onDevice(serial, ["exec-out", "screencap", "-p"], true);
          if (png.length < 1_024 || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
            return json(res, 502, { error: "The Android device returned an invalid screen capture" });
          }
          res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
          res.end(png);
        } catch (error) {
          return json(res, 503, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }

      const input = BOT_INPUT.exec(path);
      if (input && method === "POST") {
        if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) {
          return json(res, 415, { error: "JSON required" });
        }
        try {
          const serial = await botSerial(decodeURIComponent(input[1]!));
          await adbDeviceInput(serial, await readBody(req, 4_096));
          return json(res, 200, { ok: true });
        } catch (error) {
          return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      return json(res, 404, { error: "not found" });
    }

    if (path === STATUS && method === "GET") {
      if (!resolveAdbPath()) return json(res, 200, { available: false, reasonCode: "adb-unavailable", devices: [] });
      try {
        const devices = await connectedDevices();
        return json(res, 200, { available: true, devices });
      } catch (error) {
        return json(res, 200, { available: false, reasonCode: "adb-failed", message: error instanceof Error ? error.message : String(error), devices: [] });
      }
    }

    const frame = FRAME.exec(path);
    if (frame && method === "GET") {
      const serial = decodeURIComponent(frame[1]!);
      try {
        const ready = await readySerial(serial);
        const png = await onDevice(ready, ["exec-out", "screencap", "-p"], true);
        if (png.length < 1_024 || !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
          return json(res, 502, { error: "The Android device returned an invalid screen capture" });
        }
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        res.end(png);
      } catch (error) {
        return json(res, 404, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    const input = INPUT.exec(path);
    if (input && method === "POST") {
      if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) {
        return json(res, 415, { error: "JSON required" });
      }
      const serial = decodeURIComponent(input[1]!);
      try {
        const ready = await readySerial(serial);
        await adbDeviceInput(ready, await readBody(req, 4_096));
        return json(res, 200, { ok: true });
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }

    return json(res, 404, { error: "not found" });
  };
}

export const ANDROID_FRAME_TIMEOUT_MS = FRAME_TIMEOUT_MS;
export const ANDROID_INPUT_TIMEOUT_MS = INPUT_TIMEOUT_MS;
