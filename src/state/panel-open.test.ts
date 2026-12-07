// 地图的卡片名了标签，store 就必须把它记住 —— 之前这里漏了，面板收到的永远是空，于是每次都落在上次的标签上。
import { describe, expect, it } from "vitest";

import { reducer, initialState, type AppState } from "./store";

const bot = (id: string) => ({ id, name: id, threadId: `t-${id}`, messages: [] }) as never;

function state(extra: Partial<AppState> = {}): AppState {
  return { ...initialState, bots: [bot("a"), bot("b")] as never, selectedId: "a", ...extra } as AppState;
}

describe("opening a bot's panel with a named tab", () => {
  it("remembers the tab the caller asked for", () => {
    const next = reducer(state(), { type: "toggleComputer", open: true, botId: "b", view: "android" });
    expect(next.selectedId).toBe("b");
    expect(next.computerOpen).toBe(true);
    expect(next.computerViewRequest).toMatchObject({ botId: "b", view: "android", consumed: false });
  });

  it("gives a second request a new id, so the panel acts on it again", () => {
    const first = reducer(state(), { type: "toggleComputer", open: true, botId: "a", view: "android" });
    const second = reducer(first, { type: "toggleComputer", open: true, botId: "a", view: "browser" });
    expect(second.computerViewRequest?.requestId).toBe((first.computerViewRequest?.requestId ?? 0) + 1);
    expect(second.computerViewRequest?.view).toBe("browser");
  });

  it("asks for no tab when the caller names none", () => {
    const next = reducer(state(), { type: "toggleComputer", open: true, botId: "b" });
    expect(next.computerViewRequest ?? null).toBeNull();
  });

  it("marks a request consumed when the panel reports back", () => {
    const asked = reducer(state(), { type: "toggleComputer", open: true, botId: "b", view: "android" });
    const id = asked.computerViewRequest!.requestId;
    expect(reducer(asked, { type: "computerViewConsumed", requestId: id }).computerViewRequest?.consumed).toBe(true);
  });
});

describe("each bot's screen panel is its own", () => {
  it("opens for one bot without opening for another", () => {
    const opened = reducer(state(), { type: "toggleComputer", open: true, botId: "b" });
    expect(opened.computerOpen).toBe(true);
    expect(opened.computerOpenBots).toEqual({ b: true });

    // Switching to a leaves b's panel remembered, and shows nothing for a.
    const switched = reducer(opened, { type: "select", id: "a" });
    expect(switched.selectedId).toBe("a");
    expect(switched.computerOpen).toBe(false);
    expect(switched.computerOpenBots).toEqual({ b: true });
  });

  it("comes back to the bot whose panel was left open", () => {
    const opened = reducer(state(), { type: "toggleComputer", open: true, botId: "b" });
    const away = reducer(opened, { type: "select", id: "a" });
    const back = reducer(away, { type: "select", id: "b" });
    expect(back.computerOpen).toBe(true);
  });

  it("closes only the bot it was closed on", () => {
    const both = reducer(reducer(state(), { type: "toggleComputer", open: true, botId: "a" }), { type: "toggleComputer", open: true, botId: "b" });
    const closedB = reducer(both, { type: "toggleComputer", open: false, botId: "b" });
    expect(closedB.computerOpenBots.a).toBe(true);
    expect(closedB.computerOpenBots.b).toBeUndefined();
    const backToA = reducer(closedB, { type: "select", id: "a" });
    expect(backToA.computerOpen).toBe(true);
  });

  it("gives way to another side panel for the bot on screen", () => {
    const opened = reducer(state(), { type: "toggleComputer", open: true, botId: "b" });
    expect(reducer(opened, { type: "toggleActivity", open: true }).computerOpenBots).toEqual({});
  });
});

describe("the conversation peek", () => {
  it("opens on the bot a card names, and closes on null", () => {
    const open = reducer(state(), { type: "peekConversation", botId: "b" });
    expect(open.conversationPeek).toBe("b");
    expect(reducer(open, { type: "peekConversation", botId: null }).conversationPeek).toBeNull();
  });

  it("takes the place of a panel that was already open", () => {
    const withComputer = reducer(state(), { type: "toggleComputer", open: true, botId: "b" });
    expect(withComputer.computerOpen).toBe(true);
    const peek = reducer(withComputer, { type: "peekConversation", botId: "b" });
    expect(peek.conversationPeek).toBe("b");
    expect(peek.computerOpen).toBe(false);
  });

  it("goes away when another side panel opens", () => {
    // One side panel at a time: the newest wins, whichever kind it is.
    const peeked = reducer(state(), { type: "peekConversation", botId: "b" });
    for (const open of [
      { type: "toggleComputer", open: true, botId: "b" } as const,
      { type: "toggleInspector", open: true } as const,
      { type: "toggleActivity", open: true } as const,
      { type: "toggleSettings", open: true } as const,
      { type: "togglePlugins", open: true } as const,
      { type: "toggleAppSettings", open: true } as const,
    ]) {
      expect(reducer(peeked, open).conversationPeek, open.type).toBeNull();
    }
  });
});
