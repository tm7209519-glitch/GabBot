// What a conversation peek shows.
//
// The peek is a read-only window on a bot's chat, so it has to agree with the chat itself: tool steps stay hidden unless
// the person turned them on, and a row that only looked like their own message stays hidden. Listing `android_batch` and
// `android_read_screen` showed the run's plumbing instead of the conversation.
import type { Message } from "@/state/store";
import { quietRow } from "@/components/chat-bubble";
import { isPureLeakedSystemHarnessMessage } from "../../shared/system-message-guard";

/** Whether the conversation itself would show this row as speech. */
export function spokenRow(message: Message, showToolCalls: boolean): boolean {
  if (message.kind !== "text") return false;
  if (quietRow(message, showToolCalls)) return false;
  return message.role === "user" || !isPureLeakedSystemHarnessMessage(message.text);
}

export type PeekLine = { id: string; role: Message["role"]; text: string };

/** The last `limit` lines a person would read, newest last. */
export function peekLines(messages: readonly Message[], showToolCalls: boolean, limit = 60): PeekLine[] {
  return messages
    .filter((message) => spokenRow(message, showToolCalls))
    .slice(-limit)
    .map((message) => ({
      id: message.id,
      role: message.role,
      text: (message.text ?? "").replace(/\s+/g, " ").trim(),
    }))
    .map((line) => ({ ...line, text: line.text.length > 400 ? `${line.text.slice(0, 399)}…` : line.text }))
    .filter((line) => line.text);
}
