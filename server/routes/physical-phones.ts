// /api/physical-phones: the real phone beside a bot's own container — who is plugged in, who is paired, and which bot
// owns which phone. adb does the work through server/physical-phones.ts; this file is the HTTP shape of it.
//
// Loopback only, like the bots' Android routes: adb can type into and tap anything the phone shows.
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";
import { androidAllowed } from "./android.ts";
import { isPairRequest, isPhysicalSerial, sharedPhysicalPhones, type PhysicalPhones } from "../physical-phones.ts";

const ONLY_THIS_COMPUTER = "Only OpenMausBot on this computer can connect a real phone.";
const LIST = "/api/physical-phones";
const RESCAN = "/api/physical-phones/rescan";
const CONNECT = "/api/physical-phones/connect";
const PAIR = "/api/physical-phones/pair";
const PHONE = /^\/api\/physical-phones\/([\w.:-]{1,64})$/;
const BOTS = /^\/api\/physical-phones\/([\w.:-]{1,64})\/bots$/;
const SUSPEND = /^\/api\/physical-phones\/([\w.:-]{1,64})\/suspend$/;
const LABEL = /^\/api\/physical-phones\/([\w.:-]{1,64})\/label$/;
const PROFILE = /^\/api\/physical-phones\/([\w.:-]{1,64})\/profile$/;
const CALIBRATE = /^\/api\/physical-phones\/([\w.:-]{1,64})\/calibrate$/;
const KEY = /^\/api\/physical-phones\/([\w.:-]{1,64})\/key$/;
const BIND = /^\/api\/bots\/([^/]+)\/physical-phone$/;
const MAX_BODY = 4_096;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createPhysicalPhoneRoutes(phones: PhysicalPhones): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }: RouteContext): Promise<typeof PASS | void> => {
    const scoped = BIND.test(path);
    if (!path.startsWith("/api/physical-phones") && !scoped) return PASS;
    // The screen stream is another module's route. Claiming it here would answer its upgrade with JSON, and because
    // this handler runs first in ROUTES the stream would never be reached.
    if (path.endsWith("/stream")) return PASS;
    if (!androidAllowed(auth)) return json(res, 403, { error: ONLY_THIS_COMPUTER });
    res.setHeader("cache-control", "no-store");

    const body = async (): Promise<Record<string, unknown>> => {
      if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) throw new Error("JSON required");
      const parsed: unknown = await readBody(req, MAX_BODY);
      if (!isRecord(parsed)) throw new Error("Invalid request");
      return parsed;
    };

    if (path === LIST && method === "GET") {
      try {
        return json(res, 200, await phones.list());
      } catch (error) {
        return json(res, 200, { available: false, reasonCode: "adb-failed", message: text(error), phones: [] });
      }
    }

    if (path === RESCAN && method === "POST") {
      try {
        return json(res, 200, { ok: true, ...(await phones.rescan()) });
      } catch (error) {
        return json(res, 200, { ok: false, available: false, reasonCode: "adb-failed", message: text(error), phones: [] });
      }
    }

    if (path === CONNECT && method === "POST") {
      try {
        const payload = await body();
        const serial = typeof payload.serial === "string" ? payload.serial : "";
        const address = typeof payload.address === "string" ? payload.address : "";
        if (serial) return json(res, 200, { ok: true, phone: await phones.adopt(serial) });
        if (address) return json(res, 200, { ok: true, phone: await phones.connect(address) });
        return json(res, 400, { error: "Name the phone's serial or its wireless address" });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    if (path === PAIR && method === "POST") {
      try {
        const payload = await body();
        if (!isPairRequest(payload)) return json(res, 400, { error: "Enter the phone's IP address, both ports, and the six-digit code" });
        return json(res, 200, { ok: true, phone: await phones.pair(payload) });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    const key = KEY.exec(path);
    if (key && method === "POST") {
      try {
        const serial = decodeURIComponent(key[1]!);
        if (!isPhysicalSerial(serial)) return json(res, 400, { error: "That is not an Android serial" });
        const payload = await body().catch(() => ({}) as Record<string, unknown>);
        const name = String(payload.name ?? "");
        if (name !== "back" && name !== "home" && name !== "recent") return json(res, 400, { error: "Unknown Android key" });
        await phones.key(serial, name);
        return json(res, 200, { ok: true });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }
    const calibrate = CALIBRATE.exec(path);
    if (calibrate && method === "POST") {
      try {
        const serial = decodeURIComponent(calibrate[1]!);
        if (!isPhysicalSerial(serial)) return json(res, 400, { error: "That is not an Android serial" });
        const payload = await body().catch(() => ({}) as Record<string, unknown>);
        const seconds = typeof payload.seconds === "number" && Number.isFinite(payload.seconds) ? payload.seconds : undefined;
        return json(res, 200, { ok: true, ...(await phones.calibrate(serial, seconds)) });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    const profile = PROFILE.exec(path);
    if (profile && method === "GET") {
      try {
        const serial = decodeURIComponent(profile[1]!);
        if (!isPhysicalSerial(serial)) return json(res, 400, { error: "That is not an Android serial" });
        const answer = await phones.profile(serial);
        // A phone that did not answer gets no profile rather than an empty one that looks like a panel with no axes.
        if (!answer) return json(res, 404, { error: "That phone did not answer" });
        return json(res, 200, answer);
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    const suspended = SUSPEND.exec(path);
    if (suspended && method === "POST") {
      try {
        const payload = await body();
        const serial = decodeURIComponent(suspended[1]!);
        if (!isPhysicalSerial(serial)) return json(res, 400, { error: "That is not an Android serial" });
        await phones.suspend(serial, payload.suspended !== false);
        return json(res, 200, { ok: true });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    const label = LABEL.exec(path);
    if (label && method === "POST") {
      try {
        const payload = await body();
        const serial = decodeURIComponent(label[1]!);
        if (!isPhysicalSerial(serial)) return json(res, 400, { error: "That is not an Android serial" });
        const name = typeof payload.label === "string" ? payload.label : null;
        await phones.rename(serial, name);
        return json(res, 200, { ok: true });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    const phone = PHONE.exec(path);
    if (phone && method === "DELETE") {
      try {
        const serial = decodeURIComponent(phone[1]!);
        if (!isPhysicalSerial(serial)) return json(res, 400, { error: "That is not an Android serial" });
        await phones.remove(serial);
        return json(res, 200, { ok: true });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    const bind = BIND.exec(path);
    // What this bot may drive. The panel asks before it offers a phone tab, so a bot with no phone shows none.
    if (bind && method === "GET") {
      try {
        const botId = decodeURIComponent(bind[1]!);
        return json(res, 200, { serial: phones.serialFor(botId) });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    if (bind && method === "POST") {
      try {
        const payload = await body();
        const botId = decodeURIComponent(bind[1]!);
        const serial = typeof payload.serial === "string" ? payload.serial : null;
        await phones.bind(botId, serial);
        return json(res, 200, { ok: true });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    const bots = BOTS.exec(path);
    if (bots && (method === "PUT" || method === "GET")) {
      try {
        const serial = decodeURIComponent(bots[1]!);
        if (!isPhysicalSerial(serial)) return json(res, 400, { error: "That is not an Android serial" });
        if (method === "GET") {
          const listed = (await phones.list()).phones.find((entry) => entry.serial === serial);
          return json(res, 200, { bots: listed?.boundBotIds ?? [] });
        }
        const payload = await body();
        const ids = Array.isArray(payload.bots) ? payload.bots.filter((id): id is string => typeof id === "string") : [];
        const entry = await phones.bindBots(serial, ids);
        return json(res, 200, { ok: true, bots: entry.boundBotIds });
      } catch (error) {
        return json(res, 400, { error: text(error) });
      }
    }

    return json(res, 404, { error: "not found" });
  };
}

/** Registered through server/routes/table.ts, so this module needs no wiring in index.ts. */
let shared: RouteHandler | null = null;

export const physicalPhoneRoutes: RouteHandler = (ctx) => {
  shared ??= createPhysicalPhoneRoutes(sharedPhysicalPhones());
  return shared(ctx);
};
