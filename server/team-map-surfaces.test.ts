// What the Team map offers to click.
//
// A row exists only while the thing it names can actually be shown: a bot that used the browser earlier in its turn and
// closed it since used to keep a browser card with nothing behind it, which is what the person saw as "a browser card for
// a bot that isn't using the browser".
import { describe, expect, it } from "vitest";

import { createTeamMapSurfaces, type TeamMapSurfaceDeps } from "./team-map-surfaces.ts";

const BOT = { id: "bot-1", threadId: "thread-1", hidden: false, name: "Bot", title: "", description: "", color: "green" } as never;

function deps(overrides: Partial<TeamMapSurfaceDeps> = {}): TeamMapSurfaceDeps {
  return {
    bots: () => [BOT],
    bot: () => BOT,
    messages: () => [],
    botHasActiveTurn: () => true,
    phoneFor: () => "",
    phoneReady: async () => false,
    botBrowserTarget: async () => null,
    browserFrame: async () => null,
    phoneShot: async () => Buffer.alloc(0),
    ...overrides,
  };
}

/** A thread whose current turn called the browser, as `turnToolNames` reads it. */
const browserTurn = [
  { role: "user", at: 1, kind: "text", text: "go" },
  { role: "assistant", at: 2, kind: "activity", tool: { name: "browser_open" } },
] as never;

const plainTurn = [
  { role: "user", at: 1, kind: "text", text: "write a file" },
  { role: "assistant", at: 2, kind: "activity", tool: { name: "write_file" } },
] as never;

describe("the surfaces a bot offers on the map", () => {
  it("offers nothing while no bot is working", async () => {
    const surfaces = createTeamMapSurfaces(deps({ botHasActiveTurn: () => false }));
    expect(await surfaces.ownSurfaces()).toEqual([]);
  });

  it("offers no browser card for a turn that never used the browser", async () => {
    const surfaces = createTeamMapSurfaces(deps({ messages: () => plainTurn }));
    expect(await surfaces.ownSurfaces()).toEqual([]);
  });

  it("offers no browser card once that browser is gone", async () => {
    // The turn called the browser, but nothing is running now: a card here would open an empty frame.
    const surfaces = createTeamMapSurfaces(deps({ messages: () => browserTurn, botBrowserTarget: async () => null }));
    expect(await surfaces.ownSurfaces()).toEqual([]);
  });

  it("offers the browser card while that browser is live", async () => {
    const surfaces = createTeamMapSurfaces(deps({ messages: () => browserTurn, botBrowserTarget: async () => ({ session: "s", spec: {} }) }));
    expect(await surfaces.ownSurfaces()).toEqual([{ botId: "bot-1", key: "browser:bot-1", surface: "browser" }]);
  });

  it("offers a phone card only for a phone this computer gave the bot and adb can see", async () => {
    const phoneTurn = [
      { role: "user", at: 1, kind: "text", text: "send" },
      { role: "assistant", at: 2, kind: "activity", tool: { name: "android_tap" } },
    ] as never;
    const unassigned = createTeamMapSurfaces(deps({ messages: () => phoneTurn, phoneFor: () => "" }));
    expect(await unassigned.ownSurfaces()).toEqual([]);

    const unplugged = createTeamMapSurfaces(deps({ messages: () => phoneTurn, phoneFor: () => "S1", phoneReady: async () => false }));
    expect(await unplugged.ownSurfaces()).toEqual([]);

    const live = createTeamMapSurfaces(deps({ messages: () => phoneTurn, phoneFor: () => "S1", phoneReady: async () => true }));
    expect(await live.ownSurfaces()).toEqual([{ botId: "bot-1", key: "phone:bot-1", surface: "phone" }]);
  });
});
