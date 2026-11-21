import { describe, expect, it } from "vitest";

import { operatingBrowser, operatingPhone, turnToolNames } from "./surface-tools.ts";

const call = (name: string) => ({ role: "bot", tool: { name } });

describe("the surfaces a turn works on", () => {
  it("counts a browser action, not a status check or a restart", () => {
    expect(operatingBrowser(["browser_agent_browser_open"])).toBe(true);
    expect(operatingBrowser(["browser_agent_browser_screenshot"])).toBe(true);
    expect(operatingBrowser(["browser_agent_browser_status", "restart_browser"])).toBe(false);
    expect(operatingBrowser(["browser_agent_browser_tools_profiles"])).toBe(false);
    expect(operatingBrowser(["computer_launch_app"])).toBe(false);
  });

  it("counts a phone action, not asking whether a phone exists", () => {
    expect(operatingPhone(["android_tap_text"])).toBe(true);
    expect(operatingPhone(["phone_open_app"])).toBe(true);
    expect(operatingPhone(["android_status"])).toBe(false);
    expect(operatingPhone(["android_list_apps"])).toBe(false);
  });

  it("reads only the tools of the turn in progress", () => {
    const messages = [
      { role: "user" },
      call("browser_agent_browser_open"),
      { role: "bot" },
      { role: "user" },
      call("computer_launch_app"),
    ];
    expect(turnToolNames(messages)).toEqual(["computer_launch_app"]);
    expect(operatingBrowser(turnToolNames(messages))).toBe(false);
  });

  it("reads the whole thread when the person has not spoken yet", () => {
    expect(turnToolNames([call("android_screenshot")])).toEqual(["android_screenshot"]);
  });
});
