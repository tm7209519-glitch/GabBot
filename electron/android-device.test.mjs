import { describe, expect, it } from "vitest";

import {
  createAndroidDeviceController,
  parseAdbDevices,
  resolveAdbBinary,
} from "./android-device.mjs";

const devicesOutput = `List of devices attached
USB123\tdevice product:husky model:Pixel_8_Pro usb:1-2 transport_id:4
USB456\tunauthorized usb:1-3 transport_id:5
emulator-5554\tdevice product:sdk_gphone model:Android_SDK transport_id:6
192.0.2.4:5555\tdevice product:remote model:Remote_Phone transport_id:7
`;

describe("Android USB device bridge", () => {
  it("parses physical USB devices separately from emulators and network devices", () => {
    expect(parseAdbDevices(devicesOutput)).toEqual([
      expect.objectContaining({ serial: "USB123", state: "device", connection: "usb", model: "Pixel 8 Pro" }),
      expect.objectContaining({ serial: "USB456", state: "unauthorized", connection: "usb" }),
      expect.objectContaining({ serial: "emulator-5554", connection: "emulator" }),
      expect.objectContaining({ serial: "192.0.2.4:5555", connection: "network" }),
    ]);
  });

  it("resolves an explicit ADB path before PATH and SDK fallbacks", () => {
    const checked = [];
    const result = resolveAdbBinary({
      platform: "darwin",
      env: { OMB_ADB_PATH: "/trusted/adb", PATH: "/other/bin" },
      homeDir: "/Users/test",
      resourcesPath: "/Resources",
      exists(candidate) {
        checked.push(candidate);
        return candidate === "/trusted/adb";
      },
    });
    expect(result).toBe("/trusted/adb");
    expect(checked).toEqual(["/trusted/adb"]);
  });

  it("captures a validated USB device and maps normalized swipes to ADB pixels", async () => {
    const calls = [];
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(2_000),
    ]);
    const run = async (_binary, args, options) => {
      calls.push({ args, options });
      if (args[0] === "devices") return { stdout: devicesOutput, stderr: "" };
      if (args.includes("screencap")) return { stdout: png, stderr: Buffer.alloc(0) };
      return { stdout: "", stderr: "" };
    };
    const controller = createAndroidDeviceController({ run, resolveBinary: () => "/trusted/adb" });

    await expect(controller.frame("USB123")).resolves.toMatchObject({
      serial: "USB123",
      dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    });
    await controller.input("USB123", {
      type: "swipe",
      fromX: 0.5,
      fromY: 0.8,
      toX: 0.5,
      toY: 0.2,
      durationMs: 240,
      width: 1080,
      height: 2400,
    });

    expect(calls.at(-1)?.args).toEqual([
      "-s", "USB123", "shell", "input", "swipe", "540", "1920", "540", "480", "240",
    ]);
  });

  it("rejects network devices and shell metacharacters", async () => {
    const run = async () => ({ stdout: devicesOutput, stderr: "" });
    const controller = createAndroidDeviceController({ run, resolveBinary: () => "/trusted/adb" });

    await expect(controller.frame("192.0.2.4:5555")).rejects.toThrow("no longer connected");
    await expect(
      controller.input("USB123", {
        type: "text",
        text: "hello; reboot",
      }),
    ).rejects.toThrow("basic punctuation");
  });

  it("accepts a loopback ReDroid container but keeps rejecting other wireless transports", async () => {
    const output = `List of devices attached
127.0.0.1:5555\tdevice product:redroid model:redroid14_x86_64_only transport_id:2
localhost:5555\tdevice product:redroid model:redroid14_x86_64_only transport_id:3
10.0.0.5:5555\tdevice product:remote model:Remote_Phone transport_id:4
192.0.2.4:5555\tdevice product:remote model:Remote_Phone transport_id:5
`;
    const run = async (_binary, args) => {
      if (args[0] === "devices") return { stdout: output, stderr: "" };
      return { stdout: "", stderr: "" };
    };
    const controller = createAndroidDeviceController({ run, resolveBinary: () => "/trusted/adb" });

    const status = await controller.status({ fresh: true });
    expect(status.devices.map((device) => device.serial)).toEqual([
      "127.0.0.1:5555",
      "localhost:5555",
    ]);
  });

  it("connects a loopback ReDroid endpoint when only a mislabelled emulator is visible", async () => {
    const calls = [];
    let connected = false;
    const run = async (_binary, args) => {
      calls.push(args);
      if (args[0] === "connect") {
        expect(args[1]).toBe("127.0.0.1:5555");
        connected = true;
        return { stdout: "connected to 127.0.0.1:5555", stderr: "" };
      }
      if (args[0] === "devices") {
        return {
          stdout: connected
            ? "List of devices attached\n127.0.0.1:5555\tdevice product:redroid model:redroid14_x86_64_only transport_id:2\n"
            : "List of devices attached\nemulator-5554\tdevice product:redroid model:redroid14_x86_64_only transport_id:1\n",
          stderr: "",
        };
      }
      return { stdout: "", stderr: "" };
    };
    const controller = createAndroidDeviceController({ run, resolveBinary: () => "/trusted/adb" });

    const status = await controller.status({ fresh: true });
    expect(calls.some((args) => args[0] === "connect")).toBe(true);
    expect(status.devices.map((device) => device.serial)).toEqual(["127.0.0.1:5555"]);
  });
});
