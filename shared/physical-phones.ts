/** A real phone on this computer: the one channel the Android panel did not have, beside the per-bot containers. */

/** How the phone reaches adb: a cable, or wireless debugging paired on this computer. */
export type PhysicalLink = "usb" | "wifi";

/** What adb says about it right now. `offline` also covers a remembered phone that is not plugged in. */
export type PhysicalPhoneState = "device" | "unauthorized" | "offline" | "unknown";

export type PhysicalPhone = {
  serial: string;
  link: PhysicalLink;
  /** What the person called it, when they renamed it; otherwise the model. */
  label?: string;
  /** The wireless address, e.g. "192.168.1.23:37123". */
  address?: string;
  state: PhysicalPhoneState;
  model: string;
  /** Android version, read once per phone and kept for ten minutes. */
  android?: string;
  /** The bots that use this phone; one phone can drive several bots. */
  boundBotIds?: string[];
  /** Set when the observation layer flagged this phone: it takes no more input until someone clears it. */
  suspended?: boolean;
  /** When this computer first drove it: a channel younger than the cooldown is not ready for a valuable account. */
  firstUsedAt?: string;
};

export type PhysicalPhonesAnswer = {
  /** False when adb itself is missing or broken, so an empty list means "cannot see" rather than "none plugged in". */
  available: boolean;
  reasonCode?: "adb-unavailable" | "adb-failed";
  message?: string;
  phones: PhysicalPhone[];
};

/** Wireless debugging: the pairing window gives a port and a code; the screen gives the port to connect to. */
export type PairRequest = {
  host: string;
  /** The port on the Wireless debugging screen, the one `adb connect` uses. */
  port: number;
  /** The port the pairing dialog shows, valid for about a minute. */
  pairPort: number;
  code: string;
};
