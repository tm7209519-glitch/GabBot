// The computers's own real phones: discovered through adb, remembered in a registry, and bound to at most one bot each.
//
// This is a second lane beside the per-bot containers (server/android-instances.ts). Their serials never collide — a
// container answers on the 172.31 bridge, a real phone on a cable or on its own LAN address — so both can run at once.
//
// All adb calls go through the injected `adb` (the same runAdb the MCP phone tools use), so a test drives this without a
// phone and without a subprocess.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PairRequest, PhysicalLink, PhysicalPhone, PhysicalPhoneState, PhysicalPhonesAnswer } from "../shared/physical-phones.ts";
import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { parseDevices, resolveAdbPath, runAdb, type Device } from "./drivers/phone-proxy.ts";
import { capabilityOf, parseDeviceProfile, type Capability, type DeviceProfile } from "./physical/device-profile.ts";
import { adbCollector, storeCalibration, DEFAULT_CALIBRATION_SECONDS, type CalibrationResult, type Collector } from "./physical/calibrate-live.ts";
import { SCRCPY_TOUCH_CAPS } from "./physical/inject/backend.ts";
import { fileLookup, resolveKinematics, type ResolvedKinematics } from "./physical/kinematics.ts";

type Adb = (args: string[], options?: { timeoutMs?: number }) => Promise<Buffer>;

const LIST_TIMEOUT_MS = 8_000;
const PAIR_TIMEOUT_MS = 25_000;
const ANDROID_KEPT_MS = 10 * 60_000;
const PROFILE_KEPT_MS = 10 * 60_000;

/** What a phone answered about itself, and the numbers its touch layer will use. */
export type PhoneProfile = {
  profile: DeviceProfile;
  capability: Capability;
  kinematics: ResolvedKinematics;
};

/** One remembered phone. Nothing here is a person's secret: a serial, an address and which bot it belongs to. */
export type PhysicalRegistryEntry = {
  serial: string;
  link: PhysicalLink;
  label?: string;
  address?: string;
  pairedAt: string;
  firstUsedAt: string;
  lastSeenAt: string;
  /** The bots that use this phone. One phone can drive several bots; a bot uses the first phone it is listed on. */
  boundBotIds: string[];
  suspended?: boolean;
};

type Registry = { phones: PhysicalRegistryEntry[] };

export interface PhysicalPhonesDeps {
  dataFile?: string;
  adb?: Adb;
  adbPath?: () => string | null;
  now?: () => number;
  /** Reads a capture from the phone; the real one runs `adb shell getevent -lt`. */
  collect?: Collector;
}

/** A serial reaches adb only as an argument, but it must still be a serial and never a flag or a path. */
const SERIAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const MDNS_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}\.local$/;
const PAIR_CODE = /^\d{6}$/;
const PORT = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65_535 ? value : null;

export const isPhysicalSerial = (serial: string): boolean => SERIAL.test(serial) && !serial.startsWith("-");

/** A host a person typed: an address literal, or a `.local` name. Never a hostname that needs DNS to mean something. */
export function isPhysicalHost(host: string): boolean {
  return IPV4.test(host) || MDNS_NAME.test(host) || /^[0-9a-f:]+$/i.test(host);
}

export function isPairRequest(value: unknown): value is PairRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { host, port, pairPort, code } = value as Record<string, unknown>;
  return typeof host === "string" && isPhysicalHost(host) &&
    PORT(port) !== null && PORT(pairPort) !== null &&
    typeof code === "string" && PAIR_CODE.test(code);
}

function readRegistry(file: string): Registry {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { phones: [] };
    const phones = (parsed as { phones?: unknown }).phones;
    if (!Array.isArray(phones)) return { phones: [] };
    const kept: PhysicalRegistryEntry[] = [];
    for (const raw of phones) {
      if (!raw || typeof raw !== "object") continue;
      const entry = raw as Record<string, unknown>;
      if (typeof entry.serial !== "string" || !isPhysicalSerial(entry.serial)) continue;
      if (entry.link !== "usb" && entry.link !== "wifi") continue;
      kept.push({
        serial: entry.serial,
        link: entry.link,
        ...(typeof entry.label === "string" && entry.label ? { label: entry.label } : {}),
        ...(typeof entry.address === "string" && entry.address ? { address: entry.address } : {}),
        pairedAt: typeof entry.pairedAt === "string" ? entry.pairedAt : new Date(0).toISOString(),
        firstUsedAt: typeof entry.firstUsedAt === "string" ? entry.firstUsedAt : new Date(0).toISOString(),
        lastSeenAt: typeof entry.lastSeenAt === "string" ? entry.lastSeenAt : new Date(0).toISOString(),
        // `boundBotId` is one bot from the older file; reading it keeps a phone the person already bound from going free.
        boundBotIds: Array.isArray(entry.boundBotIds)
          ? entry.boundBotIds.filter((id): id is string => typeof id === "string" && id.length > 0)
          : typeof entry.boundBotId === "string" && entry.boundBotId ? [entry.boundBotId] : [],
        ...(entry.suspended === true ? { suspended: true } : {}),
      });
    }
    return { phones: kept };
  } catch {
    return { phones: [] };
  }
}

function writeRegistry(file: string, registry: Registry): void {
  try {
    writeFileAtomic(file, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
  } catch {}
}

/** The adb state of one phone, and how sure we are that it is the same phone as last time. */
function stateOf(device: Device | undefined): PhysicalPhoneState {
  if (!device) return "offline";
  if (device.state === "device") return "device";
  if (device.state === "unauthorized") return "unauthorized";
  return "unknown";
}

export function createPhysicalPhones(deps: PhysicalPhonesDeps = {}) {
  const file = deps.dataFile ?? join(DATA_DIR, "physical-phones.json");
  const adb: Adb = deps.adb ?? ((args, options) => runAdb(args, options));
  const adbPath = deps.adbPath ?? (() => resolveAdbPath());
  const now = deps.now ?? Date.now;
  const android = new Map<string, { value: string | undefined; at: number }>();
  const profiles = new Map<string, { value: PhoneProfile | null; at: number }>();
  /** Pairing and connecting both hold a one-minute window on the phone, so they run one at a time. */
  let queue: Promise<unknown> = Promise.resolve();

  const queued = <T>(task: () => Promise<T>): Promise<T> => {
    const started = queue.then(task, task);
    queue = started.catch(() => undefined);
    return started;
  };

  async function devices(): Promise<Device[]> {
    return parseDevices((await adb(["devices", "-l"], { timeoutMs: LIST_TIMEOUT_MS })).toString("utf8"));
  }

  async function androidOf(serial: string): Promise<string | undefined> {
    const kept = android.get(serial);
    const at = now();
    if (kept && at - kept.at < ANDROID_KEPT_MS) return kept.value;
    const value = await adb(["-s", serial, "shell", "getprop", "ro.build.version.release"], { timeoutMs: LIST_TIMEOUT_MS })
      .then((out) => out.toString("utf8").trim() || undefined, () => undefined);
    android.set(serial, { value, at });
    return value;
  }

  const shell = (serial: string, command: string): Promise<string> =>
    adb(["-s", serial, "shell", command], { timeoutMs: LIST_TIMEOUT_MS }).then((out) => out.toString("utf8"), () => "");

  /** Six questions to the phone; `getevent -lp` answering nothing means adb did not reach it, so there is no profile. */
  async function readProfile(serial: string): Promise<PhoneProfile | null> {
    const [devices, size, density, model, brand, soc, sdk] = await Promise.all([
      shell(serial, "getevent -lp"),
      shell(serial, "wm size"),
      shell(serial, "wm density"),
      shell(serial, "getprop ro.product.model"),
      shell(serial, "getprop ro.product.brand"),
      shell(serial, "getprop ro.board.platform"),
      shell(serial, "getprop ro.build.version.sdk"),
    ]);
    if (!devices.trim()) return null;
    const profile = parseDeviceProfile({ serial, model, vendor: brand, soc, sdk, wmSize: size, wmDensity: density, devices });
    return {
      profile,
      capability: capabilityOf(profile, SCRCPY_TOUCH_CAPS),
      kinematics: resolveKinematics(profile, fileLookup(join(DATA_DIR, "physical", "profiles"))),
    };
  }

  /** A phone is ours to drive when it is on a cable, or when someone paired it on this computer before. */
  function wanted(device: Device, registry: Registry): boolean {
    if (device.connection === "usb") return true;
    return registry.phones.some((entry) => entry.serial === device.serial);
  }

  function toPhone(entry: PhysicalRegistryEntry | undefined, device: Device | undefined, androidVersion: string | undefined): PhysicalPhone {
    const base: PhysicalPhone = {
      serial: entry?.serial ?? device?.serial ?? "",
      link: entry?.link ?? "usb",
      state: stateOf(device),
      model: device && device.model !== "Android device" ? device.model : entry?.label ?? "Android phone",
    };
    if (entry?.label) base.label = entry.label;
    if (entry?.address) base.address = entry.address;
    // Always present, empty when nobody uses it: the settings page draws "no bot yet" from the array, not from its absence.
    base.boundBotIds = entry?.boundBotIds ?? [];
    if (entry?.suspended) base.suspended = true;
    if (entry?.firstUsedAt) base.firstUsedAt = entry.firstUsedAt;
    if (androidVersion) base.android = androidVersion;
    return base;
  }

  /** Every phone adb can see that belongs to this computer, plus the ones remembered but not plugged in. */
  async function list(): Promise<PhysicalPhonesAnswer> {
    if (!adbPath()) return { available: false, reasonCode: "adb-unavailable", phones: [] };
    const registry = readRegistry(file);
    let seen: Device[];
    try {
      seen = await devices();
    } catch (error) {
      return { available: false, reasonCode: "adb-failed", message: error instanceof Error ? error.message : String(error), phones: [] };
    }
    const visible = new Map(seen.filter((device) => wanted(device, registry)).map((device) => [device.serial, device]));
    const serials = new Set([...visible.keys(), ...registry.phones.map((entry) => entry.serial)]);
    const phones = await Promise.all([...serials].map(async (serial) => {
      const entry = registry.phones.find((candidate) => candidate.serial === serial);
      const device = visible.get(serial);
      const androidVersion = device?.state === "device" ? await androidOf(serial) : undefined;
      return toPhone(entry, device, androidVersion);
    }));
    return { available: true, phones };
  }

  return {
    list,

    /**
     * Starts adb's server over and lists again.
     *
     * The server is the one thing between a cable and every lane: when it holds a stale handle, a phone that Windows
     * sees on USB answers nothing, and it does so for the container lane too. Nothing else in adb reclaims that handle,
     * so the person's own "check again" restarts it. Queued, because a restart in the middle of a pairing or a connect
     * would answer those with a failure that has nothing to do with the phone.
     */
    rescan(): Promise<PhysicalPhonesAnswer> {
      return queued(async () => {
        await adb(["kill-server"], { timeoutMs: LIST_TIMEOUT_MS }).catch(() => undefined);
        // A version read against the old server is the answer of a handle that no longer exists.
        android.clear();
        return list();
      });
    },

    /** Remembers a phone adb already authorized, so the panel can show it again after a restart. */
    async adopt(serial: string): Promise<PhysicalPhone> {
      if (!isPhysicalSerial(serial)) throw new Error("That is not an Android serial");
      const registry = readRegistry(file);
      const existing = registry.phones.find((entry) => entry.serial === serial);
      const device = (await devices()).find((candidate) => candidate.serial === serial);
      if (!device) throw new Error("That phone is not connected");
      if (device.state === "unauthorized") throw new Error("Unlock the phone and accept Allow USB debugging");
      if (device.state !== "device") throw new Error(`The Android device is ${device.state}`);
      const at = new Date(now()).toISOString();
      if (!existing) {
        registry.phones.push({
          serial, link: "usb", pairedAt: at, firstUsedAt: at, lastSeenAt: at, boundBotIds: [],
        });
      } else {
        existing.link = "usb";
        existing.lastSeenAt = at;
      }
      writeRegistry(file, registry);
      return toPhone(registry.phones.find((entry) => entry.serial === serial), device, await androidOf(serial));
    },

    /** Wireless debugging: pair with the code, then connect to the port the phone's screen shows. */
    pair(request: PairRequest): Promise<PhysicalPhone> {
      return queued(async () => {
        const address = `${request.host}:${request.port}`;
        if (!isPhysicalSerial(address)) throw new Error("That is not a usable wireless address");
        await adb(["pair", `${request.host}:${request.pairPort}`, request.code], { timeoutMs: PAIR_TIMEOUT_MS });
        await adb(["connect", address], { timeoutMs: LIST_TIMEOUT_MS }).catch(() => undefined);
        const device = (await devices()).find((candidate) => candidate.serial === address);
        if (!device) throw new Error(`adb paired but did not connect to ${address}. Check the port on the phone's screen.`);
        if (device.state !== "device") throw new Error(`The Android device is ${device.state}`);
        const registry = readRegistry(file);
        const at = new Date(now()).toISOString();
        const existing = registry.phones.find((entry) => entry.serial === address);
        if (existing) {
          existing.link = "wifi";
          existing.address = address;
          existing.lastSeenAt = at;
        } else {
          registry.phones.push({ serial: address, link: "wifi", address, pairedAt: at, firstUsedAt: at, lastSeenAt: at, boundBotIds: [] });
        }
        writeRegistry(file, registry);
        return toPhone(registry.phones.find((entry) => entry.serial === address), device, await androidOf(address));
      });
    },

    /** Connects a phone that was paired before, after the phone rebooted or left the network. */
    connect(address: string): Promise<PhysicalPhone> {
      return queued(async () => {
        if (!isPhysicalSerial(address)) throw new Error("That is not a usable wireless address");
        await adb(["connect", address], { timeoutMs: LIST_TIMEOUT_MS });
        const device = (await devices()).find((candidate) => candidate.serial === address);
        if (!device || device.state !== "device") throw new Error(`The phone at ${address} did not answer`);
        const registry = readRegistry(file);
        const entry = registry.phones.find((candidate) => candidate.serial === address);
        if (entry) entry.lastSeenAt = new Date(now()).toISOString();
        writeRegistry(file, registry);
        return toPhone(entry, device, await androidOf(address));
      });
    },

    /** Forgets the phone, and disconnects it when it is on the network. A cable phone stays plugged in and visible. */
    async remove(serial: string): Promise<void> {
      if (!isPhysicalSerial(serial)) throw new Error("That is not an Android serial");
      const registry = readRegistry(file);
      const entry = registry.phones.find((candidate) => candidate.serial === serial);
      const kept = registry.phones.filter((candidate) => candidate.serial !== serial);
      writeRegistry(file, { phones: kept });
      android.delete(serial);
      if (entry?.link === "wifi") await adb(["disconnect", serial], { timeoutMs: LIST_TIMEOUT_MS }).catch(() => undefined);
    },

    /** Whether this serial is one this computer paired or adopted, so the driver never reaches an arbitrary address. */
    known(serial: string): boolean {
      return readRegistry(file).phones.some((entry) => entry.serial === serial);
    },

    /** The phone a bot was given, when it has one. `suspended` phones are not handed out. */
    serialFor(botId: string): string | null {
      const entry = readRegistry(file).phones.find((candidate) => candidate.boundBotIds.includes(botId) && !candidate.suspended);
      return entry?.serial ?? null;
    },

    /**
     * Gives a bot a phone, or takes its phone away.
     *
     * A phone can drive several bots at once, so a bot is added to a phone's list and removed from it; binding a bot to a
     * second phone is still refused by the bot's side — the lane hands one serial to the bot, and two phones would make
     * "which one" a guess.
     */
    async bind(botId: string, serial: string | null): Promise<void> {
      const registry = readRegistry(file);
      if (serial === null) {
        for (const entry of registry.phones) {
          entry.boundBotIds = entry.boundBotIds.filter((id) => id !== botId);
        }
        writeRegistry(file, registry);
        return;
      }
      if (!isPhysicalSerial(serial)) throw new Error("That is not an Android serial");
      const target = registry.phones.find((entry) => entry.serial === serial);
      if (!target) throw new Error("That phone is not one of this computer's");
      for (const entry of registry.phones) {
        if (entry.serial !== serial) entry.boundBotIds = entry.boundBotIds.filter((id) => id !== botId);
      }
      target.boundBotIds = [...new Set([...target.boundBotIds, botId])];
      writeRegistry(file, registry);
    },

    /** The bots that use one phone, replaced whole: what the phone's own row in Settings applies. */
    async bindBots(serial: string, botIds: readonly string[]): Promise<PhysicalRegistryEntry> {
      if (!isPhysicalSerial(serial)) throw new Error("That is not an Android serial");
      const registry = readRegistry(file);
      const target = registry.phones.find((entry) => entry.serial === serial);
      if (!target) throw new Error("That phone is not one of this computer's");
      const wanted = [...new Set(botIds.filter((id) => typeof id === "string" && id.length > 0))];
      // A bot drives one phone: it leaves every other phone as it joins this one.
      for (const entry of registry.phones) {
        if (entry.serial === serial) continue;
        entry.boundBotIds = entry.boundBotIds.filter((id) => !wanted.includes(id));
      }
      target.boundBotIds = wanted;
      writeRegistry(file, registry);
      return target;
    },

    /** Marks a phone as flagged by the observation layer, or clears the flag. */
    async suspend(serial: string, suspended: boolean): Promise<void> {
      const registry = readRegistry(file);
      const entry = registry.phones.find((candidate) => candidate.serial === serial);
      if (!entry) throw new Error("That phone is not one of this computer's");
      if (suspended) entry.suspended = true;
      else delete entry.suspended;
      writeRegistry(file, registry);
    },

    /** Names a phone the way the person thinks of it, so two of them are never both "Pixel 8". */
    async rename(serial: string, label: string | null): Promise<void> {
      const registry = readRegistry(file);
      const entry = registry.phones.find((candidate) => candidate.serial === serial);
      if (!entry) throw new Error("That phone is not one of this computer's");
      const clean = (label ?? "").trim().slice(0, 40);
      if (clean) entry.label = clean;
      else delete entry.label;
      writeRegistry(file, registry);
    },

    /**
     * What this phone can do, and where its touch numbers come from.
     *
     * Asked of the phone rather than assumed, because panels differ: one exposes `ABS_MT_PRESSURE` and another does
     * not, and that decides whether a pressure envelope is calibrated or taken from the priors. Cached for ten minutes
     * — six adb calls per panel refresh would be a waste of the cable.
     */
    async profile(serial: string): Promise<PhoneProfile | null> {
      const kept = profiles.get(serial);
      const at = now();
      if (kept && at - kept.at < PROFILE_KEPT_MS) return kept.value;
      const value = await readProfile(serial);
      profiles.set(serial, { value, at });
      return value;
    },

    /** The three keys a phone screen offers. `input keyevent` rather than the control channel: a key has no path to
     *  shape, so there is nothing for the choreographer to do with it. */
    async key(serial: string, name: "back" | "home" | "recent"): Promise<void> {
      const adb = adbPath();
      if (!adb) throw new Error("Android platform tools are unavailable on this computer");
      const code = { back: "KEYCODE_BACK", home: "KEYCODE_HOME", recent: "KEYCODE_APP_SWITCH" }[name];
      if (!code) throw new Error("Unknown Android key");
      await (deps.adb ?? runAdb)(["-s", serial, "shell", "input", "keyevent", code]);
    },
    /** Drops a cached profile, so the next ask goes to the phone again. */
    forgetProfile(serial: string): void {
      profiles.delete(serial);
    },

    /**
     * Measures this phone's own touch rhythm and stores it under its model, so the choreographer stops using priors.
     * The person is expected to swipe on the phone while this runs; what it keeps is a log, and nothing else.
     */
    async calibrate(serial: string, seconds = DEFAULT_CALIBRATION_SECONDS): Promise<CalibrationResult> {
      const info = profiles.get(serial)?.value ?? await readProfile(serial);
      if (!info) throw new Error("That phone did not answer, so it cannot be calibrated");
      const node = info.profile.touch.node;
      if (!node) throw new Error("That phone reports no touch device to listen on");
      const adb = adbPath();
      if (!adb) throw new Error("Android platform tools are unavailable on this computer");
      const collect = deps.collect ?? adbCollector(adb);
      const log = await collect(serial, node, Math.max(5, Math.min(120, seconds)));
      const result = storeCalibration(info.profile, log, { dataDir: DATA_DIR });
      // The next profile() must read the new file rather than the cached answer that said "priors".
      profiles.delete(serial);
      return result;
    },
  };
}

export type PhysicalPhones = ReturnType<typeof createPhysicalPhones>;

/** One manager for the whole process: the registry is a file, and two managers would race on writing it. */
let shared: PhysicalPhones | null = null;

export function sharedPhysicalPhones(): PhysicalPhones {
  shared ??= createPhysicalPhones();
  return shared;
}
