// How much of a hurry this operation is allowed to be in.
//
// A published post is watched; a batch of messages is reported. The numbers are per operation and per hour, counted in
// memory for this server run, and they are the only thing standing between "one tap" and "a hundred taps a minute" —
// so the engine asks before it plays anything, and the answer is a reason the panel can show.
import type { FlowTier } from "../../../shared/phone-flows.ts";
import type { FlowLimits } from "./schema.ts";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** What a tier allows when a flow does not say: publishing is rare, messaging is not. */
export const TIER_DEFAULTS: Record<FlowTier, { perHour: number; perDay: number; confirm: boolean }> = {
  content: { perHour: 3, perDay: 10, confirm: false },
  social: { perHour: 20, perDay: 80, confirm: false },
  tx: { perHour: 0, perDay: 0, confirm: true },
};

export type PolicyDecision =
  | { ok: true }
  | { ok: false; reason: "rate-limited" | "tx-blocked"; message: string };

/** A channel younger than this is not ready for valuable accounts, so it moves at half the speed. */
export const CHANNEL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1_000;

export type PolicyContext = {
  /** How long this phone+account has been driving on this computer, when that is known. */
  channelAgeMs?: number;
};

export function createPolicy({ now = Date.now }: { now?: () => number } = {}) {
  const played = new Map<string, number[]>();

  const windowCount = (key: string, span: number, at: number): number => {
    const times = (played.get(key) ?? []).filter((time) => at - time < span);
    played.set(key, times);
    return times.length;
  };

  return {
    /** `key` is the flow id plus whoever it belongs to, so two bots do not share one quota. */
    check(key: string, tier: FlowTier, limits?: FlowLimits, context: PolicyContext = {}): PolicyDecision {
      if (tier === "tx") return { ok: false, reason: "tx-blocked", message: "Transactions are never scripted" };
      const allowed = { ...TIER_DEFAULTS[tier], ...limits };
      // A phone this computer started driving days ago is still on probation: half the allowance, and the panel says so.
      const probation = context.channelAgeMs !== undefined && context.channelAgeMs < CHANNEL_COOLDOWN_MS;
      if (probation) {
        allowed.perHour = Math.max(1, Math.floor(allowed.perHour / 2));
        allowed.perDay = Math.max(1, Math.floor(allowed.perDay / 2));
      }
      const at = now();
      const hour = windowCount(key, HOUR_MS, at);
      if (hour >= allowed.perHour) {
        return {
          ok: false,
          reason: "rate-limited",
          message: probation ? `新通道冷却中：每小时 ${allowed.perHour} 次` : `已到上限：每小时 ${allowed.perHour} 次`,
        };
      }
      const day = windowCount(key, DAY_MS, at);
      if (day >= allowed.perDay) {
        return { ok: false, reason: "rate-limited", message: `已到上限：每天 ${allowed.perDay} 次` };
      }
      return { ok: true };
    },
    /** One replay, counted when it starts: a failed run still touched the phone. */
    record(key: string): void {
      const times = played.get(key) ?? [];
      times.push(now());
      played.set(key, times);
    },
    remaining(key: string, tier: FlowTier, limits?: FlowLimits): { hour: number; day: number } {
      const allowed = { ...TIER_DEFAULTS[tier], ...limits };
      const at = now();
      return {
        hour: Math.max(0, allowed.perHour - windowCount(key, HOUR_MS, at)),
        day: Math.max(0, allowed.perDay - windowCount(key, DAY_MS, at)),
      };
    },
  };
}

export type Policy = ReturnType<typeof createPolicy>;
