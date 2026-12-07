import type { PanelToolModelTextResult } from "../../shared/panel-tool-model";
import type { Bot } from "@/state/store";
import type { api } from "@/state/api";

export interface PanelToolModelRequest {
  prompt: string;
  system?: string;
  signal?: AbortSignal;
}

/** The assigned bot's effective model; callers cannot supply provider credentials or select another model. */
export interface PanelToolModel {
  generate(request: PanelToolModelRequest): Promise<PanelToolModelTextResult>;
}

export function panelToolModelFor(bot: Bot, toolId: string, client: typeof api): PanelToolModel {
  return {
    generate: async ({ prompt, system, signal }) => client<PanelToolModelTextResult>(
      `/api/bots/${encodeURIComponent(bot.id)}/panel-tools/${encodeURIComponent(toolId)}/model`,
      {
        method: "POST",
        body: JSON.stringify({ prompt, system, threadId: bot.threadId }),
        signal,
        timeoutMs: 125_000,
      },
    ),
  };
}
