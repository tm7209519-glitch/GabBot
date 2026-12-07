// How a bot reaches its phone: its serial, and where gestures go.
//
// Kept out of index.ts on purpose. That file is 14k lines and upstream rewrites it constantly, so every line this fork
// adds there collides on the next merge — and a line upstream happens not to have is dropped without a conflict, which
// is how the phone lanes silently disappeared before. One module, one import, one call site.
//
// There is exactly one lane: a real phone plugged into this computer and bound to the bot. The emulator lane (a ReDroid
// container per bot, started on demand) was removed on purpose — it needed Docker, WSL and a bridge network to work,
// and it could not do what a real phone does.
import { sharedPhysicalPhones } from "./physical-phones.ts";

/** The real phone bound to this bot, or "" when the person assigned it none. */
export const phoneSerialFor = (botId: string): string => sharedPhysicalPhones().serialFor(botId) ?? "";

/**
 * The environment a bot's own phone driver runs with.
 *
 * `PH_ANDROID_SERIAL` is always present — empty when this bot was assigned no phone — because the driver reads that
 * difference: present-and-empty means "this bot has none", an absent variable means "this is the panel, which may drive
 * whatever is plugged in". Without it every bot got the machine's one cabled phone.
 */
export function phoneDriverEnv(botId: string): Record<string, string> {
  return { PH_ANDROID_SERIAL: phoneSerialFor(botId) };
}

export interface PhoneLanes {
  /** The serial of the real phone bound to this bot. Empty when none is bound. */
  serialFor(botId: string): string;
  /** The environment a bot's MCP servers need to reach its phone. */
  phoneEnv(botId: string): Record<string, string>;
}

export function createPhoneLanes(options: { port: number }): PhoneLanes {
  const serialFor = phoneSerialFor;
  return {
    serialFor,
    phoneEnv: (botId) => {
      const serial = serialFor(botId);
      return {
        // Always present, empty when this bot was assigned no phone: the driver reads "present and empty" as "this bot
        // has no phone", and an absent variable as "this is the panel, which may drive whatever is plugged in". Without
        // that difference an unassigned bot picked up the one phone on the cable.
        PH_ANDROID_SERIAL: serial,
        // The choreography channel: gestures go through the phone's own touch encoder, never through adb shell input.
        PH_ANDROID_GESTURE_URL: `http://127.0.0.1:${options.port}/api/physical-gesture/${encodeURIComponent(botId)}`,
      };
    },
  };
}
