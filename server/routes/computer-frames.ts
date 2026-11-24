import * as boat from "../boat.ts";
import { boatHealth } from "../boat-health.ts";
import type { ComputerControl } from "../computer-control.ts";
import type { MapComputer, MapComputersPayload } from "../../shared/map-computer.ts";
import { createComputerFrames, mapComputerState, type ComputerFrames, type FrameMachine } from "../computer-frames.ts";
import type { AppConfig } from "../config.ts";
import { latestTurnFrame } from "../screen-frame-source.ts";
import { sectionKey, type BotRecord, type Store } from "../store.ts";
import { containerComputerFrame, perBotLocalVmTarget } from "../container-computer.ts";
import { teamComputerOwner, type TeamComputerRecord, type TeamComputers } from "../team-computers.ts";
import type { RemoteComputerProvider } from "./config.ts";
import { PASS, type RouteHandler } from "./table.ts";

/** Small enough for a wall of live screens; the bot's own turn frames stay full size. */
export const MAP_FRAME_WIDTH = 480;
const MAP_FRAME_QUALITY = 60;
const MAP_FRAME_PATH = "/tmp/ogb-map-frame.jpg";

export interface ComputerFramesRouteDeps {
  cfg: AppConfig;
  store: Pick<Store, "bots">;
  teamComputers: Pick<TeamComputers, "list">;
  computerControl: Pick<ComputerControl, "snapshot">;
  computerProviderConfigTransitions: Pick<Set<RemoteComputerProvider>, "has">;
  managedBoatOwners(): boat.ManagedBoatOwner[];
  botHasActiveTurn(botId: string): boolean;
  teamComputerInUse(computer: TeamComputerRecord): boolean;
  /** The bot's own surfaces running or in use now: its Local VM, its browser, its phone. */
  ownSurfaces(): Promise<{ botId: string; key: string; surface: "computer" | "browser" | "phone" }[]>;
  /** One frame of a surface listed by ownSurfaces, keyed the same way. */
  captureOwnSurface(key: string, signal: AbortSignal): Promise<{ data: string; mime: string }>;
  /** The bot's newest conversation lines, while its turn works. */
  conversationMirror(botId: string): { at: number; text: string } | null;
}

type MapBot = Pick<BotRecord, "id" | "name" | "section" | "computer" | "cloudBackend" | "hidden">;

/** Auto bots of a team use its computer; a bot set to its own cloud computer, or one that already has one, gets its own. */
export function mapComputers(input: {
  bots: readonly MapBot[];
  teamComputers: readonly Pick<TeamComputerRecord, "id" | "name" | "section">[];
  machine(owner: string): FrameMachine | undefined;
  working(owner: string): boolean;
}): (Omit<MapComputer, "frame" | "mirror"> & { frameKey: string })[] {
  const bots = input.bots.filter((bot) => !bot.hidden);
  const teams = input.teamComputers.filter((computer) => computer.section !== null);
  const sharedBy = (computer: (typeof teams)[number]) => bots.filter((bot) =>
    bot.computer === undefined && bot.cloudBackend !== "vps" && sectionKey(bot.section) === computer.section);
  const usesTeam = new Set(teams.flatMap((computer) => sharedBy(computer).map((bot) => bot.id)));
  const own = bots.filter((bot) => bot.cloudBackend !== "vps" && (bot.computer === "cloud" || (!usesTeam.has(bot.id) && input.machine(bot.id) !== undefined)));
  return [
    ...own.map((bot) => {
      const machine = input.machine(bot.id);
      return {
        id: bot.id, kind: "bot" as const, name: bot.name, botIds: [bot.id],
        ...(machine?.surface ? { surface: machine.surface } : {}),
        frameKey: machine?.boxId ?? bot.id,
        state: mapComputerState(machine, input.working(bot.id)),
      };
    }),
    ...teams.map((computer) => {
      const owner = teamComputerOwner(computer.id);
      return {
        id: owner, kind: "team" as const, name: computer.name, section: computer.section!, botIds: sharedBy(computer).map((bot) => bot.id),
        frameKey: input.machine(owner)?.boxId ?? owner,
        state: mapComputerState(input.machine(owner), input.working(owner)),
      };
    }),
  ];
}

export function parseHave(raw: string | null): Map<string, string> {
  const have = new Map<string, string>();
  for (const entry of (raw ?? "").split(",").slice(0, 500)) {
    const at = entry.lastIndexOf(":");
    if (at > 0) have.set(entry.slice(0, at), entry.slice(at + 1));
  }
  return have;
}

/** Map frames go to anyone without that version; a turn frame only to a caller with no frame yet, since the event stream carries the rest. */
export function frameForCaller(frame: NonNullable<ReturnType<ComputerFrames["frame"]>>, held: string | undefined): NonNullable<MapComputer["frame"]> {
  const send = held === undefined || (frame.source === "map" && held !== frame.version);
  return { version: frame.version, at: frame.at, mime: frame.mime, source: frame.source, ...(send ? { data: frame.data } : {}) };
}

/** The Local VM captures without a signal of its own, so a map capture that gives up stops waiting for it. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** A bot's own desktop on this machine: the same small frame the cloud computers send, capped for the map. */
async function captureLocalVmThumbnail(botId: string, signal: AbortSignal): Promise<{ data: string; mime: string }> {
  const frame = await abortable(containerComputerFrame(undefined, undefined, perBotLocalVmTarget(botId), MAP_FRAME_WIDTH), signal);
  return { data: frame.png, mime: `image/${frame.format}` };
}

async function captureThumbnail(cfg: AppConfig, boxId: string, signal: AbortSignal): Promise<{ data: string; mime: string }> {  const command = boat.panelShotCommand({ width: MAP_FRAME_WIDTH, quality: MAP_FRAME_QUALITY, framePath: MAP_FRAME_PATH });
  const out = await boat.runCommand(cfg, boxId, command, { timeoutMs: 20_000, signal });
  if (!/captured/.test(out.stdout)) throw new Error("screen capture failed on the cloud computer");
  const data = await boat.readFileBase64(cfg, boxId, MAP_FRAME_PATH, signal);
  if (!data) throw new Error("could not read the frame back from the cloud computer");
  return { data, mime: "image/jpeg" };
}

function workingFor(deps: Pick<ComputerFramesRouteDeps, "teamComputers" | "teamComputerInUse" | "botHasActiveTurn">) {
  return (owner: string) => {
    const team = deps.teamComputers.list().find((computer) => teamComputerOwner(computer.id) === owner);
    return team ? deps.teamComputerInUse(team) : deps.botHasActiveTurn(owner);
  };
}

/** The Team map's cloud computers and frames, listed and captured only while a map watches. */
export function createMapFrames(deps: ComputerFramesRouteDeps): ComputerFrames {
  const { cfg, computerControl } = deps;
  const working = workingFor(deps);
  return createComputerFrames({
    listMachines: async () => {
      const [inventory, own] = await Promise.all([
        boat.boatConfigured(cfg)
          ? boat.listManagedBoats(cfg, deps.managedBoatOwners(), { adoptLegacy: false }).catch(() => null)
          : Promise.resolve(null),
        deps.ownSurfaces().catch(() => []),
      ]);
      const boats = inventory?.available
        ? inventory.instances.flatMap((instance) => instance.ownerBotId && instance.state !== "removing"
          ? [{ owner: instance.ownerBotId, boxId: instance.boxId, state: boatHealth.notRespondingSince(instance.boxId) === null ? instance.state : "error" }] : [])
        : [];
      // Everything this computer runs for a bot: its own desktop, its browser, its phone.
      const surfaces = own.map(({ botId, key, surface }) => ({
        owner: botId, boxId: key, state: "running",
        // A desktop has no surface of its own: cloud and Local VM nodes keep the original card.
        ...(surface === "computer" ? {} : { surface }),
      }));
      return [...boats, ...surfaces];
    },
    capture: (machine, signal) => machine.boxId.startsWith("vm:")
      ? captureLocalVmThumbnail(machine.boxId.slice("vm:".length), signal)
      : machine.surface === undefined && machine.boxId.startsWith("box_")
        ? captureThumbnail(cfg, machine.boxId, signal)
        : deps.captureOwnSurface(machine.boxId, signal),
    turnFrame: (boxId) => {
      const turn = latestTurnFrame(`computer:box:${boxId}`);
      return turn ? { data: turn.frame.png, mime: turn.frame.mime, at: turn.at } : undefined;
    },
    working,
    held: (owner) => computerControl.snapshot(owner).held,
    paused: () => deps.computerProviderConfigTransitions.has("box"),
  });
}

/** GET /api/computers/frames?have=ID:VERSION,… → `{ configured, available, now, computers }`. Admin-only like every computer route. */
export function createComputerFramesRoutes(deps: ComputerFramesRouteDeps, cache: ComputerFrames = createMapFrames(deps)): RouteHandler {
  const { cfg, store, teamComputers } = deps;
  const working = workingFor(deps);
  return async ({ res, url, path, method, json }) => {
    if (method !== "GET" || path !== "/api/computers/frames") return PASS;
    res.setHeader("cache-control", "private, no-store");
    const configured = boat.boatConfigured(cfg);
    // A machine with no Boat at all still has its own desktop captured here, but only while a turn is working.
    if (configured || store.bots.some((bot) => deps.botHasActiveTurn(bot.id))) await cache.watch();
    const have = parseHave(url.searchParams.get("have"));
    const nodes = mapComputers({
      bots: store.bots, teamComputers: teamComputers.list(),
      // A Local VM needs no provider: its machine is listed from this computer either way.
      machine: (owner) => cache.machine(owner), working,
    });
    const computers: MapComputer[] = nodes.map(({ frameKey, ...computer }) => {
      const frame = cache.frame(frameKey);
      return frame ? { ...computer, frame: frameForCaller(frame, have.get(computer.id)) } : computer;
    });
    // The other two surfaces a bot works on, and its conversation, appear while that turn is running.
    for (const bot of store.bots) {
      if (bot.hidden || !deps.botHasActiveTurn(bot.id)) continue;
      for (const machine of cache.machinesOf(bot.id)) {
        if (machine.surface === undefined) continue;
        const frame = cache.frame(machine.boxId);
        computers.push({
          id: machine.boxId, kind: "bot", surface: machine.surface, name: bot.name, botIds: [bot.id],
          state: mapComputerState(machine, true),
          ...(frame ? { frame: frameForCaller(frame, have.get(machine.boxId)) } : {}),
        });
      }
      const mirror = deps.conversationMirror(bot.id);
      if (mirror) {
        computers.push({
          id: `talk:${bot.id}`, kind: "bot", surface: "conversation", name: bot.name, botIds: [bot.id],
          state: "working", mirror,
        });
      }
    }
    const payload: MapComputersPayload = {
      configured,
      available: cache.available(),
      now: Date.now(),
      computers,
    };
    return json(res, 200, payload);
  };
}
