// /api/android: the same Android screen the desktop shell shows in its Computer panel, for a browser on this computer.
// The desktop build drives adb over its preload bridge (electron/android-device.mjs); a browser has no bridge, so this
// route hands the panel status, frames and input over HTTP instead. adb itself is already first-party code: the work
// goes through server/drivers/phone-proxy.ts, the same functions the android_* MCP tools call.
//
// Loopback only. adb can type into and tap anything the phone shows, so a Cloud home, a hosted workspace, or a
// browser pointed at this machine from elsewhere never reaches it — the same boundary electron's trustedMainFrame
// draws for the desktop window.
import { KEYCODES, connectedDevices, onDevice, readySerial, resolveAdbPath } from "../drivers/phone-proxy.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

const STATUS = "/api/android/status";
const FRAME = /^\/api\/android\/frame\/(.+)$/;
const INPUT = /^\/api\/android\/input\/(.+)$/;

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

export function createAndroidRoutes(): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }: RouteContext): Promise<typeof PASS | void> => {
    if (!path.startsWith("/api/android/")) return PASS;
    if (!androidAllowed(auth)) return json(res, 403, { error: ONLY_THIS_COMPUTER });
    res.setHeader("Cache-Control", "no-store");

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
