import { describe, expect, it } from "vitest";

import { mapCardTarget } from "./map-card-target";

describe("what a Team-map card opens", () => {
  it("opens the bot's own desktop from its desktop card", () => {
    expect(mapCardTarget({ id: "bot-1", botIds: ["bot-1"] })).toEqual({ botId: "bot-1", view: "computer" });
  });

  it("opens the browser from a browser card, not a panel on whatever was last shown", () => {
    // The card's id is the surface key, never a bot id: reading it as one opened the wrong assistant entirely.
    expect(mapCardTarget({ id: "browser:bot-1", botIds: ["bot-1"], surface: "browser" })).toEqual({ botId: "bot-1", view: "browser" });
  });

  it("opens the phone from a phone card", () => {
    expect(mapCardTarget({ id: "phone:bot-1", botIds: ["bot-1"], surface: "phone" })).toEqual({ botId: "bot-1", view: "android" });
  });

  it("opens the conversation itself from the mirror card", () => {
    expect(mapCardTarget({ id: "talk:bot-1", botIds: ["bot-1"], surface: "conversation" })).toEqual({ botId: "bot-1" });
  });

  it("falls back to the id when a row names no owner", () => {
    expect(mapCardTarget({ id: "bot-9" })).toEqual({ botId: "bot-9", view: "computer" });
  });
});
