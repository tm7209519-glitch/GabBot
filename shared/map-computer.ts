/** How the Team map names a computer's state. */
export type MapComputerState = "starting" | "working" | "idle" | "asleep" | "off" | "problem";

/** What a bot is working on in the Team map: its desktop, its own browser, its phone, or its conversation. */
export type MapComputerSurface = "computer" | "browser" | "phone" | "conversation";

/** One computer drawn on the Team map. `id` is its owner: the bot's id, or the team computer's owner key. */
export interface MapComputer {
  id: string;
  kind: "bot" | "team";
  /** Absent means the bot's desktop: the cloud computer, or the Local VM it uses. */
  surface?: MapComputerSurface;
  name: string;
  /** The team a shared computer belongs to; absent for a bot's own computer. */
  section?: string;
  botIds: string[];
  state: MapComputerState;
  /** A conversation mirror: the bot's newest lines while it works, instead of a screen. */
  mirror?: { at: number; text: string };
  /** `data` (base64) comes only when the caller does not already hold this version; the event stream carries turn frames. */
  frame?: { version: string; at: number; mime: string; source: "turn" | "map"; data?: string };
}

/** GET /api/computers/frames. `now` is the server's clock, for the age of each frame. */
export interface MapComputersPayload {
  configured: boolean;
  available: boolean;
  now: number;
  computers: MapComputer[];
}

/** GET /api/computers/browsing: the site (host only) a working bot's built-in browser shows now. */
export interface MapBrowsingPayload {
  bots: Array<{ botId: string; site: string }>;
}
