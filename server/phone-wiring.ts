// How a bot reaches a phone: its serial, where to start a container, where to send gestures.
//
// Kept out of index.ts on purpose. That file is 14k lines and upstream rewrites it constantly, so every line this fork
// adds there collides on the next merge — and a line upstream happens not to have is dropped without a conflict, which
// is how the phone lanes silently disappeared before. One module, one import, one call site.

import { createAndroidInstances } from "./android-instances.ts";
import { sharedPhysicalPhones } from "./physical-phones.ts";

export interface PhoneLanes {
  /** A ReDroid container per bot, started on demand: two bots never share one phone. */
  androidPhones: ReturnType<typeof createAndroidInstances>;
  /** The serial to drive: the real phone bound to this bot, else its own container. */
  serialFor(botId: string): string;
  /** The environment a bot's MCP servers need to reach its phone. */
  phoneEnv(botId: string): Record<string, string>;
}

export function createPhoneLanes(options: { port: number }): PhoneLanes {
  const androidPhones = createAndroidInstances();
  const serialFor = (botId: string) => sharedPhysicalPhones().serialFor(botId) ?? androidPhones.serialOf(botId);
  return {
    androidPhones,
    serialFor,
    phoneEnv: (botId) => ({
      PH_ANDROID_SERIAL: serialFor(botId),
      PH_ANDROID_START_URL: `http://127.0.0.1:${options.port}/api/bots/${encodeURIComponent(botId)}/android/start`,
      // The choreography channel: gestures go through the phone's own touch encoder, never through adb shell input.
      PH_ANDROID_GESTURE_URL: `http://127.0.0.1:${options.port}/api/physical-gesture/${encodeURIComponent(botId)}`,
    }),
  };
}
