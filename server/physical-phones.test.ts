import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createPhysicalPhones, isPairRequest, isPhysicalHost, isPhysicalSerial } from "./physical-phones.ts";

const made: string[] = [];

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "omb-physical-"));
  made.push(dir);
  return join(dir, "physical-phones.json");
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type FakeOptions = {
  /** The body of `adb devices -l`, one phone per line. */
  devices?: string;
  pairFails?: string;
  androidVersion?: string;
};

/** adb as a script: `devices` reads a mutable list, so `connect` can add the phone that appears afterwards. */
function fakeAdb(options: FakeOptions = {}) {
  const calls: string[][] = [];
  let listed = options.devices ?? "";
  const adb = async (args: string[]): Promise<Buffer> => {
    calls.push(args);
    if (args[0] === "devices") return Buffer.from(`List of devices attached\n${listed}\n`);
    if (args[0] === "pair") {
      if (options.pairFails) throw new Error(options.pairFails);
      return Buffer.from("Successfully paired to 192.168.1.23:37123 [guid=adb-abc]");
    }
    if (args[0] === "connect") {
      listed = `${args[1]} device product:panther model:Pixel_8 device:panther transport_id:2`;
      return Buffer.from(`connected to ${args[1]}`);
    }
    if (args[0] === "disconnect") {
      listed = "";
      return Buffer.from(`disconnected ${args[1]}`);
    }
    if (args[0] === "-s") return Buffer.from(`${options.androidVersion ?? "14"}\n`);
    return Buffer.alloc(0);
  };
  return { adb, calls, listed: () => listed };
}

const CABLE = "R58M12ABCDE device usb:1-1 product:panther model:Pixel_8 device:panther transport_id:1";
const CABLE_LOCKED = "R58M12ABCDE unauthorized usb:1-1 product:panther model:Pixel_8 transport_id:1";

describe("serials, hosts and pairing codes", () => {
  it("takes a serial and refuses a flag", () => {
    expect(isPhysicalSerial("R58M12ABCDE")).toBe(true);
    expect(isPhysicalSerial("192.168.1.23:37123")).toBe(true);
    expect(isPhysicalSerial("-s")).toBe(false);
    expect(isPhysicalSerial("has space")).toBe(false);
  });

  it("takes an address literal or a .local name, and nothing that needs DNS to mean something", () => {
    expect(isPhysicalHost("192.168.1.23")).toBe(true);
    expect(isPhysicalHost("fe80::1")).toBe(true);
    expect(isPhysicalHost("pixel.local")).toBe(true);
    expect(isPhysicalHost("example.com")).toBe(false);
    expect(isPhysicalHost("")).toBe(false);
  });

  it("wants both ports and exactly six digits", () => {
    expect(isPairRequest({ host: "192.168.1.23", port: 37123, pairPort: 41234, code: "123456" })).toBe(true);
    expect(isPairRequest({ host: "192.168.1.23", port: 37123, pairPort: 41234, code: "12345" })).toBe(false);
    expect(isPairRequest({ host: "192.168.1.23", port: 0, pairPort: 41234, code: "123456" })).toBe(false);
    expect(isPairRequest({ host: "example.com", port: 37123, pairPort: 41234, code: "123456" })).toBe(false);
  });
});

describe("createPhysicalPhones", () => {
  it("lists a cable phone adb already authorized, with its Android version", async () => {
    const dataFile = workspace();
    const { adb } = fakeAdb({ devices: CABLE });
    const phones = createPhysicalPhones({ dataFile, adb, adbPath: () => "/usr/bin/adb", now: () => 0 });

    const answer = await phones.list();

    expect(answer.available).toBe(true);
    expect(answer.phones).toEqual([{ serial: "R58M12ABCDE", link: "usb", state: "device", model: "Pixel 8", android: "14", boundBotIds: [] }]);
  });

  it("starts adb's server over when the person asks again, so a phone with a stale cable handle comes back", async () => {
    const dataFile = workspace();
    const calls: string[][] = [];
    let listed = "";
    const adb = async (args: string[]): Promise<Buffer> => {
      calls.push(args);
      if (args[0] === "kill-server") {
        listed = CABLE;
        return Buffer.alloc(0);
      }
      if (args[0] === "devices") return Buffer.from(`List of devices attached\n${listed}\n`);
      if (args[0] === "-s") return Buffer.from("14\n");
      return Buffer.alloc(0);
    };
    const phones = createPhysicalPhones({ dataFile, adb, adbPath: () => "/usr/bin/adb" });

    expect((await phones.list()).phones).toEqual([]);

    const answer = await phones.rescan();

    expect(calls.map((args) => args[0])).toEqual(["devices", "kill-server", "devices", "-s"]);
    expect(answer).toEqual({
      available: true,
      phones: [{ serial: "R58M12ABCDE", link: "usb", state: "device", model: "Pixel 8", android: "14", boundBotIds: [] }],
    });
  });

  it("says adb is missing rather than reporting no phones", async () => {
    const phones = createPhysicalPhones({ dataFile: workspace(), adb: fakeAdb().adb, adbPath: () => null });
    expect(await phones.list()).toEqual({ available: false, reasonCode: "adb-unavailable", phones: [] });
  });

  it("leaves out a network phone nobody paired here, and an emulator", async () => {
    const dataFile = workspace();
    const { adb } = fakeAdb({ devices: "192.168.9.9:5555 device product:x model:Stray transport_id:9\nemulator-5554 device product:sdk model:Emu transport_id:8" });
    const phones = createPhysicalPhones({ dataFile, adb, adbPath: () => "/usr/bin/adb" });

    expect((await phones.list()).phones).toEqual([]);
  });

  it("remembers a paired wireless phone and lists it when it is away", async () => {
    const dataFile = workspace();
    const fake = fakeAdb({ devices: "" });
    const phones = createPhysicalPhones({ dataFile, adb: fake.adb, adbPath: () => "/usr/bin/adb", now: () => 0 });

    const paired = await phones.pair({ host: "192.168.1.23", port: 37123, pairPort: 41234, code: "123456" });
    expect(paired.serial).toBe("192.168.1.23:37123");
    expect(paired.link).toBe("wifi");

    fake.listed();
    const away = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: "" }).adb, adbPath: () => "/usr/bin/adb" });
    expect((await away.list()).phones).toEqual([{
      serial: "192.168.1.23:37123", link: "wifi", address: "192.168.1.23:37123", state: "offline", model: "Android phone",
      firstUsedAt: new Date(0).toISOString(), boundBotIds: [],
    }]);
  });

  it("refuses a pairing whose device never answered, and remembers nothing", async () => {
    const dataFile = workspace();
    const silent = async (args: string[]): Promise<Buffer> => {
      if (args[0] === "devices") return Buffer.from("List of devices attached\n\n");
      if (args[0] === "pair") return Buffer.from("Successfully paired");
      if (args[0] === "connect") return Buffer.from("connected");
      return Buffer.alloc(0);
    };
    const phones = createPhysicalPhones({ dataFile, adb: silent, adbPath: () => "/usr/bin/adb" });

    await expect(phones.pair({ host: "10.0.0.2", port: 5555, pairPort: 41234, code: "123456" }))
      .rejects.toThrow("did not connect");
    expect(phones.known("10.0.0.2:5555")).toBe(false);
  });

  it("reports adb's own words when pairing fails", async () => {
    const phones = createPhysicalPhones({
      dataFile: workspace(), adb: fakeAdb({ pairFails: "Failed: Wrong password" }).adb, adbPath: () => "/usr/bin/adb",
    });
    await expect(phones.pair({ host: "192.168.1.23", port: 37123, pairPort: 41234, code: "000000" }))
      .rejects.toThrow("Wrong password");
  });

  it("adopts a cable phone, and refuses one that has not allowed USB debugging", async () => {
    const dataFile = workspace();
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE }).adb, adbPath: () => "/usr/bin/adb", now: () => 0 });

    expect((await phones.adopt("R58M12ABCDE")).state).toBe("device");
    expect(phones.known("R58M12ABCDE")).toBe(true);

    const locked = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE_LOCKED }).adb, adbPath: () => "/usr/bin/adb" });
    await expect(locked.adopt("R58M12ABCDE")).rejects.toThrow("Allow USB debugging");
  });

  it("lets several bots use one phone, and one bot use only one phone", async () => {
    const dataFile = workspace();
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE }).adb, adbPath: () => "/usr/bin/adb", now: () => 0 });
    await phones.adopt("R58M12ABCDE");

    await phones.bind("bot-7", "R58M12ABCDE");
    await phones.bind("bot-8", "R58M12ABCDE");
    expect(phones.serialFor("bot-7")).toBe("R58M12ABCDE");
    expect(phones.serialFor("bot-8")).toBe("R58M12ABCDE");
    expect((await phones.list()).phones[0]?.boundBotIds).toEqual(["bot-7", "bot-8"]);

    await phones.bind("bot-7", null);
    expect(phones.serialFor("bot-7")).toBeNull();
    expect(phones.serialFor("bot-8")).toBe("R58M12ABCDE");
  });

  it("moves a bot off its old phone when it joins a new one", async () => {
    const dataFile = workspace();
    const two = `${CABLE}\nR58M99ZZZZZ device usb:1-2 product:panther model:Pixel_8 device:panther transport_id:2`;
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: two }).adb, adbPath: () => "/usr/bin/adb", now: () => 0 });
    await phones.adopt("R58M12ABCDE");
    await phones.adopt("R58M99ZZZZZ");
    await phones.bind("bot-7", "R58M12ABCDE");
    await phones.bind("bot-7", "R58M99ZZZZZ");

    expect(phones.serialFor("bot-7")).toBe("R58M99ZZZZZ");
    const bySerial = new Map((await phones.list()).phones.map((phone) => [phone.serial, phone.boundBotIds]));
    expect(bySerial.get("R58M12ABCDE")).toEqual([]);
    expect(bySerial.get("R58M99ZZZZZ")).toEqual(["bot-7"]);
  });

  it("replaces a phone's whole bot list in one call", async () => {
    const dataFile = workspace();
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE }).adb, adbPath: () => "/usr/bin/adb", now: () => 0 });
    await phones.adopt("R58M12ABCDE");
    await phones.bindBots("R58M12ABCDE", ["bot-7", "bot-8"]);
    expect((await phones.list()).phones[0]?.boundBotIds).toEqual(["bot-7", "bot-8"]);

    await phones.bindBots("R58M12ABCDE", ["bot-8"]);
    expect(phones.serialFor("bot-7")).toBeNull();
    expect(phones.serialFor("bot-8")).toBe("R58M12ABCDE");
  });

  it("reads a file written before a phone took several bots", async () => {
    const dataFile = workspace();
    const at = new Date(0).toISOString();
    writeFileSync(dataFile, JSON.stringify({
      phones: [{ serial: "R58M12ABCDE", link: "usb", pairedAt: at, firstUsedAt: at, lastSeenAt: at, boundBotId: "bot-7" }],
    }));
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE }).adb, adbPath: () => "/usr/bin/adb", now: () => 0 });

    expect(phones.serialFor("bot-7")).toBe("R58M12ABCDE");
    expect((await phones.list()).phones[0]?.boundBotIds).toEqual(["bot-7"]);
  });

  it("does not hand out a suspended phone", async () => {
    const dataFile = workspace();
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE }).adb, adbPath: () => "/usr/bin/adb", now: () => 0 });
    await phones.adopt("R58M12ABCDE");
    await phones.bind("bot-7", "R58M12ABCDE");
    await phones.suspend("R58M12ABCDE", true);

    expect(phones.serialFor("bot-7")).toBeNull();
    expect((await phones.list()).phones[0]?.suspended).toBe(true);
  });

  it("names a phone the way the person thinks of it, and forgets the name when cleared", async () => {
    const dataFile = workspace();
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE }).adb, adbPath: () => "/usr/bin/adb", now: () => 0 });
    await phones.adopt("R58M12ABCDE");

    await phones.rename("R58M12ABCDE", "  工作号  ");
    expect((await phones.list()).phones[0]?.label).toBe("工作号");

    await phones.rename("R58M12ABCDE", null);
    expect((await phones.list()).phones[0]?.label).toBeUndefined();

    await expect(phones.rename("NOSUCH", "x")).rejects.toThrow(/not one of this computer/);
  });

  it("reports when this computer first drove the phone, so a new channel can be seen as new", async () => {
    const dataFile = workspace();
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE }).adb, adbPath: () => "/usr/bin/adb", now: () => 1_700_000_000_000 });
    await phones.adopt("R58M12ABCDE");

    expect((await phones.list()).phones[0]?.firstUsedAt).toBe(new Date(1_700_000_000_000).toISOString());
  });

  it("reads a torn registry as an empty one, and writes it atomically", async () => {    const dataFile = workspace();
    writeFileSync(dataFile, "{ not json");
    const phones = createPhysicalPhones({ dataFile, adb: fakeAdb({ devices: CABLE }).adb, adbPath: () => "/usr/bin/adb", now: () => 0 });

    expect((await phones.list()).phones.map((phone) => phone.serial)).toEqual(["R58M12ABCDE"]);
    await phones.adopt("R58M12ABCDE");
    expect(JSON.parse(readFileSync(dataFile, "utf8")).phones[0].serial).toBe("R58M12ABCDE");
  });

  it("runs two pairings one after the other, never at the same time", async () => {
    const dataFile = workspace();
    let inside = 0;
    let overlapped = false;
    const adb = async (args: string[]): Promise<Buffer> => {
      if (args[0] === "pair") {
        inside += 1;
        if (inside > 1) overlapped = true;
        await new Promise((resolve) => setTimeout(resolve, 5));
        inside -= 1;
        return Buffer.from("paired");
      }
      if (args[0] === "connect") return Buffer.from("connected");
      if (args[0] === "devices") {
        return Buffer.from("List of devices attached\n192.168.1.23:37123 device model:Pixel_8\n192.168.1.24:37124 device model:Pixel_8\n");
      }
      return Buffer.alloc(0);
    };
    const phones = createPhysicalPhones({ dataFile, adb, adbPath: () => "/usr/bin/adb", now: () => 0 });

    await Promise.all([
      phones.pair({ host: "192.168.1.23", port: 37123, pairPort: 41234, code: "123456" }),
      phones.pair({ host: "192.168.1.24", port: 37124, pairPort: 41235, code: "654321" }),
    ]);

    expect(overlapped).toBe(false);
  });
});
