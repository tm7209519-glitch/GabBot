import { describe, expect, it, vi } from "vitest";

import { perBotLocalVmTarget, type ContainerComputerStatus, type LocalVmTarget } from "./container-computer.ts";
import { perBotLocalVmOccupants, reclaimStalePerBotLocalVms, RECLAIM_STOPPED_LOCAL_VM_MS } from "./local-vm-seats.ts";

const NOW = Date.parse("2026-11-16T04:00:00.000Z");
const DAY = 24 * 60 * 60_000;

function stoppedDaysAgo(days: number): ContainerComputerStatus {
  return {
    container: "stopped",
    managed: true,
    ready: false,
    problem: null,
    stopped_at: new Date(NOW - days * DAY).toISOString(),
    viewer_url: "http://127.0.0.1:5000/vnc.html#password=secret",
  } as unknown as ContainerComputerStatus;
}

const running = {
  container: "running",
  managed: true,
  ready: true,
  problem: null,
  stopped_at: null,
} as unknown as ContainerComputerStatus;

const missing = { container: "missing", managed: false, ready: false, problem: null } as unknown as ContainerComputerStatus;

const BOTS = [
  { id: "stale", name: "Stale bot", computer: "vm" as const },
  { id: "fresh", name: "Fresh bot", computer: "vm" as const },
  { id: "busy", name: "Busy bot", computer: "vm" as const },
  { id: "absent", name: "Bot without a desktop", computer: "vm" as const },
];

function probe(statuses: Record<string, ContainerComputerStatus>, inUse: string[] = []) {
  return {
    bots: BOTS,
    runtime: "docker" as const,
    now: () => NOW,
    status: vi.fn(async (target: { containerName: string }) => {
      const found = Object.entries(statuses).find(([botId]) => perBotLocalVmTarget(botId).containerName === target.containerName);
      return found ? found[1] : missing;
    }),
    inUse: (target: { containerName: string }) => inUse.some((botId) => perBotLocalVmTarget(botId).containerName === target.containerName),
  };
}

describe("per-bot Local VM seats", () => {
  it("names who holds a seat and flags only long-stopped, unused desktops as reclaimable", async () => {
    const occupants = await perBotLocalVmOccupants(probe({
      stale: stoppedDaysAgo(4),
      fresh: stoppedDaysAgo(1),
      busy: running,
    }, ["busy"]));

    expect(occupants.map((occupant) => [occupant.name, occupant.container, occupant.reclaimable])).toEqual([
      ["Stale bot", "stopped", true],
      ["Fresh bot", "stopped", false],
      ["Busy bot", "running", false],
    ]);
    // Never a viewer password or host path leaves the server with a seat list.
    expect(JSON.stringify(occupants)).not.toContain("vnc.html");
  });

  it("gives back only the seats nobody has used for the reclaim window", async () => {
    const remove = vi.fn(async (_target: LocalVmTarget) => undefined);
    const removed = await reclaimStalePerBotLocalVms({ ...probe({
      stale: stoppedDaysAgo(4),
      fresh: stoppedDaysAgo(1),
    }), remove });

    expect(removed.map((occupant) => occupant.botId)).toEqual(["stale"]);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0]?.[0] as unknown).toEqual(perBotLocalVmTarget("stale"));
  });

  it("never reclaims the desktop being created, one in use, or one whose stop time it cannot read", async () => {
    const remove = vi.fn(async (_target: LocalVmTarget) => undefined);
    const unreadable = { ...stoppedDaysAgo(9), stopped_at: "not a date" } as ContainerComputerStatus;

    const removed = await reclaimStalePerBotLocalVms({ ...probe({
      stale: stoppedDaysAgo(9),
      fresh: unreadable,
      busy: stoppedDaysAgo(9),
    }, ["busy"]), remove, keepBotId: "stale" });

    expect(removed).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("honours a shorter window when one is passed", async () => {
    const remove = vi.fn(async (_target: LocalVmTarget) => undefined);
    const removed = await reclaimStalePerBotLocalVms({ ...probe({ fresh: stoppedDaysAgo(1) }), remove, staleMs: 60 * 60_000 });

    expect(removed.map((occupant) => occupant.botId)).toEqual(["fresh"]);
  });

  it("uses three days as the default reclaim window", () => {
    expect(RECLAIM_STOPPED_LOCAL_VM_MS).toBe(3 * DAY);
  });
});
