import type { WheelEvent } from "react";
import { describe, expect, it, vi } from "vitest";

import { centerTab, scrollTabsWithWheel } from "./computer-panel-tabs";

function wheel(row: { scrollWidth: number; clientWidth: number; scrollLeft: number }, deltaX: number, deltaY: number) {
  scrollTabsWithWheel({ currentTarget: row, deltaX, deltaY } as unknown as WheelEvent<HTMLElement>);
  return row.scrollLeft;
}

describe("the computer panel's tab row under a mouse wheel", () => {
  it("scrolls sideways when its tabs do not fit", () => {
    expect(wheel({ scrollWidth: 600, clientWidth: 300, scrollLeft: 0 }, 0, 40)).toBe(40);
    expect(wheel({ scrollWidth: 600, clientWidth: 300, scrollLeft: 100 }, 0, -40)).toBe(60);
  });

  it("leaves a row that fits, and a sideways gesture the browser already handles, alone", () => {
    expect(wheel({ scrollWidth: 300, clientWidth: 300, scrollLeft: 0 }, 0, 40)).toBe(0);
    expect(wheel({ scrollWidth: 600, clientWidth: 300, scrollLeft: 0 }, 50, 10)).toBe(0);
  });
});

describe("centering a clicked tab", () => {
  const row = (scrollLeft: number) => ({
    scrollLeft, clientWidth: 300, scrollWidth: 800,
    getBoundingClientRect: () => ({ left: 0 }) as DOMRect,
    scrollTo: vi.fn(),
  }) as unknown as HTMLElement;
  const tab = (left: number) => ({
    getBoundingClientRect: () => ({ left, width: 100 }) as DOMRect,
  }) as unknown as HTMLElement;

  it("centers a visible tab so repeated clicks can keep moving the row", () => {
    const element = row(100);
    centerTab(element, tab(260));
    expect(element.scrollTo).toHaveBeenCalledWith({ left: 260, behavior: "smooth" });
  });

  it("does not drag the first or last tab away from its scroll boundary", () => {
    const firstRow = row(0);
    centerTab(firstRow, tab(0));
    expect(firstRow.scrollTo).not.toHaveBeenCalled();

    const lastRow = row(500);
    centerTab(lastRow, tab(200));
    expect(lastRow.scrollTo).not.toHaveBeenCalled();
  });
});
