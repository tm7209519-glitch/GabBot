import {
  perBotLocalVmTarget,
  type ContainerComputerStatus,
  type LocalVmTarget,
  type Runtime,
} from "./container-computer.ts";
import type { LocalVmInventoryBot } from "./local-vm-inventory.ts";

/** A desktop stopped and unused this long gives its seat back instead of blocking every other bot forever. */
export const RECLAIM_STOPPED_LOCAL_VM_MS = 72 * 60 * 60_000;

/** One bot's desktop as far as the per-bot seat limit is concerned: never a viewer URL, password or host path. */
export interface LocalVmOccupant {
  botId: string;
  name: string;
  container: "running" | "stopped";
  ready: boolean;
  inUse: boolean;
  stoppedAt: string | null;
  reclaimable: boolean;
}

export interface LocalVmSeatProbe {
  bots: LocalVmInventoryBot[];
  runtime: Runtime;
  status(target: LocalVmTarget): Promise<ContainerComputerStatus>;
  inUse(target: LocalVmTarget): boolean;
  now?: () => number;
}

export interface LocalVmSeatReclaim extends LocalVmSeatProbe {
  remove(target: LocalVmTarget): Promise<unknown>;
  keepBotId?: string;
  staleMs?: number;
}

function stoppedLongEnough(stoppedAt: string | null, now: number, staleMs: number): boolean {
  if (!stoppedAt) return false;
  const stopped = Date.parse(stoppedAt);
  // An unreadable timestamp never proves a desktop unused, so it is never reclaimed on a guess.
  return Number.isFinite(stopped) && now - stopped >= staleMs;
}

/**
 * Every per-bot desktop that holds a seat, with why: a person who is refused has to see whose desktop is
 * in the way, and whether it can be given back without asking anyone.
 */
export async function perBotLocalVmOccupants(probe: LocalVmSeatProbe): Promise<LocalVmOccupant[]> {
  const now = (probe.now ?? Date.now)();
  const targets = [...new Map(probe.bots.map((bot) => {
    const target = perBotLocalVmTarget(bot.id);
    return [target.key, { bot, target }] as const;
  })).values()];
  const rows = await Promise.all(targets.map(async ({ bot, target }) => {
    const status = await probe.status(target);
    if (status.container === "missing") return null;
    const inUse = probe.inUse(target);
    const stoppedAt = status.container === "stopped" ? status.stopped_at ?? null : null;
    return {
      botId: bot.id,
      name: bot.name,
      container: status.container,
      ready: status.ready === true,
      inUse,
      stoppedAt,
      reclaimable: !inUse && stoppedLongEnough(stoppedAt, now, RECLAIM_STOPPED_LOCAL_VM_MS),
    } satisfies LocalVmOccupant;
  }));
  return rows.filter((row): row is LocalVmOccupant => row !== null);
}

/**
 * Gives seats back before refusing anyone: only desktops nobody is using, stopped longer than the reclaim
 * window, and never the one being created now. `keepBotId` is that requester.
 */
export async function reclaimStalePerBotLocalVms(reclaim: LocalVmSeatReclaim): Promise<LocalVmOccupant[]> {
  const staleMs = reclaim.staleMs ?? RECLAIM_STOPPED_LOCAL_VM_MS;
  const now = (reclaim.now ?? Date.now)();
  const occupants = await perBotLocalVmOccupants(reclaim);
  const reclaimable = occupants.filter((occupant) => occupant.botId !== reclaim.keepBotId
    && !occupant.inUse && occupant.container === "stopped"
    && stoppedLongEnough(occupant.stoppedAt, now, staleMs));
  const removed: LocalVmOccupant[] = [];
  for (const occupant of reclaimable) {
    await reclaim.remove(perBotLocalVmTarget(occupant.botId));
    removed.push(occupant);
  }
  return removed;
}
