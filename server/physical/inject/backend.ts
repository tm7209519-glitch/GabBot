// The scrcpy backend: what this project can do over the channel it already has.
//
// Its `Caps` are the honest answer, and the panel and the scenario layer read them instead of assuming: the pressure
// axis works (the message carries it), the area axis does not (scrcpy's control message has no size field), and a
// process stays on the phone while the session runs.
import type { Caps, TouchBackend, TouchSpec } from "../types.ts";
import { createReportClock } from "./clock.ts";
import { playTouchSpecs, type Send, type Size } from "./sender.ts";

export const SCRCPY_TOUCH_CAPS: Caps = {
  hasPressure: true,
  hasArea: false,
  maxFingers: 1,
  maxRateHz: 120,
  coordSpace: "panel",
  zeroFootprint: false,
};

export type ScrcpyTouchBackendOptions = {
  send: Send;
  control: () => Size | undefined;
  rng?: () => number;
  wait?: (ms: number) => Promise<void>;
};

export function scrcpyTouchBackend(options: ScrcpyTouchBackendOptions): TouchBackend {
  let open = false;
  return {
    caps: SCRCPY_TOUCH_CAPS,
    async open() {
      open = true;
    },
    async close() {
      open = false;
    },
    async play(specs: TouchSpec[], playOptions = {}) {
      if (!open) throw new Error("The touch backend is not open");
      const tuned = playOptions.rateHz !== undefined || playOptions.jitter !== undefined || playOptions.dropP !== undefined;
      const clock = tuned
        ? createReportClock({
            rng: options.rng ?? Math.random,
            ...(playOptions.rateHz !== undefined ? { baseHz: playOptions.rateHz } : {}),
            ...(playOptions.jitter !== undefined ? { jitter: playOptions.jitter } : {}),
            ...(playOptions.dropP !== undefined ? { dropP: playOptions.dropP } : {}),
          })
        : undefined;
      await playTouchSpecs(specs, {
        send: options.send,
        control: options.control,
        ...(options.rng ? { rng: options.rng } : {}),
        ...(options.wait ? { wait: options.wait } : {}),
        ...(clock ? { clock } : {}),
      });
    },
  };
}
