// The phone a bot's own driver is told to drive.
//
// This is the line that decides whether a bot can reach a phone at all: `PH_ANDROID_SERIAL` present and empty means
// "this bot has none", absent means "this is the panel". An earlier version copied the server's own variable instead of
// asking the registry, so every bot — assigned or not — drove the one phone on the cable.
import { describe, expect, it } from "vitest";

import { phoneDriverEnv, phoneSerialFor } from "./phone-wiring.ts";

describe("the phone driver's environment", () => {
  it("always names a serial, empty when the person assigned this bot nothing", () => {
    const env = phoneDriverEnv("a-bot-nobody-assigned");
    expect(Object.hasOwn(env, "PH_ANDROID_SERIAL"), "the variable must be present, even when empty").toBe(true);
    expect(env.PH_ANDROID_SERIAL).toBe("");
    expect(phoneSerialFor("a-bot-nobody-assigned")).toBe("");
  });

  it("is the bot's own phone, never the machine's", () => {
    // A bot nobody assigned reads as no phone, which is what makes the driver refuse instead of taking the cable.
    expect(phoneSerialFor("another-bot-nobody-assigned")).toBe("");
  });
});
