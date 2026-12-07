import { describe, expect, it } from "vitest";

import { findNode, nodeCenter, parseNodes } from "./nodes.ts";

const SCREEN = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <node index="0" text="" content-desc="返回" bounds="[0,80][120,200]" class="android.widget.ImageButton" />
  <node index="1" text="张三" content-desc="" bounds="[120,300][900,420]" class="android.widget.TextView" />
  <node index="2" text="在吗" content-desc="" bounds="[120,420][600,500]" class="android.widget.TextView" />
  <node index="3" text="3" content-desc="3条未读" bounds="[980,300][1060,360]" class="android.widget.TextView" />
  <node index="4" text="" content-desc="" bounds="[0,0][0,0]" class="android.widget.FrameLayout" />
</hierarchy>`;

describe("reading the screen tree", () => {
  it("keeps the nodes that say something, with their boxes", () => {
    const nodes = parseNodes(SCREEN);
    expect(nodes.map((node) => node.text || node.desc)).toEqual(["返回", "张三", "在吗", "3"]);
    expect(nodes[1]!.bounds).toEqual([120, 300, 900, 420]);
  });

  it("decodes entities uiautomator escapes", () => {
    const nodes = parseNodes('<node text="A &amp; B &lt;3" bounds="[0,0][10,10]" class="" />');
    expect(nodes[0]!.text).toBe("A & B <3");
  });

  it("finds a row by its whole text, by part of it, and by which match", () => {
    const nodes = parseNodes(SCREEN);
    expect(findNode(nodes, { text: "张三" })?.text).toBe("张三");
    expect(findNode(nodes, { text: "张", contains: true })?.text).toBe("张三");
    expect(findNode(nodes, { desc: "条未读", contains: true })?.desc).toBe("3条未读");
    expect(findNode(nodes, { text: "版本" })).toBeUndefined();
    expect(findNode(nodes, { text: "张", contains: true, index: 1 })).toBeUndefined();
  });

  it("gives the centre a finger can press, and nothing for a box with no area", () => {
    const nodes = parseNodes(SCREEN);
    expect(nodeCenter(nodes[1]!)).toEqual([510, 360]);
    // A node the dump gave no usable box cannot be pressed, even though it says something.
    expect(nodeCenter(parseNodes('<node text="x" bounds="[5,5][5,5]" class="" />')[0]!)).toBeUndefined();
  });
});
