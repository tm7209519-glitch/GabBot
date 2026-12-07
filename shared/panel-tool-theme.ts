/** Wire messages and token snapshot for iframe panel tools to follow the host document's skin. */

export const PANEL_TOOL_THEME_READY = "openmausbot:panel-tool-theme-ready";
export const PANEL_TOOL_THEME_CHANGED = "openmausbot:panel-tool-theme";

export interface PanelToolTheme {
  skin: string;
  colorScheme: "light" | "dark";
  reducedMotion: boolean;
  /** Resolved host token values; missing tokens are omitted so the tool's bundled baseline stays in force. */
  variables: Record<string, string>;
}

const THEME_VARIABLES = [
  "--color-app", "--color-panel", "--color-card", "--color-menu",
  "--color-raised", "--color-raised-hover", "--color-inset", "--color-control",
  "--color-menu-hover", "--color-menu-active", "--color-hairline", "--color-edge",
  "--color-ink", "--color-ink-secondary", "--color-ink-tertiary",
  "--color-accent", "--color-accent-text", "--color-accent-ink",
  "--color-focus", "--color-success", "--color-warning", "--color-danger",
  "--color-success-ink", "--color-warning-ink", "--color-danger-ink",
  "--font-sans", "--font-mono", "--font-weight-normal", "--tracking-ui",
  "--radius-md", "--radius-lg", "--radius-xl",
] as const;

function hostColorScheme(root: Element | null): "light" | "dark" {
  if (!root || typeof getComputedStyle !== "function") return "dark";
  try {
    return getComputedStyle(root).getPropertyValue("color-scheme").includes("light") ? "light" : "dark";
  } catch { return "dark"; }
}

function hostReducedMotion(root: Element | null): boolean {
  if (root?.getAttribute("data-reduced-motion") === "true") return true;
  try { return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches; }
  catch { return false; }
}

export function panelToolThemeSnapshot(root: Element | null = typeof document === "undefined" ? null : document.documentElement): PanelToolTheme {
  const computed = root && typeof getComputedStyle === "function" ? getComputedStyle(root) : null;
  const variables: Record<string, string> = {};
  for (const name of THEME_VARIABLES) {
    const value = computed?.getPropertyValue(name).trim() ?? "";
    if (value) variables[name] = value;
  }
  return {
    skin: root?.getAttribute("data-skin") ?? "midnight",
    colorScheme: hostColorScheme(root),
    reducedMotion: hostReducedMotion(root),
    variables,
  };
}
