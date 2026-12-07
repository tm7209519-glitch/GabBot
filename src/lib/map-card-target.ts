// What a card on the Team map opens.
//
// A surface row is keyed by what it is — `browser:<botId>`, `phone:<botId>`, `talk:<botId>` — while a desktop row is
// keyed by the bot itself. Reading `id` as a bot id therefore opened the same assistant's panel from every card; the
// owner is always in `botIds`.
import type { ComputerPanelView } from "./computer-panel-view";

/** A card's target: the bot it belongs to, and the panel tab it stands for (absent: the conversation itself). */
export type MapCardTarget = { botId: string; view?: ComputerPanelView };

const SURFACE_VIEW = { browser: "browser", phone: "android" } as const;

export function mapCardTarget(computer: { id: string; botIds?: readonly string[]; surface?: string }): MapCardTarget {
  const botId = computer.botIds?.[0] ?? computer.id;
  if (computer.surface === "conversation") return { botId };
  const view = SURFACE_VIEW[computer.surface as keyof typeof SURFACE_VIEW] ?? "computer";
  return { botId, view };
}
