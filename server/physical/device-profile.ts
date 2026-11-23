// What this phone can actually do, read off the phone rather than assumed.
//
// Everything here comes from adb: `getevent -lp` lists the axes each input device has, `wm size` and `wm density`
// give the panel, three getprop calls give the model, vendor and SoC. Parsing is a pure function of those strings,
// so the whole decision table is testable without a phone.
//
// Two different questions, deliberately kept apart:
//   - can the injection channel carry a value?  — a property of the backend (scrcpy carries pressure, not area);
//   - can a person's own touch be measured?      — a property of this phone's panel (`ABS_MT_PRESSURE` and
//                                                  `ABS_MT_TOUCH_MAJOR` are on some panels and not others).
// A phone that answers no to the second is not broken: it still gets a pressure envelope, just one taken from the
// priors instead of from its own calibrated press. That is what makes one code path fit every Android phone.

/** One input device, as `getevent -lp` describes it. */
export type TouchDevice = {
  node: string;
  name: string;
  axes: Set<string>;
};

export type DeviceProfile = {
  serial: string;
  /** `ro.product.model`, e.g. "22122RK93C". */
  model: string;
  /** `ro.product.brand`. */
  vendor: string;
  /** `ro.board.platform` — the family a kinetic profile can be shared across. */
  soc: string;
  /** `ro.build.version.sdk`. */
  sdk: number;
  panel: { w: number; h: number; dpi: number };
  touch: {
    /** The node that reports multi-touch, e.g. "/dev/input/event5". */
    node: string;
    /** Its driver name, e.g. "fts" for a FocalTech panel. */
    name: string;
    /** Which axes this panel exposes. Anything false here cannot be calibrated on this phone. */
    axes: { pressure: boolean; major: boolean; position: boolean; tracking: boolean };
    /** How many input devices the phone has, for the enumeration check of the reference design. */
    deviceCount: number;
  };
};

/** `getevent -lp` as a list of devices with their axes. */
export function parseGeteventDevices(text: string): TouchDevice[] {
  const devices: TouchDevice[] = [];
  let current: TouchDevice | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const add = /^add device \d+:\s*(\S+)$/.exec(line);
    if (add) {
      current = { node: add[1]!, name: "", axes: new Set() };
      devices.push(current);
      continue;
    }
    if (!current) continue;
    const name = /^name:\s*"(.*)"$/.exec(line);
    if (name) {
      current.name = name[1]!;
      continue;
    }
    const axis = /^(ABS_[A-Z0-9_]+)\b/.exec(line);
    if (axis) current.axes.add(axis[1]!);
  }
  return devices;
}

/** The device a finger lands on: the one reporting multi-touch positions, preferring one with a tracking id. */
export function touchDeviceOf(devices: readonly TouchDevice[]): TouchDevice | undefined {
  return devices.find((device) => device.axes.has("ABS_MT_POSITION_X") && device.axes.has("ABS_MT_TRACKING_ID"))
    ?? devices.find((device) => device.axes.has("ABS_MT_POSITION_X"));
}

export type ProfileInput = {
  serial: string;
  model: string;
  vendor: string;
  soc: string;
  sdk: string;
  wmSize: string;
  wmDensity: string;
  /** `getevent -lp`. */
  devices: string;
};

/**
 * The phone's capabilities, from what adb printed. A phone with no multi-touch device at all is still profiled —
 * every axis false — so the caller can say why it will not work instead of failing on an empty string.
 */
export function parseDeviceProfile(input: ProfileInput): DeviceProfile {
  const devices = parseGeteventDevices(input.devices);
  const touch = touchDeviceOf(devices);
  const axes = touch?.axes ?? new Set<string>();
  const has = (axis: string) => axes.has(axis);
  const size = /(\d+)x(\d+)/.exec(input.wmSize);
  const dpi = /(\d+)/.exec(input.wmDensity);

  return {
    serial: input.serial,
    model: input.model.trim() || input.serial,
    vendor: input.vendor.trim(),
    soc: input.soc.trim(),
    sdk: Number(input.sdk.trim()) || 0,
    panel: { w: Number(size?.[1] ?? 0), h: Number(size?.[2] ?? 0), dpi: Number(dpi?.[1] ?? 0) },
    touch: {
      node: touch?.node ?? "",
      name: touch?.name ?? "",
      axes: { pressure: has("ABS_MT_PRESSURE"), major: has("ABS_MT_TOUCH_MAJOR"), position: has("ABS_MT_POSITION_X"), tracking: has("ABS_MT_TRACKING_ID") },
      deviceCount: devices.length,
    },
  };
}

/** The profile keys a kinetic fit is stored under, most specific first. */
export function kinematicsKeys(profile: Pick<DeviceProfile, "model" | "soc">): string[] {
  const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return [slug(profile.model), slug(profile.soc)].filter((key): key is string => Boolean(key));
}

/** What this phone, behind this backend, can do — the one object the panel and the scenario layer read. */
export type Capability = {
  /** The channel carries a pressure value. */
  injectsPressure: boolean;
  /** The channel carries a contact size. */
  injectsArea: boolean;
  /** This phone's own press can be measured, so the envelope is calibrated rather than taken from the priors. */
  calibratesPressure: boolean;
  /** This phone's own contact area can be measured. */
  calibratesArea: boolean;
  /** Why the pressure envelope is a prior, when it is. */
  pressureSource: "calibrated" | "prior";
  /** Why the area axis is missing, when it is. */
  areaNote: "channel" | "panel" | "both" | null;
};

export function capabilityOf(profile: Pick<DeviceProfile, "touch">, channel: { hasPressure: boolean; hasArea: boolean }): Capability {
  const calibratesPressure = profile.touch.axes.pressure;
  const calibratesArea = profile.touch.axes.major;
  return {
    injectsPressure: channel.hasPressure,
    injectsArea: channel.hasArea,
    calibratesPressure,
    calibratesArea,
    pressureSource: calibratesPressure ? "calibrated" : "prior",
    areaNote: channel.hasArea ? (calibratesArea ? null : "panel") : calibratesArea ? "channel" : "both",
  };
}
