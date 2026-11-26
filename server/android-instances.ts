// Per-bot Android instances: a ReDroid container each, so two bots never share one phone.
//
// ReDroid needs binderfs and a custom WSL kernel, so it cannot run on Docker Desktop: it lives in the
// `Ubuntu-Docker` WSL distribution's own dockerd. Every command therefore goes through wsl.exe, wrapped
// in `sh -c` — a bare argv would let the distribution's shell split on `|` and quoting.
//
// Every instance gets its own network namespace, on a user-defined bridge network with an address pinned
// per bot. `--network host` is not an option: a second container in the host namespace fails to bind
// vold's netlink uevent socket (`vold: Unable to bind uevent socket: Address already in use`), init
// treats that as fatal (`reboot_on_failure`), and the container dies with exit code 129. A host-networked
// ReDroid also rewrites the host's own `ip rule` from Android netd, dropping `lookup main` and making
// every bridge unreachable.
//
// The address is pinned rather than handed out by docker's IPAM so a bot's serial is known before its
// container exists: the MCP server a bot runs with has to be told which phone is its own at startup.
//
// Instances start on demand: a bot's phone is created the first time that bot needs it and stopped again
// after the idle window, so five bots idle cost nothing and five bots working cost five containers.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { DATA_DIR } from "./config.ts";
import { LOCAL_ADB_SUBNET_PREFIX, resolveAdbPath, runAdb } from "./drivers/phone-proxy.ts";

const run = promisify(execFile);

export const DEFAULT_ANDROID_IMAGE = "redroid/redroid:14.0.0_64only-latest";
export const DEFAULT_ANDROID_DISTRO = "Ubuntu-Docker";
/** A bridge of our own, so instances never land in the host namespace. The distribution's daemon.json sets
 *  `"bridge": "none"`, so there is no default docker0 for them to fall back to either. */
export const DEFAULT_ANDROID_NETWORK = "omb-android";
/** Addresses handed to phones: the third octet runs 1..254 and the fourth 2..254, leaving room for the bridge
 *  itself, each subnet's broadcast, and the shared phone on 172.31.0.2 (see SHARED_PHONE_SERIAL). The prefix
 *  comes from the driver, which is the one that has to accept these addresses. */
export const ANDROID_IP_PREFIX = LOCAL_ADB_SUBNET_PREFIX;
export const ANDROID_NETWORK_SUBNET = `${ANDROID_IP_PREFIX}.0.0/16`;
export const ANDROID_ADB_PORT = 5_555;
export const DEFAULT_ANDROID_IDLE_MINUTES = 30;
/** A container boots Android in well under this; the ceiling only stops a wedged instance from hanging a request. */
export const ANDROID_BOOT_TIMEOUT_MS = 150_000;

export type CommandRunner = (command: string, args: string[], timeout?: number) => Promise<{ stdout: string; stderr: string }>;

/** node's execFile options object, so a bare number timeout cannot be mistaken for it. */
const exec = (command: string, args: string[], timeout = 30_000) =>
  run(command, args, { timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }) as unknown as Promise<{ stdout: string; stderr: string }>;

export interface AndroidInstance {
  botId: string;
  container: string;
  network: string;
  /** Pinned when the bot first asks for a phone, so the serial never depends on what is running. */
  ip: string;
  /** Published on the WSL loopback; Windows reaches it through WSL's localhost forward. */
  port: number;
  serial: string;
}

export interface AndroidInstanceState extends AndroidInstance {
  /** as reported by docker: "running", "exited", or "absent" before the first start. */
  status: "running" | "exited" | "absent" | "other";
  /** adbd answers and adb holds the device. */
  ready: boolean;
}

const registryFile = () => join(DATA_DIR, "android-instances.json");

/** One dotted-quad octet as a phone address may use it: 1..254. A zero octet is a network or bridge
 *  address and 255 is never a host, so neither is accepted out of a registry. */
const OCTET = /^(?:[1-9]\d?|1\d{2}|2[0-4]\d|25[0-4])$/;
export const isAndroidIp = (ip: string): boolean => {
  const parts = ip.split(".");
  return parts.length === 4 && `${parts[0]}.${parts[1]}` === ANDROID_IP_PREFIX && OCTET.test(parts[2] ?? "") && OCTET.test(parts[3] ?? "");
};

/** A container name carries a digest, never a bot's display name or a caller-supplied path fragment. */
export function containerFor(botId: string): string {
  return `omb-android-${createHash("sha256").update(botId).digest("hex").slice(0, 16)}`;
}

/** The loopback port a container's adbd is published on.
 *
 *  WSL2 hands out a fresh internal subnet on every start, and a pinned container address is only reachable while that
 *  subnet happens to contain it. A published port goes through WSL's localhost forward instead, which does not care
 *  what the subnet is. Derived from the address so it is as stable as the address itself. */
export const portFor = (ip: string): number => {
  const octets = ip.split(".").map(Number);
  return 15_555 + ((((octets[2] ?? 0) * 253) + (octets[3] ?? 0)) % 900);
};

export function androidInstanceFor(botId: string, ip: string, network = DEFAULT_ANDROID_NETWORK): AndroidInstance {
  const port = portFor(ip);
  return { botId, container: containerFor(botId), network, ip, port, serial: `127.0.0.1:${port}` };
}

export type AndroidIpRegistry = Record<string, string>;
type Registry = AndroidIpRegistry;

function readRegistry(file = registryFile()): Registry {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Registry = {};
    for (const [botId, ip] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof ip === "string" && isAndroidIp(ip)) out[botId] = ip;
    }
    return out;
  } catch {
    return {};
  }
}

function writeRegistry(registry: Registry, file = registryFile()): void {
  try {
    writeFileSync(file, `${JSON.stringify(registry, null, 2)}\n`);
  } catch {}
}

/** The address a bot's phone gets. Derived from the bot id so it is stable even before the registry is
 *  written, then any collision with another bot walks forward to the next free one. */
export function allocateIp(botId: string, registry: Registry): string {
  const existing = registry[botId];
  if (existing) return existing;
  const taken = new Set(Object.values(registry));
  const digest = createHash("sha256").update(botId).digest();
  let third = (digest[0]! % 254) + 1;
  let fourth = (digest[1]! % 253) + 2;
  for (let step = 0; step < 254 * 253; step++) {
    const candidate = `${ANDROID_IP_PREFIX}.${third}.${fourth}`;
    if (!taken.has(candidate)) return candidate;
    fourth += 1;
    if (fourth > 254) {
      fourth = 2;
      third = third === 254 ? 1 : third + 1;
    }
  }
  throw new Error("Every per-bot Android address is in use");
}

/** Resolves the bot's instance, pinning an address the first time the bot asks for one. */
export function androidInstance(botId: string, file = registryFile()): AndroidInstance {
  const registry = readRegistry(file);
  const ip = allocateIp(botId, registry);
  if (registry[botId] !== ip) {
    registry[botId] = ip;
    writeRegistry(registry, file);
  }
  return androidInstanceFor(botId, ip);
}

/** Runs one command inside the WSL distribution. stderr is returned, not thrown on: wsl.exe prints a
 *  localhost-proxy notice there on every call, and docker's own failures still exit non-zero. */
export async function wslDocker(command: string, runner: CommandRunner = exec, timeout = 60_000, distro = DEFAULT_ANDROID_DISTRO): Promise<string> {
  const { stdout } = await runner("wsl.exe", ["-d", distro, "-u", "root", "--", "sh", "-c", command], timeout);
  return stdout;
}

export const quote = (value: string) => `'${String(value).replace(/'/g, `'\\''`)}'`;

/** Creates the shared bridge if this is the first instance, and repairs one left on another subnet: a phone's
 *  address is pinned inside this subnet, so a bridge built for something else would fail every container. */
export function networkCommand(network = DEFAULT_ANDROID_NETWORK, subnet = ANDROID_NETWORK_SUBNET): string {
  return [
    `docker network inspect ${quote(network)} --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}' 2>/dev/null | grep -qx ${quote(subnet)}`,
    "||",
    `{ docker network rm ${quote(network)} >/dev/null 2>&1; docker network create --subnet ${quote(subnet)} ${quote(network)}; }`,
  ].join(" ");
}

export function createCommand(instance: AndroidInstance, image = DEFAULT_ANDROID_IMAGE): string {
  return [
    "docker", "run", "-d", "--privileged",
    "--name", quote(instance.container),
    "--restart", "no",
    "-v", "/dev/binderfs:/dev/binderfs",
    "--network", quote(instance.network),
    "--ip", quote(instance.ip),
    "--publish", quote(`${instance.port}:${ANDROID_ADB_PORT}`),
    quote(image),
    "androidboot.redroid_width=720",
    "androidboot.redroid_height=1280",
    "androidboot.redroid_dpi=320",
    "androidboot.redroid_fps=30",
    "androidboot.redroid_gpu_mode=guest",
  ].join(" ");
}

export interface AndroidManagerDeps {
  runner?: CommandRunner;
  image?: string;
  network?: string;
  subnet?: string;
  distro?: string;
  registryPath?: string;
  /** Points adb at a device; defaults to the real adb. */
  connect?: (serial: string) => Promise<void>;
  resolveAdb?: () => string | null;
  now?: () => number;
  /** How long a container may take to report boot_completed. */
  bootTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createAndroidInstances(deps: AndroidManagerDeps = {}) {
  const runner = deps.runner ?? exec;
  const image = deps.image ?? DEFAULT_ANDROID_IMAGE;
  const network = deps.network ?? DEFAULT_ANDROID_NETWORK;
  const subnet = deps.subnet ?? ANDROID_NETWORK_SUBNET;
  const distro = deps.distro ?? DEFAULT_ANDROID_DISTRO;
  const file = deps.registryPath ?? registryFile();
  const sleep = deps.sleep ?? defaultSleep;
  const bootTimeoutMs = deps.bootTimeoutMs ?? ANDROID_BOOT_TIMEOUT_MS;
  const resolveAdb = deps.resolveAdb ?? (() => resolveAdbPath());
  const docker = (command: string, timeout?: number) => wslDocker(command, runner, timeout, distro);
  const lastUsed = new Map<string, number>();
  /** Serialises ensure() per container: two panels opening at once must not both `docker run`. */
  const ensuring = new Map<string, Promise<AndroidInstanceState>>();

  const connect = deps.connect ?? (async (serial: string) => {
    if (!resolveAdb()) throw new Error("Android platform tools are unavailable. Reopen OpenMausBot or install adb.");
    await runAdb(["connect", serial], { timeoutMs: 8_000 }).catch(() => undefined);
  });

  /** docker's own view of a container, from one `ps -a` for all of them. */
  async function statuses(): Promise<Map<string, string>> {
    const out = await docker("docker ps -a --format '{{.Names}}|{{.State}}'", 20_000).catch(() => "");
    const map = new Map<string, string>();
    for (const line of out.split(/\r?\n/)) {
      const [name, state] = line.trim().split("|");
      if (name && state) map.set(name, state);
    }
    return map;
  }

  function stateOf(state: string | undefined): AndroidInstanceState["status"] {
    if (!state) return "absent";
    if (state === "running") return "running";
    if (state === "exited" || state === "created" || state === "dead") return "exited";
    return "other";
  }

  /** adb knows the device and it reports itself as a live device. */
  async function deviceReady(serial: string): Promise<boolean> {
    if (!serial || !resolveAdb()) return false;
    try {
      const devices = await runAdb(["devices"], { timeoutMs: 6_000 });
      return devices.toString("utf8").split(/\r?\n/).some((line: string) => line.startsWith(serial) && /\bdevice$/.test(line.trim()));
    } catch {
      return false;
    }
  }

  async function waitForBoot(instance: AndroidInstance): Promise<boolean> {
    const deadline = (deps.now ?? Date.now)() + bootTimeoutMs;
    while ((deps.now ?? Date.now)() < deadline) {
      const completed = await docker(`docker exec ${quote(instance.container)} getprop sys.boot_completed 2>/dev/null | tr -d '\\r\\n'`, 15_000).catch(() => "");
      await connect(instance.serial);
      if (completed.trim() === "1" && await deviceReady(instance.serial)) return true;
      await sleep(3_000);
    }
    return false;
  }

  async function ensure(botId: string): Promise<AndroidInstanceState> {
    const instance = androidInstance(botId, file);
    const inFlight = ensuring.get(instance.container);
    if (inFlight) return inFlight;
    const task = (async (): Promise<AndroidInstanceState> => {
      const state = stateOf((await statuses()).get(instance.container));
      if (state === "absent") {
        await docker(networkCommand(instance.network, subnet), 60_000);
        await docker(createCommand(instance, image), 120_000);
      } else if (state !== "running") {
        await docker(`docker start ${quote(instance.container)}`, 90_000);
      }
      const ready = await waitForBoot(instance);
      lastUsed.set(botId, (deps.now ?? Date.now)());
      return { ...instance, status: "running", ready };
    })();
    ensuring.set(instance.container, task);
    try {
      return await task;
    } finally {
      ensuring.delete(instance.container);
    }
  }

  async function state(botId: string): Promise<AndroidInstanceState> {
    const instance = androidInstance(botId, file);
    const status = stateOf((await statuses().catch(() => new Map<string, string>())).get(instance.container));
    const ready = status === "running" && await deviceReady(instance.serial);
    return { ...instance, status, ready };
  }

  async function stop(botId: string): Promise<void> {
    const instance = androidInstance(botId, file);
    await docker(`docker stop ${quote(instance.container)}`, 90_000).catch(() => undefined);
    await runAdb(["disconnect", instance.serial], { timeoutMs: 6_000 }).catch(() => undefined);
    lastUsed.delete(botId);
  }

  async function remove(botId: string): Promise<void> {
    const instance = androidInstance(botId, file);
    await docker(`docker rm -f ${quote(instance.container)}`, 90_000).catch(() => undefined);
    await runAdb(["disconnect", instance.serial], { timeoutMs: 6_000 }).catch(() => undefined);
    lastUsed.delete(botId);
  }

  /** Every per-bot container this server knows about, whatever its current state. */
  async function list(): Promise<AndroidInstanceState[]> {
    const dockerStates = await statuses().catch(() => new Map<string, string>());
    return Object.entries(readRegistry(file)).map(([botId, ip]) => {
      const instance = androidInstanceFor(botId, ip, network);
      return { ...instance, status: stateOf(dockerStates.get(instance.container)), ready: false };
    });
  }

  function touch(botId: string): void {
    lastUsed.set(botId, (deps.now ?? Date.now)());
  }

  /** Stops the phones nobody has used for the idle window, so a quiet bot costs no memory. */
  async function sweepIdle(idleMs: number): Promise<string[]> {
    const now = (deps.now ?? Date.now)();
    const stale = [...lastUsed.entries()].filter(([, at]) => now - at >= idleMs).map(([botId]) => botId);
    for (const botId of stale) await stop(botId);
    return stale;
  }

  /** The serial a bot's phone answers on, known without starting anything: this is what an MCP server
   *  for that bot is given so it drives its own phone and no one else's. */
  function serialOf(botId: string): string {
    return androidInstance(botId, file).serial;
  }

  return { ensure, state, stop, remove, list, touch, sweepIdle, serialOf };
}
