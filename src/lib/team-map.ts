import { t } from "./i18n";

export interface TeamMapBot {
  id: string;
  name: string;
  hidden?: boolean;
  section?: string;
  chiefOfStaff?: boolean;
  busy?: boolean;
  activity?: "working" | "waiting-on-you" | "idle" | "no-signal" | "dead" | "parked.computer";
}

export interface TeamMapSnapshot {
  collaborations: Array<{
    groupId: string;
    /** A private thread between two bots, or a room several of them share. */
    kind?: "dm" | "room";
    botIds: string[];
    lastAt: number;
    /** A room's newest speaker, so the map can show who is talking to whom. */
    speakerBotId?: string;
  }>;
  queued: Array<{ sourceBotId: string; targetBotId: string; reason?: string; threadId?: string; groupId?: string }>;
  running: Array<{ sourceBotId: string; targetBotId: string; threadId: string; groupId?: string }>;
}

export interface TeamMapSection<T extends TeamMapBot = TeamMapBot> {
  key: string;
  name: string;
  chiefs: T[];
  members: T[];
}

export type TeamMapEdge = {
  sourceBotId: string;
  targetBotId: string;
  state: "running" | "queued" | "connected";
  reason?: string;
  groupId?: string;
  threadId?: string;
  lastAt?: number;
};

export interface TeamMapStatus {
  label: string;
  tone: "success" | "warning" | "danger" | "idle";
  /** Set when the line names the site the bot's browser shows; clicking the line opens that browser. */
  browsing?: string;
}

export const EMPTY_TEAM_MAP_SNAPSHOT: TeamMapSnapshot = {
  collaborations: [],
  queued: [],
  running: [],
};

export function buildTeamMapSections<T extends TeamMapBot>(bots: T[], names: string[] = []): TeamMapSection<T>[] {
  const sections = new Map<string, T[]>();
  for (const bot of bots) {
    if (bot.hidden) continue;
    const key = bot.section?.trim() || "";
    sections.set(key, [...(sections.get(key) ?? []), bot]);
  }
  for (const name of names) {
    const key = name.trim();
    if (key && !sections.has(key)) sections.set(key, []);
  }
  return [...sections].map(([key, sectionBots]) => ({
    key,
    name: key || t("teamSettings.general"),
    chiefs: sectionBots.filter((bot) => bot.chiefOfStaff),
    members: sectionBots.filter((bot) => !bot.chiefOfStaff),
  }));
}

/** A collaboration as the pairs the map draws: a private thread is one pair, a room is its speaker and the rest. */
function collaborationPairs(collaboration: TeamMapSnapshot["collaborations"][number]): Array<[string, string]> {
  const [first, second] = collaboration.botIds;
  if (first === undefined || second === undefined) return [];
  if (collaboration.kind !== "room") return [[first, second]];
  const speaker = collaboration.speakerBotId ?? first;
  return collaboration.botIds.filter((botId) => botId !== speaker).slice(0, 6).map((botId) => [speaker, botId]);
}

export function buildTeamMapEdges(bots: TeamMapBot[], snapshot: TeamMapSnapshot): TeamMapEdge[] {
  const visible = new Set(bots.filter((bot) => !bot.hidden).map((bot) => bot.id));
  const edges = new Map<string, TeamMapEdge>();
  const key = (sourceBotId: string, targetBotId: string) => [sourceBotId, targetBotId].sort().join(":");
  for (const collaboration of snapshot.collaborations) {
    for (const [sourceBotId, targetBotId] of collaborationPairs(collaboration)) {
      if (!visible.has(sourceBotId) || !visible.has(targetBotId)) continue;
      edges.set(key(sourceBotId, targetBotId), {
        sourceBotId,
        targetBotId,
        state: "connected",
        groupId: collaboration.groupId,
        lastAt: collaboration.lastAt,
      });
    }
  }
  for (const delegation of snapshot.queued) {
    if (!visible.has(delegation.sourceBotId) || !visible.has(delegation.targetBotId)) continue;
    edges.set(key(delegation.sourceBotId, delegation.targetBotId), {
      sourceBotId: delegation.sourceBotId,
      targetBotId: delegation.targetBotId,
      state: "queued",
      reason: delegation.reason,
      groupId: delegation.groupId,
      threadId: delegation.threadId,
    });
  }
  for (const delegation of snapshot.running) {
    if (!visible.has(delegation.sourceBotId) || !visible.has(delegation.targetBotId)) continue;
    edges.set(key(delegation.sourceBotId, delegation.targetBotId), {
      sourceBotId: delegation.sourceBotId,
      targetBotId: delegation.targetBotId,
      state: "running",
      groupId: delegation.groupId,
      threadId: delegation.threadId,
    });
  }
  return [...edges.values()].sort((a, b) => {
    const priority = { running: 0, queued: 1, connected: 2 } as const;
    return priority[a.state] - priority[b.state] || (b.lastAt ?? 0) - (a.lastAt ?? 0);
  });
}

/** A conversation still draws for this long after its last message, and counts as live for the first part of it. */
export const TEAM_MAP_RECENT_MS = 10 * 60_000;
export const TEAM_MAP_LIVE_MS = 90_000;

export interface TeamMapLiveEdge {
  sourceBotId: string;
  targetBotId: string;
  /** A room's line leaves its speaker; a handoff leaves the bot that asked. A private thread has no direction. */
  directed: boolean;
  /** Still moving: the two are talking now, or a handoff is in flight. */
  live: boolean;
  groupId?: string;
}

/**
 * What the map draws between two bots now: a handoff in flight, a room's newest speaker to the bots it addressed, or a
 * private thread. Anything older than `TEAM_MAP_RECENT_MS` is left out, so a quiet map stays quiet.
 */
export function liveTeamEdges(bots: TeamMapBot[], snapshot: TeamMapSnapshot, now: number): TeamMapLiveEdge[] {
  const visible = new Set(bots.filter((bot) => !bot.hidden).map((bot) => bot.id));
  const edges = new Map<string, TeamMapLiveEdge>();
  const key = (sourceBotId: string, targetBotId: string) => [sourceBotId, targetBotId].sort().join(":");
  for (const collaboration of snapshot.collaborations) {
    const age = now - collaboration.lastAt;
    if (age > TEAM_MAP_RECENT_MS) continue;
    const room = collaboration.kind === "room";
    for (const [sourceBotId, targetBotId] of collaborationPairs(collaboration)) {
      if (!visible.has(sourceBotId) || !visible.has(targetBotId)) continue;
      edges.set(key(sourceBotId, targetBotId), {
        sourceBotId, targetBotId, directed: room, live: age <= TEAM_MAP_LIVE_MS, groupId: collaboration.groupId,
      });
    }
  }
  // A handoff is happening now, and it has a direction the person can read: it wins over the thread's own line.
  for (const delegation of snapshot.running) {
    if (!visible.has(delegation.sourceBotId) || !visible.has(delegation.targetBotId)) continue;
    edges.set(key(delegation.sourceBotId, delegation.targetBotId), {
      sourceBotId: delegation.sourceBotId, targetBotId: delegation.targetBotId,
      directed: true, live: true, groupId: delegation.groupId,
    });
  }
  return [...edges.values()].sort((a, b) => Number(b.live) - Number(a.live)
    || a.sourceBotId.localeCompare(b.sourceBotId) || a.targetBotId.localeCompare(b.targetBotId));
}

/** The card's one status line; a working bot whose browser shows `browsing` says so instead of plain "Working". */
export function teamMapStatus(bot: TeamMapBot, browsing?: string): TeamMapStatus {
  if (bot.activity === "waiting-on-you") return { label: t("canvas.status.waiting"), tone: "warning" };
  if (bot.activity === "dead" || bot.activity === "no-signal") return { label: t("canvas.status.noSignal"), tone: "danger" };
  if (bot.busy || bot.activity === "working") return browsing
    ? { label: t("canvas.browsing", { site: browsing }), tone: "success", browsing }
    : { label: t("canvas.status.working"), tone: "success" };
  return { label: t("canvas.status.ready"), tone: "idle" };
}

export function teamMapBotCount(count: number): string {
  return count === 1 ? t("canvas.botCountOne") : t("canvas.botCount", { count });
}
