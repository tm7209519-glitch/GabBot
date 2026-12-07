import { describe, expect, it, vi } from "vitest";

import type { Bot } from "@/state/store";
import type { api } from "@/state/api";
import { panelToolModelFor } from "./model";

describe("panel tool model client", () => {
  it("uses the assigned bot and current conversation without accepting a model override", async () => {
    const client = vi.fn(async (_path: string, _init?: RequestInit & { timeoutMs?: number }) => ({ text: "done", model: { instanceId: "claude", model: "sonnet" } }));
    const bot = { id: "geo bot", threadId: "thread/current" } as Bot;
    const result = await panelToolModelFor(bot, "geo-flow", client as unknown as typeof api).generate({ prompt: "Audit", system: "JSON only" });
    expect(result.text).toBe("done");
    expect(client).toHaveBeenCalledWith("/api/bots/geo%20bot/panel-tools/geo-flow/model", expect.objectContaining({
      method: "POST", body: JSON.stringify({ prompt: "Audit", system: "JSON only", threadId: "thread/current" }), timeoutMs: 125_000,
    }));
    expect(JSON.parse(client.mock.calls[0]![1]!.body as string)).not.toHaveProperty("model");
  });
});
