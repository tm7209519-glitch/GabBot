// What the Team map draws beside a bot: its desktop, its browser, its phone, and its conversation.
//
// Out of index.ts for the same reason as phone-wiring.ts — that file is rewritten by every upstream release, and the
// four places this fork added there were dropped without a conflict on the last merge. Everything here is injected, so
// the module owns no state and index.ts keeps one call.

import { containerComputerStatus } from "./container-computer.ts";
import { perBotLocalVmTarget } from "./container-computer.ts";
import { containerRuntimeStatus } from "./container-computer.ts";
import { operatingBrowser, operatingPhone, turnToolNames } from "./surface-tools.ts";
import type { BotRecord, Message } from "./store.ts";

/** Which of a bot's own surfaces the map should draw. */
export type OwnSurfaceKind = "computer" | "browser" | "phone";

export interface OwnSurfaceRow {
  botId: string;
  /** `<kind>:<botId>`, handed back to `captureOwnSurface`. */
  key: string;
  surface: OwnSurfaceKind;
}

export interface TeamMapSurfaceDeps {
  bots(): readonly BotRecord[];
  bot(botId: string): BotRecord | null | undefined;
  messages(threadId: string): readonly Message[];
  botHasActiveTurn(botId: string): boolean;
  /** The real phone bound to this bot; empty when none is bound. */
  phoneFor(botId: string): string;
  /** Whether that phone is answering adb right now. */
  phoneReady(serial: string): Promise<boolean>;
  /** Where this bot's browser is, if it has one right now. */
  botBrowserTarget(bot: BotRecord, threadId: string): Promise<BrowserSurfaceTarget | null>;
  /** The newest frame the browser lane already holds, or a fresh capture through the same lane. */
  browserFrame(target: BrowserSurfaceTarget): Promise<{ png: string; format?: string } | null>;
  /** A raw screenshot from a phone, bytes untouched. */
  phoneShot(serial: string): Promise<Buffer>;
}

export interface BrowserSurfaceTarget {
  session: string;
  /** Whatever the caller's browser lane needs to relay a capture; opaque here. */
  spec: unknown;
}

export interface TeamMapSurfaces {
  ownSurfaces(): Promise<OwnSurfaceRow[]>;
  captureOwnSurface(key: string): Promise<{ data: string; mime: string }>;
  conversationMirror(botId: string): { at: number; text: string } | null;
}

export function createTeamMapSurfaces(deps: TeamMapSurfaceDeps): TeamMapSurfaces {
  const ownSurfaces = async (): Promise<OwnSurfaceRow[]> => {
    const working = deps.bots().filter((bot) => !bot.hidden && deps.botHasActiveTurn(bot.id));
    if (working.length === 0) return [];
    const runtime = await containerRuntimeStatus().catch(() => null);
    const rows: OwnSurfaceRow[] = [];
    for (const bot of working) {
      if (runtime?.runtime && runtime.daemonUp) {
        const status = await containerComputerStatus(undefined, undefined, perBotLocalVmTarget(bot.id)).catch(() => null);
        if (status?.container === "running") rows.push({ botId: bot.id, key: `vm:${bot.id}`, surface: "computer" });
      }
      // A surface counts while this turn is working on it, which the turn's own tool calls say — and only while it can
      // actually be shown: a bot that used the browser earlier in the turn and closed it since would otherwise keep a
      // card with nothing behind it.
      const tools = turnToolNames(deps.messages(bot.threadId));
      if (operatingBrowser(tools)) {
        const target = await deps.botBrowserTarget(bot, bot.threadId).catch(() => null);
        if (target) rows.push({ botId: bot.id, key: `browser:${bot.id}`, surface: "browser" });
      }
      const boundPhone = deps.phoneFor(bot.id);
      if (operatingPhone(tools) && boundPhone) {
        if (await deps.phoneReady(boundPhone).catch(() => false)) rows.push({ botId: bot.id, key: `phone:${bot.id}`, surface: "phone" });
      }
    }
    return rows;
  };

  const captureOwnSurface = async (key: string): Promise<{ data: string; mime: string }> => {
    const separator = key.indexOf(":");
    const kind = key.slice(0, separator);
    const botId = key.slice(separator + 1);
    if (kind === "browser") {
      const bot = deps.bot(botId);
      const target = bot ? await deps.botBrowserTarget(bot, bot.threadId).catch(() => null) : null;
      if (!target) throw new Error("this bot has no browser");
      const frame = await deps.browserFrame(target);
      if (!frame?.png) throw new Error("the browser has no frame yet");
      return { data: frame.png, mime: frame.format === "jpeg" ? "image/jpeg" : "image/png" };
    }
    if (kind === "phone") {
      const serial = deps.phoneFor(botId);
      if (!serial) throw new Error("this bot has no phone");
      return { data: (await deps.phoneShot(serial)).toString("base64"), mime: "image/png" };
    }
    throw new Error(`unknown surface ${kind}`);
  };

  const conversationMirror = (botId: string): { at: number; text: string } | null => {
    const bot = deps.bot(botId);
    if (!bot) return null;
    const messages = deps
      .messages(bot.threadId)
      .filter((message) => message.kind === "text" || message.kind === "activity")
      .slice(-4);
    // The card is a thumbnail of the conversation, not the transcript: one trimmed line per message.
    const lines = messages
      .map((message) => {
        const text = (message.text ?? message.tool?.name ?? "").replace(/\s+/g, " ").trim();
        if (!text) return "";
        const clipped = text.length > 110 ? `${text.slice(0, 109)}…` : text;
        return `${message.role === "user" ? "›" : "•"} ${clipped}`;
      })
      .filter(Boolean);
    if (lines.length === 0) return null;
    const last = messages[messages.length - 1];
    return { at: last?.at ?? Date.now(), text: lines.join("\n") };
  };

  return { ownSurfaces, captureOwnSurface, conversationMirror };
}
