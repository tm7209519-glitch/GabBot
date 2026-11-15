// A ReDroid container per bot. docker, WSL and adb are mocked: what matters is that each bot gets its own
// container in its own network namespace, that its address is pinned before the container exists, and that
// only one `docker run` ever happens per bot.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as proxy from "./drivers/phone-proxy.ts";
import {
  ANDROID_ADB_PORT,
  ANDROID_NETWORK_SUBNET,
  DEFAULT_ANDROID_NETWORK,
  allocateIp,
  androidInstance,
  androidInstanceFor,
  containerFor,
  createAndroidInstances,
  createCommand,
  isAndroidIp,
  networkCommand,
} from "./android-instances.ts";

const dirs: string[] = [];
function registryFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-android-"));
  dirs.push(dir);
  return join(dir, "android-instances.json");
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Boot polling must not spin: the real sleep waits three seconds per round, so a no-op sleep would burn
 *  the boot timeout as pure CPU. Tests move a virtual clock instead. */
function clock() {
  const at = { value: 1_000 };
  return {
    deps: { now: () => at.value, sleep: async (ms: number) => { at.value += ms; } },
    tick: (ms: number) => { at.value += ms; },
  };
}

/** adb's view: whatever serials the test has registered report themselves as live devices. */
function mockAdb() {
  const serials = new Set<string>();
  const spy = vi.spyOn(proxy, "runAdb").mockImplementation(async (args: string[]) => {
    if (args[0] !== "devices") return Buffer.from("");
    const lines = [...serials].map((serial) => `${serial}\tdevice`);
    return Buffer.from(["List of devices attached", ...lines, ""].join("\n"));
  });
  return { spy, serials };
}

/** A runner that answers the few docker shapes the manager reads, and remembers container state so a
 *  stop/start round trip looks like the real thing. */
function fakeRunner(answers: { exec?: string } = {}) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const states = new Map<string, string>();
  const runner = vi.fn(async (command: string, args: string[]) => {
    calls.push({ command, args });
    const script = args.join(" ");
    if (script.includes("ps -a")) {
      return { stdout: [...states].map(([name, state]) => `${name}|${state}`).join("\n"), stderr: "" };
    }
    if (script.includes("getprop sys.boot_completed")) return { stdout: answers.exec ?? "1", stderr: "" };
    if (script.includes("docker network inspect")) return { stdout: "", stderr: "" };
    if (script.includes("docker run")) {
      states.set(script.match(/--name '([^']+)'/)?.[1] ?? "", "running");
      return { stdout: "sha256:new\n", stderr: "" };
    }
    const lifecycle = script.match(/docker (start|stop|rm) (?:-f )?'([^']+)'/);
    if (lifecycle) {
      const [, verb, name] = lifecycle;
      if (verb === "rm") states.delete(name!);
      else states.set(name!, verb === "start" ? "running" : "exited");
      return { stdout: "", stderr: "" };
    }
    return { stdout: "", stderr: "" };
  });
  return { runner: runner as never, calls, states };
}

const ranDocker = (calls: Array<{ args: string[] }>, needle: string) => calls.some((call) => call.args.join(" ").includes(needle));

describe("instance identity", () => {
  it("derives a container name from the bot, never from its display name", () => {
    const instance = androidInstanceFor("bot-1", "172.31.0.2");
    expect(instance.container).toMatch(/^omb-android-[0-9a-f]{16}$/);
    expect(instance.network).toBe(DEFAULT_ANDROID_NETWORK);
    expect(instance.serial).toBe(`172.31.0.2:${ANDROID_ADB_PORT}`);
    // Same bot, same name — the digest is stable across processes.
    expect(containerFor("bot-1")).toBe(instance.container);
    expect(containerFor("bot-2")).not.toBe(instance.container);
  });

  it("pins one address per bot and keeps handing back the same one", () => {
    const file = registryFile();
    const first = androidInstance("bot-1", file);
    expect(isAndroidIp(first.ip)).toBe(true);
    expect(androidInstance("bot-1", file)).toEqual(first);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "bot-1": first.ip });
  });

  it("never hands two bots the same address, even when their digests collide", () => {
    const file = registryFile();
    const one = androidInstance("bot-1", file);
    const two = androidInstance("bot-2", file);
    expect(two.ip).not.toBe(one.ip);
    // A registry that already holds the derived address walks forward instead of reusing it.
    const taken = allocateIp("bot-3", {});
    expect(allocateIp("bot-3", { "bot-9": taken })).not.toBe(taken);
  });

  it("ignores a corrupt registry and any address that is not a phone address", () => {
    const file = registryFile();
    writeFileSync(file, "{not json");
    expect(androidInstance("bot-1", file).container).toMatch(/^omb-android-/);
    // An old port map, an address from another subnet, and a good one: only the last survives.
    writeFileSync(file, JSON.stringify({ "bot-1": 5556, "bot-2": "10.0.0.5", "bot-3": "172.31.1.1" }));
    expect(androidInstance("bot-1", file).ip).toMatch(/^172\.31\.\d+\.\d+$/);
    expect(androidInstance("bot-2", file).ip).toMatch(/^172\.31\.\d+\.\d+$/);
    expect(androidInstance("bot-3", file).ip).toBe("172.31.1.1");
  });

  it("only accepts addresses inside the phone subnet", () => {
    expect(isAndroidIp("172.31.1.2")).toBe(true);
    expect(isAndroidIp("172.31.254.254")).toBe(true);
    expect(isAndroidIp("172.32.1.2")).toBe(false);
    expect(isAndroidIp("10.0.0.2")).toBe(false);
    // The bridge's own range and the broadcast end are never a phone.
    expect(isAndroidIp("172.31.0.2")).toBe(false);
    expect(isAndroidIp("172.31.1.255")).toBe(false);
    expect(isAndroidIp("172.31.1.0")).toBe(false);
    expect(isAndroidIp("172.31.1")).toBe(false);
  });
});

describe("docker commands", () => {
  it("runs the container privileged on binderfs, at its own pinned address", () => {
    const command = createCommand(androidInstanceFor("bot-1", "172.31.4.9"));
    expect(command).toContain("docker run -d --privileged");
    expect(command).toContain("-v /dev/binderfs:/dev/binderfs");
    expect(command).toContain(`--network '${DEFAULT_ANDROID_NETWORK}'`);
    expect(command).toContain("--ip '172.31.4.9'");
    // A shared host namespace is what makes a second instance die on vold's netlink socket.
    expect(command).not.toContain("--network host");
    expect(command).not.toContain("redroid_adbd_port");
  });

  it("creates the bridge with a subnet of our own, and repairs one on the wrong subnet", () => {
    const command = networkCommand();
    // A phone's address is pinned inside this subnet, so a bridge built for something else has to go.
    expect(command).toContain(`docker network inspect '${DEFAULT_ANDROID_NETWORK}' --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}' 2>/dev/null | grep -qx '${ANDROID_NETWORK_SUBNET}'`);
    expect(command).toContain(`docker network create --subnet '${ANDROID_NETWORK_SUBNET}' '${DEFAULT_ANDROID_NETWORK}'`);
    expect(command).toContain("||");
  });
});

describe("createAndroidInstances", () => {
  const launch = (file: string, time: ReturnType<typeof clock>, boot = "1") => {
    const fake = fakeRunner({ exec: boot });
    const manager = createAndroidInstances({
      runner: fake.runner, registryPath: file, resolveAdb: () => "/fake/adb", connect: async () => {}, ...time.deps,
    });
    return { manager, ...fake };
  };

  it("tells a bot its serial before its container exists", () => {
    const time = clock();
    const { manager, calls } = launch(registryFile(), time);
    const serial = manager.serialOf("bot-1");
    expect(serial).toMatch(/^172\.31\.\d+\.\d+:5555$/);
    expect(manager.serialOf("bot-1")).toBe(serial);
    expect(manager.serialOf("bot-2")).not.toBe(serial);
    // Nothing was started: this is the value an MCP server is handed at startup.
    expect(calls).toHaveLength(0);
  });

  it("creates the bot's container once and reports it ready", async () => {
    const file = registryFile();
    const time = clock();
    const { manager, calls } = launch(file, time);
    const { serials } = mockAdb();
    serials.add(manager.serialOf("bot-1"));

    const state = await manager.ensure("bot-1");
    expect(state.serial).toBe(manager.serialOf("bot-1"));
    expect(state.ready).toBe(true);
    expect(state.status).toBe("running");
    expect(calls.filter((call) => call.args.join(" ").includes("docker run"))).toHaveLength(1);
    // The run command carries the address the bot is already being told about.
    expect(calls.find((call) => call.args.join(" ").includes("docker run"))!.args.join(" ")).toContain(`--ip '${state.ip}'`);
    // The bridge exists before the container that joins it.
    const networkAt = calls.findIndex((call) => call.args.join(" ").includes("docker network inspect"));
    const runAt = calls.findIndex((call) => call.args.join(" ").includes("docker run"));
    expect(networkAt).toBeGreaterThanOrEqual(0);
    expect(networkAt).toBeLessThan(runAt);
  });

  it("starts an existing container instead of running a second one", async () => {
    const file = registryFile();
    const time = clock();
    const { manager, calls, states } = launch(file, time);
    const { serials } = mockAdb();
    serials.add(manager.serialOf("bot-1"));
    states.set(containerFor("bot-1"), "exited");

    await manager.ensure("bot-1");
    expect(ranDocker(calls, "docker run")).toBe(false);
    expect(ranDocker(calls, "docker start")).toBe(true);
  });

  it("gives two bots two containers and two addresses", async () => {
    const file = registryFile();
    const time = clock();
    const { manager } = launch(file, time);
    const { serials } = mockAdb();
    serials.add(manager.serialOf("bot-1"));
    serials.add(manager.serialOf("bot-2"));

    const one = await manager.ensure("bot-1");
    const two = await manager.ensure("bot-2");
    expect(one.container).not.toBe(two.container);
    expect(one.serial).not.toBe(two.serial);
    expect([one.ip, two.ip].every(isAndroidIp)).toBe(true);
  });

  it("does not run docker twice when two callers race for the same bot", async () => {
    const file = registryFile();
    const time = clock();
    const { manager, calls } = launch(file, time);
    const { serials } = mockAdb();
    serials.add(manager.serialOf("bot-1"));

    const [a, b] = await Promise.all([manager.ensure("bot-1"), manager.ensure("bot-1")]);
    expect(a.container).toBe(b.container);
    expect(calls.filter((call) => call.args.join(" ").includes("docker run"))).toHaveLength(1);
  });

  it("reports a bot that has never started as absent, without creating it", async () => {
    const time = clock();
    const { manager, calls } = launch(registryFile(), time);
    mockAdb();

    const state = await manager.state("bot-1");
    expect(state.status).toBe("absent");
    expect(state.ready).toBe(false);
    // The address is known anyway — that is what lets a bot be told its phone before it exists.
    expect(state.serial).toBe(manager.serialOf("bot-1"));
    expect(ranDocker(calls, "docker run")).toBe(false);
  });

  it("gives up on a phone that never finishes booting instead of hanging", async () => {
    const time = clock();
    const { manager } = launch(registryFile(), time, "0");
    mockAdb();
    const state = await manager.ensure("bot-1");
    expect(state.ready).toBe(false);
    expect(state.status).toBe("running");
  });

  it("keeps the same serial when the container is stopped and started again", async () => {
    const file = registryFile();
    const time = clock();
    const { manager } = launch(file, time);
    const { serials } = mockAdb();
    const serial = manager.serialOf("bot-1");
    serials.add(serial);

    const first = await manager.ensure("bot-1");
    await manager.stop("bot-1");
    const second = await manager.ensure("bot-1");
    expect(first.serial).toBe(serial);
    expect(second.serial).toBe(serial);
  });

  it("lists every bot it has handed an address to", async () => {
    const file = registryFile();
    const time = clock();
    const { manager } = launch(file, time);
    const { serials } = mockAdb();
    serials.add(manager.serialOf("bot-1"));
    await manager.ensure("bot-1");
    manager.serialOf("bot-2");

    const listed = await manager.list();
    expect(listed.map((item) => item.botId).sort()).toEqual(["bot-1", "bot-2"]);
    expect(listed.find((item) => item.botId === "bot-1")!.status).toBe("running");
    expect(listed.find((item) => item.botId === "bot-2")!.status).toBe("absent");
  });

  it("stops only the phones nobody has used for the idle window", async () => {
    const file = registryFile();
    const time = clock();
    const { manager, calls } = launch(file, time);
    const { serials } = mockAdb();
    serials.add(manager.serialOf("bot-1"));
    serials.add(manager.serialOf("bot-2"));

    await manager.ensure("bot-1");
    time.tick(1_000);
    await manager.ensure("bot-2");
    time.tick(60_000);
    manager.touch("bot-2");

    const swept = await manager.sweepIdle(30_000);
    expect(swept).toEqual(["bot-1"]);
    expect(ranDocker(calls, "docker stop")).toBe(true);
  });
});
