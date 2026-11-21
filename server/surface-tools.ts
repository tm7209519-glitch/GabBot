// Which surfaces a turn is actually working on. A tool that only reports what exists is not work on that surface.

export interface ToolMessage {
  role: string;
  tool?: { name?: string };
}

/** The tools a turn called: everything after the person's own message, so last turn's work does not carry over. */
export function turnToolNames(messages: readonly ToolMessage[]): string[] {
  let start = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") { start = index; break; }
  }
  return messages.slice(start + 1).flatMap((message) => message.tool?.name ? [message.tool.name] : []);
}

const PASSIVE = /^(?:restart_|.*_(?:status|profiles|close|tools|list_apps)$)/u;

export function operatingBrowser(names: readonly string[]): boolean {
  return names.some((name) => name.includes("browser") && !PASSIVE.test(name));
}

export function operatingPhone(names: readonly string[]): boolean {
  return names.some((name) => (name.startsWith("android_") || name.startsWith("phone_")) && !PASSIVE.test(name));
}
