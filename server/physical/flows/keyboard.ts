// Typing text that `input text` cannot carry.
//
// Android's own `input text` takes ASCII only — that is the shell command's own limit, not this lane's — so a phone
// that has an input method receiving broadcasts (ADBKeyboard, the accepted answer for automation since 2013) is asked
// to type the text instead. Nothing is installed by this code: an absent keyboard simply reports "not here", and the
// caller falls back to the clipboard.
import type { Adb } from "./device.ts";

const ASCII = /^[\x20-\x7e]*$/;

/** Whether a real Unicode string can be typed here, and whether this phone has the input method that does it. */
export const PRINTABLE_ASCII = ASCII;

const ADB_KEYBOARD = "com.android.adbkeyboard";
const known = new Map<string, boolean>();

/** ADBKeyboard listens for these two: base64 always, plain text when the app is older than the base64 one. */
async function installed(adb: Adb, serial: string): Promise<boolean> {
  const kept = known.get(serial);
  if (kept !== undefined) return kept;
  const answer = await adb(["-s", serial, "shell", "pm", "list", "packages", ADB_KEYBOARD], { timeoutMs: 4_000 })
    .then((out) => out.toString("utf8").includes(ADB_KEYBOARD))
    .catch(() => false);
  known.set(serial, answer);
  return answer;
}

/**
 * Types `text` through the phone's own input method, or reports false when this phone has none that takes commands.
 *
 * The broadcast is fire-and-forget by nature, so a delivery that the keyboard ignored cannot be told apart here; the
 * caller still has the clipboard path behind it.
 */
export async function keyboardText(adb: Adb, serial: string, text: string): Promise<boolean> {
  if (!(await installed(adb, serial))) return false;
  const encoded = Buffer.from(text, "utf8").toString("base64");
  const result = await adb(
    ["-s", serial, "shell", "am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", encoded],
    { timeoutMs: 6_000 },
  ).catch(() => null);
  if (!result) return false;
  const said = result.toString("utf8");
  if (said.includes("Broadcast completed")) return true;
  // The older keyboard takes the string itself.
  const plain = await adb(["-s", serial, "shell", "am", "broadcast", "-a", "ADB_INPUT_TEXT", "--es", "msg", text], {
    timeoutMs: 6_000,
  }).catch(() => null);
  return Boolean(plain && plain.toString("utf8").includes("Broadcast completed"));
}
