import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject, type WheelEvent } from "react";
import { CalendarClock, Database, FolderOpen, Globe, Monitor, Smartphone, type LucideIcon } from "lucide-react";
import { readComputerPanelView, writeComputerPanelView, type ComputerPanelView, type PanelTab } from "@/lib/computer-panel-view";
import type { AndroidUsbDevicesStatus } from "./AndroidDevicePanel";
import type { LocaleKey } from "@/locales";

export const PANEL_TABS: Record<ComputerPanelView, { Icon: LucideIcon; label: LocaleKey; tour?: string }> = {
  computer: { Icon: Monitor, label: "computer.tab.computer" },
  routines: { Icon: CalendarClock, label: "computer.tab.routines" },
  android: { Icon: Smartphone, label: "computer.tab.android" },
  browser: { Icon: Globe, label: "computer.tab.browser", tour: "computer-browser" },
  data: { Icon: Database, label: "computer.tab.data", tour: "computer-data" },
  files: { Icon: FolderOpen, label: "computer.tab.files" },
};

export const TAB_PANEL_FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60";

const tabId = (view: PanelTab) => `computer-panel-tabs-tab-${view}`;
const panelId = (view: PanelTab) => `computer-panel-tabs-panel-${view}`;

export const panelTabProps = (view: PanelTab, selected: boolean) => ({
  id: tabId(view),
  role: "tab",
  "aria-selected": selected,
  "aria-controls": panelId(view),
  tabIndex: selected ? 0 : -1,
}) as const;

export const tabPanelProps = (view: PanelTab) => ({
  role: "tabpanel",
  id: panelId(view),
  "aria-labelledby": tabId(view),
  tabIndex: 0,
}) as const;

/** A plain mouse wheel only scrolls vertically: over a tab row too narrow for its tabs it scrolls the row
 * sideways. No preventDefault: React's wheel listeners are passive, and nothing behind the row scrolls. */
export function scrollTabsWithWheel(event: WheelEvent<HTMLElement>): void {
  const row = event.currentTarget;
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || row.scrollWidth <= row.clientWidth) return;
  row.scrollLeft += event.deltaY;
}

/** 将点击的 tab 居中；首尾受滚动边界限制时保持原位，不反向拖动整行。 */
export function centerTab(row: HTMLElement, tab: HTMLElement): void {
  const rowRect = row.getBoundingClientRect();
  const tabRect = tab.getBoundingClientRect();
  const maxScrollLeft = Math.max(0, row.scrollWidth - row.clientWidth);
  const centered = row.scrollLeft + tabRect.left - rowRect.left - (row.clientWidth - tabRect.width) / 2;
  const left = Math.max(0, Math.min(maxScrollLeft, centered));
  if (Math.abs(left - row.scrollLeft) <= 1) return;
  row.scrollTo({ left, behavior: "smooth" });
}

/** 一组横向 tab 的溢出状态与滚动操作：窄面板里给左右按钮用，宽面板里两个方向都为 false。 */
export interface TabScroll {
  ref: RefObject<HTMLDivElement | null>;
  canScrollLeft: boolean;
  canScrollRight: boolean;
  scrollByPage: (direction: -1 | 1) => void;
  /** 结构变化后重算（tab 增减时）。 */
  remeasure: () => void;
}

export function useTabScroll(): TabScroll {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ canScrollLeft: false, canScrollRight: false });
  const measure = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const canScrollLeft = element.scrollLeft > 1;
    const canScrollRight = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
    setEdges((current) => current.canScrollLeft === canScrollLeft && current.canScrollRight === canScrollRight
      ? current : { canScrollLeft, canScrollRight });
  }, []);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    // 面板可拖动改宽，窗口也可能变窄：两者都会改变是否溢出。
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      element.removeEventListener("scroll", measure);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure]);
  const scrollByPage = useCallback((direction: -1 | 1) => {
    const element = ref.current;
    if (!element) return;
    element.scrollBy({ left: direction * Math.max(120, element.clientWidth * 0.7), behavior: "smooth" });
  }, []);
  return { ref, ...edges, scrollByPage, remeasure: measure };
}

export function moveBetweenTabs(
  event: KeyboardEvent<HTMLElement>,
  tabs: readonly PanelTab[],
  select: (view: PanelTab) => void,
): void {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const at = Math.max(0, tabs.findIndex((view) => tabId(view) === (event.target as HTMLElement).id));
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  const next = event.key === "Home" ? tabs[0]
    : event.key === "End" ? tabs[tabs.length - 1]
    : step ? tabs[(at + step + tabs.length) % tabs.length]
    : undefined;
  if (!next) return;
  event.preventDefault();
  select(next);
  document.getElementById(tabId(next))?.focus();
}

export function useAndroidTabFallback(
  botId: string,
  status: AndroidUsbDevicesStatus,
  setView: (view: ComputerPanelView) => void,
  /** The phone list was read and is fine, yet this bot was assigned nothing: a clean answer, so the tab goes as it does
   *  on an unplug. A failed list proves nothing and leaves the stored view alone. */
  botHasNoPhone = false,
): void {
  // A failed or missing adb also reports no devices, so only a clean check proves the phone is gone.
  const confirmedGone = botHasNoPhone || (status.scanned && status.devices.length === 0
    && status.reasonCode !== "adb-unavailable" && status.reasonCode !== "adb-failed");
  useEffect(() => {
    // Read storage, not render state: a focus effect in the same commit may have stored a newer view.
    if (!confirmedGone || readComputerPanelView(botId) !== "android") return;
    setView("computer");
    writeComputerPanelView(botId, "computer");
  }, [botId, confirmedGone, setView]);
}
