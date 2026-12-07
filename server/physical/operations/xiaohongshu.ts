// Xiaohongshu — never verified against a real screen.
//
// The app was not installed on the phone this was written for, so treat every step below as a first draft: the run is
// UI-only, a dry run lists the pictures still to learn, and the first real run is the check.
//
// Title and body are two different fields, and a topic only counts after its suggestion is tapped — so the two stay
// apart and the suggestion is tapped rather than typing `#` and hoping.
import { defineOperation } from "./types.ts";

export const publishNote = defineOperation({
  id: "xiaohongshu.publish_note",
  title: "小红书发笔记",
  app: "xiaohongshu",
  tier: "content",
  args: {
    image: { type: "file", required: true, label: "图片" },
    title: { type: "string", required: true, maxLength: 20, label: "标题" },
    body: { type: "text", required: true, maxLength: 1_000, label: "正文" },
    topic: { type: "string", required: false, maxLength: 20, label: "话题" },
  },
  limits: { perHour: 3, perDay: 10, confirm: true },
  caveats: [
    "这台手机没有装 com.xingin.xhs，全部步骤都没在真机上验证过。",
    "尚未采集任何一个控件的图片，首次运行会被拦下并列出缺哪些。",
  ],
  steps: [
    { do: "push", file: "{{image}}", to: "/sdcard/DCIM/Camera" },
    { do: "rescan", path: "/sdcard/DCIM/Camera" },
    { do: "launch", activity: ".MainActivity", expect: { focusChanged: true, timeoutMs: 10_000 } },
    { do: "tap", at: "publish.plus" },
    { do: "tap", at: "publish.gallery" },
    { do: "tap", at: "publish.firstCell" },
    { do: "tap", at: "publish.next" },
    { do: "tap", at: "publish.title" },
    { do: "text", value: "{{title}}" },
    { do: "tap", at: "publish.body" },
    { do: "text", value: "{{body}}" },
    {
      do: "when",
      args: { topic: true },
      run: [
        { do: "text", value: "#{{topic}}" },
        { do: "tap", at: "publish.topicFirst" },
      ],
    },
    { do: "tap", at: "publish.submit" },
    { do: "waitFor", anchor: { package: "com.xingin.xhs" }, timeoutMs: 10_000 },
    { do: "expect", anchor: { focusChanged: true }, timeoutMs: 10_000 },
  ],
});

export const xiaohongshuOperations = [publishNote];
