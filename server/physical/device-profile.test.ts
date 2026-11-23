import { describe, expect, it } from "vitest";

import { capabilityOf, kinematicsKeys, parseDeviceProfile, parseGeteventDevices, touchDeviceOf } from "./device-profile.ts";

/** `getevent -lp` as this project's K60E answers it: FocalTech panel, no pressure axis. */
const K60E = `add device 1: /dev/input/event6
  name:     "uinput_nav"
add device 2: /dev/input/event5
  name:     "fts"
  events:
    ABS_MT_TOUCH_MAJOR
    ABS_MT_POSITION_X
    ABS_MT_POSITION_Y
    ABS_MT_TRACKING_ID
add device 3: /dev/input/event0
  name:     "mtk-pmic-keys"`;

/** A panel that does expose pressure, as most Qualcomm phones do. */
const WITH_PRESSURE = `add device 1: /dev/input/event2
  name:     "synaptics_dsx"
  events:
    ABS_MT_POSITION_X
    ABS_MT_POSITION_Y
    ABS_MT_PRESSURE
    ABS_MT_TOUCH_MAJOR
    ABS_MT_TRACKING_ID`;

const input = (devices: string) => ({
  serial: "MZR8QOEYWWGE9TNJ",
  model: "22122RK93C",
  vendor: "Xiaomi",
  soc: "mt6895",
  sdk: "34",
  wmSize: "Physical size: 1080x2400",
  wmDensity: "Physical density: 420",
  devices,
});

describe("parseGeteventDevices", () => {
  it("reads every device and the axes under it", () => {
    const devices = parseGeteventDevices(K60E);

    expect(devices).toHaveLength(3);
    expect(devices[1]).toMatchObject({ node: "/dev/input/event5", name: "fts" });
    expect([...devices[1]!.axes]).toEqual(["ABS_MT_TOUCH_MAJOR", "ABS_MT_POSITION_X", "ABS_MT_POSITION_Y", "ABS_MT_TRACKING_ID"]);
    expect(devices[0]!.axes.size).toBe(0);
  });

  it("picks the multi-touch panel, not the navigation or key device", () => {
    expect(touchDeviceOf(parseGeteventDevices(K60E))?.name).toBe("fts");
    expect(touchDeviceOf(parseGeteventDevices("add device 1: /dev/input/event0\n  name: \"keys\""))).toBeUndefined();
  });
});

describe("parseDeviceProfile", () => {
  it("profiles the panel, the SoC and the family key a fit is stored under", () => {
    const profile = parseDeviceProfile(input(K60E));

    expect(profile).toMatchObject({
      serial: "MZR8QOEYWWGE9TNJ",
      model: "22122RK93C",
      vendor: "Xiaomi",
      soc: "mt6895",
      sdk: 34,
      panel: { w: 1080, h: 2400, dpi: 420 },
      touch: { node: "/dev/input/event5", name: "fts", deviceCount: 3 },
    });
    expect(profile.touch.axes).toEqual({ pressure: false, major: true, position: true, tracking: true });
    expect(kinematicsKeys(profile)).toEqual(["22122rk93c", "mt6895"]);
  });

  it("records a pressure axis when the panel has one, because that decides whether a fit is measured or a prior", () => {
    expect(parseDeviceProfile(input(WITH_PRESSURE)).touch.axes.pressure).toBe(true);
  });

  it("still profiles a phone with no touch device at all, so the caller can say why", () => {
    const profile = parseDeviceProfile({ ...input(""), model: "", vendor: "", soc: "", sdk: "", wmSize: "", wmDensity: "" });

    expect(profile.touch.axes).toEqual({ pressure: false, major: false, position: false, tracking: false });
    expect(profile.model).toBe("MZR8QOEYWWGE9TNJ");
    expect(profile.panel).toEqual({ w: 0, h: 0, dpi: 0 });
  });

  it("takes an overridden screen size, which some phones report alongside the physical one", () => {
    const profile = parseDeviceProfile({ ...input(K60E), wmSize: "Physical size: 1440x3200\nOverride size: 1080x2400" });
    expect(profile.panel).toMatchObject({ w: 1440, h: 3200 });
  });
});

describe("capabilityOf", () => {
  const channel = { hasPressure: true, hasArea: false };

  it("separates what the channel can carry from what this panel can be calibrated against", () => {
    const k60e = capabilityOf(parseDeviceProfile(input(K60E)), channel);

    expect(k60e.injectsPressure).toBe(true);
    expect(k60e.calibratesPressure).toBe(false);
    expect(k60e.pressureSource).toBe("prior");
    expect(k60e.injectsArea).toBe(false);
    expect(k60e.calibratesArea).toBe(true);
    expect(k60e.areaNote).toBe("channel");
  });

  it("calls a phone with both axes calibrated, and says nothing is missing", () => {
    const full = capabilityOf(parseDeviceProfile(input(WITH_PRESSURE)), channel);
    expect(full.pressureSource).toBe("calibrated");
    expect(full.areaNote).toBe("channel");
  });

  it("says 'both' when neither the channel nor the panel has an area axis", () => {
    const neither = capabilityOf({ touch: { node: '/dev/input/event1', name: 'panel', deviceCount: 1, axes: { pressure: false, major: false, position: true, tracking: true } } }, { hasPressure: true, hasArea: false });
    expect(neither.areaNote).toBe("both");
  });
});
