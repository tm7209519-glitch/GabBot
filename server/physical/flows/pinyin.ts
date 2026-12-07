import { pinyin } from "pinyin-pro";

/**
 * What to put in a phone search box so an IME converts it to the name it spells.
 *
 * WeChat's search field only refreshes its suggestions from input-method events, so pasting the name leaves the results
 * empty; typing the syllables and letting the candidate bar commit is the one path that works. Latin text (an English
 * contact name) and digits go through unchanged for the same reason.
 */
export function typingPinyin(text: string): string {
  return pinyin(text, { toneType: "none", type: "array", nonZh: "consecutive" })
    .join("")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}