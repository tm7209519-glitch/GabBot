// 回归：openaiCompat 实例还穿着出厂地址时，不能被当成「自带路由」，否则工作区的 key 不会注入，
// 面板只看到「No API key」。填了别的地址就该算自带路由，工作区的 key 不得越界。
import { describe, expect, it } from "vitest";

import { instanceOwnsRouting, type AppConfig } from "./config.ts";

const cfg = { openaiCompat: { key: "workspace-key", url: "https://ark.example.com/api/coding/v3" } } as unknown as AppConfig;
const shipped = "http://127.0.0.1:3065/v1";

describe("openaiCompat 实例的路由归属", () => {
  it("still wearing the shipped address is the workspace's channel", () => {
    const entry = { driver: "openai-compat", config: { url: shipped } };
    expect(instanceOwnsRouting(cfg, entry, { url: cfg.openaiCompat?.url, defaultUrl: shipped })).toBe(false);
  });

  it("a different address of its own takes its own key", () => {
    const entry = { driver: "openai-compat", config: { url: "https://openrouter.ai/api/v1" } };
    expect(instanceOwnsRouting(cfg, entry, { url: cfg.openaiCompat?.url, defaultUrl: shipped })).toBe(true);
  });

  it("a saved key of its own wins over the workspace's", () => {
    const entry = { driver: "openai-compat", config: { url: shipped, key: "instance-key" } };
    expect(instanceOwnsRouting(cfg, entry, { url: cfg.openaiCompat?.url, defaultUrl: shipped })).toBe(true);
  });
});
