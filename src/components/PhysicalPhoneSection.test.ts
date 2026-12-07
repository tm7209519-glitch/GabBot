// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PhysicalPhone } from "@/types/ogb";
import { PhysicalPhoneSection, type PhysicalPhonesStatus } from "./PhysicalPhoneSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/lib/page-visible", () => ({ usePageVisible: () => true }));
const mirrored = vi.hoisted(() => ({ props: [] as Array<{ serial: string; basePath?: string }> }));
vi.mock("./PhoneScreenPanel", () => ({
  PhoneScreenPanel: (props: { serial: string; basePath?: string }) => {
    mirrored.props.push(props);
    return null;
  },
}));

const PHONE: PhysicalPhone = { serial: "R58M12ABCDE", link: "usb", state: "device", model: "Pixel 8", android: "14" };

function status(patch: Partial<PhysicalPhonesStatus> = {}): PhysicalPhonesStatus {
  return { available: true, phones: [PHONE], scanned: true, refresh: () => {}, ...patch };
}

let root: Root | null = null;
let container: HTMLElement | null = null;

function open(view: PhysicalPhonesStatus, botId = "bot-7") {
  if (!root) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  act(() => root!.render(createElement(PhysicalPhoneSection, { botId, status: view })));
  return container!;
}

const buttons = (node: HTMLElement) => [...node.querySelectorAll<HTMLButtonElement>("button")];
const byText = (node: HTMLElement, text: string) => buttons(node).find((button) => button.textContent?.trim() === text);

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  container = null;
  mirrored.props = [];
  vi.unstubAllGlobals();
});

describe("PhysicalPhoneSection", () => {
  it("says no phone is connected, and offers nothing to press", () => {
    const node = open(status({ phones: [] }));
    expect(node.textContent).toContain("No real phone is connected");
    expect(byText(node, "Mirror")).toBeUndefined();
  });

  it("tells a missing adb apart from no phone, because the fix is different", () => {
    const node = open(status({ available: false, reasonCode: "adb-unavailable", phones: [] }));
    expect(node.textContent).toContain("Android platform tools are not available");
  });

  it("shows a phone adb already authorized, with its model and Android version", () => {
    const node = open(status());
    expect(node.textContent).toContain("Pixel 8");
    expect(node.textContent).toContain("Android 14");
    expect(byText(node, "Mirror")).toBeDefined();
  });

  it("mirrors through the real-phone lane after adopting the phone", async () => {
    const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const node = open(status());

    await act(async () => {
      byText(node, "Mirror")!.click();
      // Mirroring adopts the phone and then asks for its profile: two round trips before the stream mounts.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/physical-phones/connect");
    const sent = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(String(sent?.body))).toEqual({ serial: "R58M12ABCDE" });
    expect(mirrored.props.at(-1)).toEqual({ serial: "R58M12ABCDE", name: "Pixel 8", basePath: "/api/physical-phones" });
  });

  it("wants an address, both ports and six digits before it will pair", () => {
    const node = open(status());
    act(() => byText(node, "Pair over Wi-Fi")!.click());

    const inputs = [...node.querySelectorAll<HTMLInputElement>("input")];
    expect(inputs).toHaveLength(4);
    const pair = byText(node, "Pair and connect")!;
    expect(pair.disabled).toBe(true);

    act(() => {
      const set = (index: number, value: string) => {
        const field = inputs[index]!;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      };
      set(0, "192.168.1.23");
      set(1, "37123");
      set(2, "41234");
      set(3, "123456");
    });

    expect(byText(node, "Pair and connect")!.disabled).toBe(false);
  });

  it("binds the phone to this bot, and unbinds it again", async () => {
    const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const bound = open(status({ phones: [{ ...PHONE, boundBotIds: ["bot-7"] }] }));

    await act(async () => {
      byText(bound, "Stop using")!.click();
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/bots/bot-7/physical-phone");
    const sent = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(String(sent?.body))).toEqual({ serial: null });
  });

  it("still lets this bot use a phone another bot already uses", () => {
    // One phone drives several bots now; "another bot uses this phone" is no longer a refusal.
    const node = open(status({ phones: [{ ...PHONE, boundBotIds: ["bot-9"] }] }));
    expect(node.textContent).not.toContain("Another bot uses this phone");
    expect(byText(node, "Use for this bot")).not.toBeUndefined();
  });

  it("shows a flagged phone, and lets the person clear the flag", async () => {
    const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const node = open(status({ phones: [{ ...PHONE, suspended: true }] }));

    expect(node.textContent).toContain("Flagged: this phone takes no more input");
    await act(async () => {
      byText(node, "Clear flag")!.click();
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/physical-phones/R58M12ABCDE/suspend");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ suspended: false });
  });

  it("warns that a channel this new is not ready for a valuable account", () => {
    const node = open(status({ phones: [{ ...PHONE, firstUsedAt: new Date().toISOString() }] }));
    expect(node.textContent).toContain("New channel");
  });

  it("names a phone, so two of them are never both Pixel 8", async () => {
    const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const node = open(status());

    act(() => node.querySelector<HTMLButtonElement>('button[aria-label="Rename"]')!.click());
    const field = node.querySelector<HTMLInputElement>('input[placeholder="Name for this phone"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(field, "工作号");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      byText(node, "Save")!.click();
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/physical-phones/R58M12ABCDE/label");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ label: "工作号" });
  });
});
