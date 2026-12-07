export type ComputerPanelView = "computer" | "android" | "browser" | "routines" | "files" | "data";

/** 胡扯AI 定制：面板工具 tab 的 id（前缀 panel-tool: + 面板工具 id）。 */
export type PanelToolTabId = `panel-tool:${string}`;

/** ComputerPanel 的一个 tab：内置视图或一个面板工具。 */
export type PanelTab = ComputerPanelView | PanelToolTabId;

export function isPanelToolTab(view: PanelTab): view is PanelToolTabId {
  return view.startsWith("panel-tool:");
}

export function panelToolIdOf(view: PanelToolTabId): string {
  return view.slice("panel-tool:".length);
}

type PanelTabsContext = { advanced: boolean; androidConnected: boolean };

export function computerPanelTabs(
  { advanced, androidConnected }: PanelTabsContext,
  panelToolIds: readonly string[] = [],
): PanelTab[] {
  const android = androidConnected ? (["android"] as const) : [];
  const tools: PanelToolTabId[] = panelToolIds.map((id) => `panel-tool:${id}` as PanelToolTabId);
  // 胡扯AI 定制：面板工具 tab 排在「屏幕」前。
  return [...tools, ...(advanced
    ? ["computer", "routines", ...android, "browser", "data"]
    : ["computer", ...android, "browser", "data", "files"])] as PanelTab[];
}

export function resolveComputerPanelView(
  view: PanelTab,
  context: PanelTabsContext,
  panelToolIds: readonly string[] = [],
): PanelTab {
  return computerPanelTabs(context, panelToolIds).includes(view) ? view : "computer";
}

const STORAGE_PREFIX = "omb-computer-panel-view";

function storageKey(botId: string): string {
  return `${STORAGE_PREFIX}:${botId}`;
}

export function readComputerPanelView(
  botId: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): PanelTab {
  try {
    const value = storage.getItem(storageKey(botId));
    // Every tab a person can pick, "computer" (Screen) included: leaving it out made the bot's own screen the one tab
    // that was never restored, so coming back landed on whatever the automatic tab chose.
    if (value != null && (value === "computer" || value === "android" || value === "browser" || value === "routines" || value === "files" || value === "data" || value.startsWith("panel-tool:"))) return value as PanelTab;
  } catch {
  }
  return "computer";
}

export function writeComputerPanelView(
  botId: string,
  view: PanelTab,
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  try {
    storage.setItem(storageKey(botId), view);
  } catch {
  }
}

/** Whether this bot was left on a tab before: a bot that was never opened here has no preference to restore. */
export function hasStoredPanelView(botId: string, storage: Pick<Storage, "getItem"> = localStorage): boolean {
  try {
    return storage.getItem(storageKey(botId)) != null;
  } catch {
    return false;
  }
}