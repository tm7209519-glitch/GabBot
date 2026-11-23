// First-party Android phone MCP server. Accepts USB devices and network ADB endpoints (e.g. a ReDroid container on 127.0.0.1:5555); emulators stay excluded.
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { delimiter, join } from "node:path";
import { homedir } from "node:os";

type Json = Record<string, unknown>;
export type Device = { serial: string; state: string; model: string; connection: "usb" | "network" | "emulator" };
type UiNode = { text: string; description: string; id: string; className: string; bounds: [number, number, number, number] };
type ClaimOutcome = { ok: true } | { ok: false; message: string };

// Network ADB is trusted only for addresses that are this machine's own: loopback, or the private docker bridge
// the per-bot ReDroid containers sit on. Arbitrary LAN or public endpoints stay rejected.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** The bridge every bot's own phone is on (server/android-instances.ts). It is declared here because this module
 *  is the one that decides which endpoints adb may touch: the allocation has to agree with that check, or a bot
 *  would be handed an address its own driver then refuses to look at. */
export const LOCAL_ADB_SUBNET_PREFIX = "172.31";

function isLocalHost(host: string) {
  const name = host.toLowerCase();
  return LOOPBACK_HOSTS.has(name) || name.startsWith("127.") || name.startsWith(`${LOCAL_ADB_SUBNET_PREFIX}.`);
}

export function isLocalSerial(serial: string) {
  const separator = serial.lastIndexOf(":");
  if (separator <= 0) return false;
  return isLocalHost(serial.slice(0, separator));
}

const MAX_ADB_OUTPUT = 16 * 1024 * 1024;

/**
 * Asks the harness for a choreographed gesture, when this phone is one of a real phone's.
 *
 * `adb shell input` is the weakest path there is — a process per command, a pinned pressure, a straight line for a
 * swipe. The harness can play the same tap or swipe through its own encoder instead. Any failure (no env, no phone, a
 * timeout, a refusal) answers false, so the caller falls back to adb and the bot's tools never stop working.
 */
const GESTURE_TIMEOUT_MS = 10_000;

async function choreographedGesture(gesture: Record<string, unknown>): Promise<boolean> {
  const url = process.env.PH_ANDROID_GESTURE_URL?.trim();
  if (!url) return false;
  try {
    const answer = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(gesture),
      signal: AbortSignal.timeout(GESTURE_TIMEOUT_MS),
    });
    return answer.ok;
  } catch {
    return false;
  }
}
const PHONE_BUSY_TEXT = "Another thread is using the phone. This call was not performed. Pause phone work until that thread finishes, then read the screen again before acting.";
const PACKAGE = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/;
const COMPONENT = /^([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)\/\S+$/;
const SAFE_TEXT = /^[A-Za-z0-9 _.,@-]+$/;
const ADB_KEYBOARD = "com.android.adbkeyboard/.AdbIME";
export const KEYCODES: Record<string, string> = {
  back: "KEYCODE_BACK",
  delete: "KEYCODE_DEL",
  down: "KEYCODE_DPAD_DOWN",
  enter: "KEYCODE_ENTER",
  escape: "KEYCODE_BACK",
  home: "KEYCODE_HOME",
  left: "KEYCODE_DPAD_LEFT",
  recent: "KEYCODE_APP_SWITCH",
  return: "KEYCODE_ENTER",
  right: "KEYCODE_DPAD_RIGHT",
  sleep: "KEYCODE_SLEEP",
  space: "KEYCODE_SPACE",
  tab: "KEYCODE_TAB",
  up: "KEYCODE_DPAD_UP",
  wakeup: "KEYCODE_WAKEUP",
};
const KNOWN_PACKAGES: Record<string, string> = {
  skyscanner: "net.skyscanner.android.main",
  uber: "com.ubercab",
};

function executableName(platform = process.platform) {
  return platform === "win32" ? "adb.exe" : "adb";
}

export function resolveAdbPath(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string | null {
  const executable = executableName(platform);
  const home = homedir();
  const candidates = [
    env.OMB_ADB_PATH,
    env.OMB_RESOURCES_PATH && join(env.OMB_RESOURCES_PATH, "android-platform-tools", platform, executable),
    ...(env.PATH ?? "").split(delimiter).map((entry) => entry && join(entry, executable)),
    platform === "darwin" && join(home, "Library/Android/sdk/platform-tools/adb"),
    platform === "darwin" && "/opt/homebrew/bin/adb",
    platform === "darwin" && "/usr/local/bin/adb",
    platform === "linux" && join(home, "Android/Sdk/platform-tools/adb"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

export async function runAdb(args: string[], options: { binary?: boolean; timeoutMs?: number } = {}): Promise<Buffer> {
  const adb = resolveAdbPath();
  if (!adb) throw new Error("Android platform tools are unavailable. Reopen OpenMausBot or install adb.");
  return new Promise((resolve, reject) => {
    const child = spawn(adb, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("The Android device command timed out"));
    }, options.timeoutMs ?? 12_000);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_ADB_OUTPUT) child.kill();
      else stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (size > MAX_ADB_OUTPUT) return reject(new Error("The Android device returned too much data"));
      if (code !== 0) return reject(new Error(Buffer.concat(stderr).toString("utf8").trim() || `adb exited ${code}`));
      resolve(Buffer.concat(stdout));
    });
  });
}

export function parseDevices(output: string): Device[] {
  const devices: Device[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("List of devices attached") || line.startsWith("* daemon")) continue;
    const [serial, state, ...fields] = line.split(/\s+/);
    if (!serial || !state) continue;
    const connection = serial.startsWith("emulator-")
      ? "emulator"
      : serial.includes(":") || serial.startsWith("adb-")
        ? "network"
        : "usb";
    const properties = Object.fromEntries(fields.flatMap((field) => {
      const split = field.indexOf(":");
      return split > 0 ? [[field.slice(0, split), field.slice(split + 1)]] : [];
    }));
    devices.push({
      serial,
      state,
      connection,
      model: String(properties.model ?? properties.product ?? "Android device").replaceAll("_", " "),
    });
  }
  return devices;
}

function isUsable(device: Device) {
  // The phone this process was told to drive: a real phone on the network is named by the harness, never by a caller,
  // so it is the one network address outside the local bridge that this driver accepts.
  if (device.serial === ownSerial()) return true;
  if (device.connection === "usb") return true;
  if (device.connection === "network") return isLocalSerial(device.serial);
  return false;
}

// ReDroid publishes adbd on a TCP port, but adb only sees it after an explicit `adb connect` (its
// auto-discovery mislabels port 5555 as `emulator-5554`, which the emulator filter would drop). Probe the
// endpoints this driver is responsible for when nothing is visible yet; anything not local is never probed.
const CONNECT_RETRY_MS = 5_000;
let lastConnectAttempt = 0;

/** The shared phone, at a fixed address on the per-bot bridge. Before per-bot phones it answered on loopback with
 *  host networking, which made a second ReDroid impossible; redroid-boot.sh puts it here now. A per-bot address
 *  never collides with it: those start their third octet at 1. */
export const SHARED_PHONE_SERIAL = `${LOCAL_ADB_SUBNET_PREFIX}.0.2:5555`;

/** The phone this driver was given, if it was given one: a bot's own instance outranks the shared default. */
const ownSerial = () => process.env.PH_ANDROID_SERIAL?.trim() ?? "";

function redroidEndpoints() {
  const own = ownSerial();
  // A driver with a phone of its own has no business connecting the shared one.
  const configured = process.env.OMB_REDROID_ENDPOINTS ?? (own ? "" : SHARED_PHONE_SERIAL);
  const entries = [own, ...configured.split(",").map((entry) => entry.trim())];
  return [...new Set(entries)].filter((entry) => entry && isLocalSerial(entry));
}

async function probeNetworkDevices() {
  const endpoints = redroidEndpoints();
  if (!endpoints.length) return;
  if (Date.now() - lastConnectAttempt < CONNECT_RETRY_MS) return;
  lastConnectAttempt = Date.now();
  await Promise.all(
    endpoints.map((endpoint) =>
      runAdb(["connect", endpoint], { timeoutMs: 6_000 }).catch(() => undefined),
    ),
  );
}

export async function connectedDevices() {
  if (!resolveAdbPath()) return [];
  const list = async () =>
    parseDevices((await runAdb(["devices", "-l"])).toString("utf8")).filter(isUsable);
  const devices = await list();
  if (devices.length) return devices;
  await probeNetworkDevices();
  return list();
}

/** A bot's phone is a container that only runs while that bot is using it, so the first tool call of a turn is
 *  what has to start it. This driver holds the phone's address but not docker, so it asks the harness that owns
 *  both to start it and waits a bounded while for the phone to answer. */
const WAKE_BUDGET_MS = 45_000;
const WAKE_STEP_MS = 2_000;
let wakeInFlight: Promise<unknown> | null = null;

function askHarnessToStartPhone(): void {
  const url = process.env.PH_ANDROID_START_URL?.trim();
  if (!url || wakeInFlight) return;
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return;
  }
  // Only ever this computer: the phone is a container on this machine, never a remote harness.
  if (target.protocol !== "http:" || !isLocalHost(target.hostname)) return;
  wakeInFlight = fetch(target, { method: "POST", signal: AbortSignal.timeout(WAKE_BUDGET_MS) })
    .catch(() => undefined)
    .finally(() => { wakeInFlight = null; });
}

async function waitForOwnPhone(serial: string): Promise<Device[]> {
  if (!process.env.PH_ANDROID_START_URL?.trim()) return connectedDevices();
  askHarnessToStartPhone();
  const deadline = Date.now() + WAKE_BUDGET_MS;
  let devices = await connectedDevices();
  while (Date.now() < deadline && !devices.some((device) => device.serial === serial)) {
    await new Promise((resolve) => setTimeout(resolve, WAKE_STEP_MS));
    devices = await connectedDevices();
  }
  return devices;
}

export async function readySerial(requested?: unknown): Promise<string> {
  const serial = typeof requested === "string" && requested ? requested : process.env.PH_ANDROID_SERIAL;
  let devices = await connectedDevices();
  if (serial && !devices.some((device) => device.serial === serial)) devices = await waitForOwnPhone(serial);
  const candidates = serial ? devices.filter((device) => device.serial === serial) : devices;
  if (!candidates.length) throw new Error("No Android device is connected. Plug in a USB device or start the local ReDroid container.");
  if (candidates.length > 1 && !serial) throw new Error("Multiple Android devices are connected; pass serial");
  const device = candidates[0];
  if (device.state === "unauthorized") throw new Error("Unlock the phone and accept Allow USB debugging");
  if (device.state !== "device") throw new Error(`The Android device is ${device.state}`);
  return device.serial;
}

export async function onDevice(serial: string, args: string[], binary = false) {
  return runAdb(["-s", serial, ...args], { binary });
}

type Shell = (...command: string[]) => Promise<string>;
const deviceShell = (serial: string): Shell => async (...command) => (await onDevice(serial, ["shell", ...command])).toString("utf8");

export async function typePhoneText(shell: Shell, text: string): Promise<string> {
  if (!text || [...text].length > 256) throw new Error("Android text must be 1 to 256 characters");
  if (SAFE_TEXT.test(text)) {
    await shell("input", "text", text.replaceAll(" ", "%s"));
    return "Typed text into the focused Android field";
  }
  if ((await shell("settings", "get", "secure", "default_input_method")).trim() !== ADB_KEYBOARD) {
    throw new Error("Only letters, digits, spaces and _.,@- can be typed until ADBKeyBoard (https://github.com/senzhk/ADBKeyBoard) is installed and chosen as the phone's keyboard. Ask the person to set it up, or type only those characters.");
  }
  // ADBKeyBoard reads msg as Base64 UTF-8; Base64 also keeps the text out of the device shell's syntax.
  // -p delivers it to ADBKeyBoard alone, not to any other app listening for the action.
  await shell("am", "broadcast", "-a", "ADB_INPUT_B64", "-p", "com.android.adbkeyboard", "--es", "msg", Buffer.from(text, "utf8").toString("base64"));
  // ADBKeyBoard drops the text when no field has focus, and the broadcast reports success either way.
  return "Sent the text to ADBKeyBoard. Use read_screen to check that it reached the field.";
}

function normalize(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function parseLaunchablePackages(output: string): string[] {
  const packages: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const match = COMPONENT.exec(raw.trim());
    if (match && !packages.includes(match[1])) packages.push(match[1]);
  }
  return packages;
}

export function findPackages(name: string, packages: string[]) {
  if (PACKAGE.test(name) && packages.includes(name)) return [name];
  const needle = normalize(name);
  const known = KNOWN_PACKAGES[needle];
  if (known && packages.includes(known)) return [known];
  if (needle.length < 4) return [];
  const ranked = [
    (token: string) => token === needle,
    (token: string) => token.startsWith(needle),
    (token: string) => token.includes(needle),
  ];
  for (const matches of ranked) {
    const found = packages.filter((pkg) => pkg.split(".").some((token) => matches(normalize(token))));
    if (found.length) return found;
  }
  return [];
}

export function launchTarget(name: string, packages: string[]) {
  const matches = findPackages(name, packages);
  if (matches.length === 1) return matches[0];
  throw new Error(matches.length
    ? `App name is ambiguous: ${matches.join(", ")}`
    : `No installed launchable app matches ${JSON.stringify(name)}. open_app knows English names and package names; call list_apps without a query and pass the package name.`);
}

async function launchablePackages(serial: string) {
  const output = await onDevice(serial, [
    "shell", "cmd", "package", "query-activities", "--brief",
    "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER",
  ]);
  return parseLaunchablePackages(output.toString("utf8"));
}

function decodeXml(value: string) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

export function parseUiNodes(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  for (const match of xml.matchAll(/<node\s+([^>]+?)\/?\s*>/g)) {
    const attributes: Record<string, string> = {};
    for (const attribute of match[1].matchAll(/([\w:-]+)="([^"]*)"/g)) {
      attributes[attribute[1]] = decodeXml(attribute[2]);
    }
    const bounds = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(attributes.bounds ?? "");
    if (!bounds) continue;
    const text = attributes.text ?? "";
    const description = attributes["content-desc"] ?? "";
    if (!text && !description && !attributes["resource-id"]) continue;
    nodes.push({
      text,
      description,
      id: attributes["resource-id"] ?? "",
      className: attributes.class ?? "",
      bounds: [Number(bounds[1]), Number(bounds[2]), Number(bounds[3]), Number(bounds[4])],
    });
  }
  return nodes;
}

async function readNodes(serial: string) {
  const streamed = (await onDevice(serial, ["shell", "uiautomator", "dump", "/dev/tty"])).toString("utf8");
  const streamedStart = streamed.indexOf("<?xml");
  if (streamedStart >= 0) return parseUiNodes(streamed.slice(streamedStart));

  const remotePath = "/data/local/tmp/openmaus-window.xml";
  await onDevice(serial, ["shell", "uiautomator", "dump", remotePath]);
  const saved = (await onDevice(serial, ["shell", "cat", remotePath])).toString("utf8");
  void onDevice(serial, ["shell", "rm", "-f", remotePath]).catch(() => undefined);
  const savedStart = saved.indexOf("<?xml");
  return parseUiNodes(savedStart >= 0 ? saved.slice(savedStart) : saved);
}

function nodeLines(nodes: UiNode[]) {
  // Containers without text or an id are noise: they cost tokens and no bot ever taps them. Only what carries a label
  // survives, which roughly halves the readout while keeping every node that can be addressed.
  const useful = nodes.filter((node) => Boolean(node.text || node.description || node.id));
  return useful.slice(0, 120).map((node, index) => {
    const label = [node.text, node.description].filter(Boolean).join(" · ");
    const kind = node.className.split(".").pop() ?? node.className;
    return `${index}: ${JSON.stringify(label || node.id)} bounds=${node.bounds.join(",")} ${kind}`;
  }).join("\n") || "No accessible Android UI text is visible.";
}

export const TOOLS = [
  { name: "status", description: "Check connected Android devices (USB or the local ReDroid container) and debugging authorization before any Android phone task.", inputSchema: { type: "object", properties: {} } },
  { name: "read_screen", description: "Read visible text, accessibility labels, resource ids, and pixel bounds from the connected Android screen. Use after every action to verify the result.", inputSchema: { type: "object", properties: { serial: { type: "string" } } } },
  { name: "screenshot", description: "Capture the connected Android screen when accessibility text is insufficient. Returns a PNG image.", inputSchema: { type: "object", properties: { serial: { type: "string" } } } },
  { name: "list_apps", description: "List installed launchable Android package names, optionally filtered by a human app name. Prefer open_app first.", inputSchema: { type: "object", properties: { query: { type: "string" }, serial: { type: "string" } } } },
  { name: "open_app", description: "Open an installed Android app directly by its English name, such as Uber or Skyscanner, or by its package name. Do not scan the app drawer first.", inputSchema: { type: "object", properties: { name: { type: "string" }, serial: { type: "string" } }, required: ["name"] } },
  { name: "tap_text", description: "Tap visible Android text or an accessibility label. Prefer this over tap with coordinates: it reads the target from the accessibility tree, so it costs no screenshot and cannot drift. Then use read_screen to verify.", inputSchema: { type: "object", properties: { text: { type: "string" }, exact: { type: "boolean" }, index: { type: "integer", minimum: 0 }, serial: { type: "string" } }, required: ["text"] } },
  { name: "tap", description: "Tap Android screen pixel coordinates obtained from read_screen or screenshot.", inputSchema: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, serial: { type: "string" } }, required: ["x", "y"] } },
  { name: "swipe", description: "Swipe the Android screen in a direction, then use read_screen to verify.", inputSchema: { type: "object", properties: { direction: { type: "string", enum: ["up", "down", "left", "right"] }, serial: { type: "string" } }, required: ["direction"] } },
  { name: "type_text", description: "Type text into the focused Android field. Letters, digits, spaces and _.,@- always work; other text, such as Chinese, emoji or +, needs the ADBKeyBoard keyboard selected on the phone. Never enter passwords or payment details. A one-time code only for a sign-in the person asked for, into the app it was sent for.", inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 256 }, serial: { type: "string" } }, required: ["text"] } },
  { name: "gesture_batch", description: "Play several gestures in one call: taps, swipes and text, in order, with human pauses drawn between them. Use this instead of one call per gesture, and never write adb scripts for the phone: this path carries the pressure envelope, the report clock and the path shape, and adb shell input has none of them.", inputSchema: { type: "object", properties: { steps: { type: "array", minItems: 1, maxItems: 10, items: { type: "object", properties: { type: { type: "string", enum: ["tap", "swipe", "text"] }, x: { type: "number" }, y: { type: "number" }, fromX: { type: "number" }, fromY: { type: "number" }, toX: { type: "number" }, toY: { type: "number" }, text: { type: "string" } }, required: ["type"] } }, serial: { type: "string" } }, required: ["steps"] } },
  { name: "press", description: "Press an Android navigation or keyboard key. wakeup turns the screen on and sleep turns it off.", inputSchema: { type: "object", properties: { key: { type: "string", enum: Object.keys(KEYCODES) }, serial: { type: "string" } }, required: ["key"] } },
] as const;

type ToolResult = { content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>; isError?: boolean };
const textResult = (text: string, isError = false): ToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });

// The harness reserves the phone per turn from the first real tool call. Retained MCP processes can
// outlive their turn, so every call revalidates the claim.
export function createPhoneClaim(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): () => Promise<ClaimOutcome> {
  const url = env.OMB_HARNESS_URL?.trim();
  const token = env.OMB_PHONE_TOKEN?.trim();
  if (!url || !token) {
    return async () => ({ ok: true });
  }
  return async () => {
    try {
      const response = await fetchImpl(new URL("/api/internal/phone/claim", url), {
        method: "POST",
        redirect: "error",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return { ok: true };
      if (response.status === 409) return { ok: false, message: PHONE_BUSY_TEXT };
      if (response.status === 401 || response.status === 403) {
        return { ok: false, message: "This turn no longer has phone access. Start a new turn to use the phone." };
      }
      return { ok: false, message: "OpenMausBot could not reserve the phone for this call. This call was not performed; try again, or start a new turn if it keeps failing." };
    } catch {
      return { ok: false, message: "OpenMausBot could not be reached to reserve the phone. This call was not performed; try again." };
    }
  };
}

async function callTool(name: string, args: Json): Promise<ToolResult> {
  if (name === "status") {
    const adb = resolveAdbPath();
    const devices = adb ? await connectedDevices() : [];
    return textResult(JSON.stringify({ available: Boolean(adb), devices }, null, 2));
  }
  const serial = await readySerial(args.serial);
  if (name === "read_screen") return textResult(nodeLines(await readNodes(serial)));
  if (name === "screenshot") {
    const png = await onDevice(serial, ["exec-out", "screencap", "-p"], true);
    if (!png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new Error("Android returned an invalid screenshot");
    return { content: [{ type: "text", text: `Android screenshot from ${serial}. Its pixels are the screen's own (see wm size); read_screen bounds are in the same space. If your view of this image is scaled, scale coordinates back before tapping.` }, { type: "image", data: png.toString("base64"), mimeType: "image/png" }] };
  }
  if (name === "list_apps") {
    const packages = await launchablePackages(serial);
    const query = typeof args.query === "string" ? args.query : "";
    return textResult((query ? findPackages(query, packages) : packages).join("\n") || "No matching launchable app found");
  }
  if (name === "open_app") {
    const appName = String(args.name ?? "").trim();
    if (!appName) throw new Error("name is required");
    const target = launchTarget(appName, await launchablePackages(serial));
    await onDevice(serial, ["shell", "monkey", "-p", target, "-c", "android.intent.category.LAUNCHER", "1"]);
    return textResult(`Opened ${appName} (${target})`);
  }
  if (name === "tap_text") {
    const query = String(args.text ?? "").trim().toLowerCase();
    if (!query) throw new Error("text is required");
    const exact = args.exact === true;
    const hits = (await readNodes(serial)).filter((node) => {
      const labels = [node.text, node.description].filter(Boolean).map((value) => value.toLowerCase());
      return labels.some((label) => exact ? label === query : label.includes(query));
    });
    const index = Number.isInteger(args.index) ? Number(args.index) : 0;
    const hit = hits[index];
    if (!hit) throw new Error(`No visible Android text matches ${JSON.stringify(args.text)}`);
    const [x1, y1, x2, y2] = hit.bounds;
    const centreX = Math.round((x1 + x2) / 2);
    const centreY = Math.round((y1 + y2) / 2);
    if (!(await choreographedGesture({ type: "tap", x: centreX, y: centreY }))) {
      await onDevice(serial, ["shell", "input", "tap", String(centreX), String(centreY)]);
    }
    return textResult(`Tapped ${JSON.stringify(hit.text || hit.description)}`);
  }
  if (name === "tap") {
    const x = Number(args.x); const y = Number(args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 10000 || y > 10000) throw new Error("Invalid Android coordinates");
    if (!(await choreographedGesture({ type: "tap", x: Math.round(x), y: Math.round(y) }))) {
      await onDevice(serial, ["shell", "input", "tap", String(Math.round(x)), String(Math.round(y))]);
    }
    return textResult(`Tapped ${Math.round(x)},${Math.round(y)}`);
  }
  if (name === "swipe") {
    const direction = String(args.direction ?? "");
    const size = (await onDevice(serial, ["shell", "wm", "size"])).toString("utf8");
    const match = /(\d+)x(\d+)/.exec(size);
    if (!match) throw new Error("Could not read Android screen size");
    const width = Number(match[1]); const height = Number(match[2]);
    const points: Record<string, [number, number, number, number]> = {
      up: [width / 2, height * 0.75, width / 2, height * 0.25],
      down: [width / 2, height * 0.25, width / 2, height * 0.75],
      left: [width * 0.75, height / 2, width * 0.25, height / 2],
      right: [width * 0.25, height / 2, width * 0.75, height / 2],
    };
    const point = points[direction];
    if (!point) throw new Error("Invalid swipe direction");
    const [rawFromX, rawFromY, rawToX, rawToY] = point;
    const fromX = Math.round(rawFromX); const fromY = Math.round(rawFromY);
    const toX = Math.round(rawToX); const toY = Math.round(rawToY);
    const played = await choreographedGesture({ type: "swipe", fromX, fromY, toX, toY, durationMs: 260 });
    if (!played) {
      await onDevice(serial, ["shell", "input", "swipe", String(fromX), String(fromY), String(toX), String(toY), "260"]);
    }
    return textResult(`Swiped ${direction}`);
  }
  if (name === "type_text") {
    const text = String(args.text ?? "");
    // One clipboard paste carries any UTF-8 text; `input text` only handles ASCII and a phone without ADBKeyBoard drops
    // everything else, which left the bot typing character by character.
    if (await choreographedGesture({ type: "text", text })) return textResult("Typed text into the focused Android field");
    return textResult(await typePhoneText(deviceShell(serial), text));
  }
  if (name === "gesture_batch") {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    if (steps.length === 0 || steps.length > 10) throw new Error("steps must hold 1 to 10 gestures");
    const normalized = steps.map((raw) => {
      const step = raw as Record<string, unknown>;
      if (step.type === "tap") return { type: "tap", x: Number(step.x), y: Number(step.y) };
      if (step.type === "swipe") {
        return { type: "swipe", fromX: Number(step.fromX), fromY: Number(step.fromY), toX: Number(step.toX), toY: Number(step.toY) };
      }
      if (step.type === "text") return { type: "text", text: String(step.text ?? "") };
      throw new Error(`Unknown step type: ${String(step.type)}`);
    });
    if (!(await choreographedGesture({ type: "batch", steps: normalized }))) {
      throw new Error("The phone could not play that batch right now");
    }
    return textResult(`Played ${normalized.length} gesture(s) through the touch encoder`);
  }
  if (name === "press") {
    const key = String(args.key ?? "").toLowerCase();
    if (!KEYCODES[key]) throw new Error("Unsupported Android key");
    await onDevice(serial, ["shell", "input", "keyevent", KEYCODES[key]]);
    return textResult(`Pressed ${key}`);
  }
  throw new Error(`Unknown phone tool: ${name}`);
}

const send = (message: Json) => process.stdout.write(`${JSON.stringify(message)}\n`);
const ok = (id: unknown, result: unknown) => send({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(message: Json, ensureClaim: () => Promise<ClaimOutcome>) {
  const id = message.id;
  const method = message.method;
  const params = (message.params ?? {}) as Json;
  if (method === "initialize") return ok(id, { protocolVersion: String(params.protocolVersion ?? "2024-11-05"), capabilities: { tools: {} }, serverInfo: { name: "openmausbot-phone", version: "1" } });
  if (method === "notifications/initialized" || method === "notifications/cancelled") return;
  if (method === "ping") return ok(id, {});
  if (method === "tools/list") return ok(id, { tools: TOOLS });
  if (method === "tools/call") {
    const name = String(params.name ?? "");
    if (!TOOLS.some((tool) => tool.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
    const claim = await ensureClaim();
    if (!claim.ok) return ok(id, textResult(claim.message, true));
    try {
      return ok(id, await callTool(name, (params.arguments ?? {}) as Json));
    } catch (error) {
      return ok(id, textResult(error instanceof Error ? error.message : String(error), true));
    }
  }
  if (id !== undefined) rpcError(id, -32601, `Method not found: ${String(method)}`);
}

if (process.argv[1] && existsSync(process.argv[1]) && /phone-proxy\.(?:ts|js)$/.test(process.argv[1])) {
  const ensureClaim = createPhoneClaim();
  const lines = createInterface({ input: process.stdin, terminal: false });
  lines.on("line", (line) => {
    try {
      const message = JSON.parse(line) as Json;
      void handle(message, ensureClaim).catch((error) => rpcError(message.id, -32603, error instanceof Error ? error.message : String(error)));
    } catch {}
  });
}
