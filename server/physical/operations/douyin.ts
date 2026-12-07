// Douyin, on any real phone.
//
// Publishing is watched closely, so this leans on what a phone can already do without navigation: a file pushed into
// the gallery (the same thing as saving a picture by hand), then the composer's own steps.
import { defineOperation } from "./types.ts";

/** One direct message to one person. Douyin registers no `text/plain` share target — only `image/*` and `video/*` — so
 *  there is no one-step route into a conversation and the UI is the only way. */
export const dm = defineOperation({
  id: "douyin.dm",
  title: "抖音私信",
  app: "douyin",
  tier: "social",
  args: {
    who: { type: "string", required: true, maxLength: 40, label: "对方" },
    text: { type: "text", required: true, maxLength: 500, label: "内容" },
  },
  limits: { perHour: 20, perDay: 80, confirm: false },
  caveats: ["尚未在真机上采集任何一个控件的图片，首次运行会被拦下并列出缺哪些。"],
  steps: [
    { do: "launch", activity: ".main.MainActivity", expect: { focusChanged: true, timeoutMs: 10_000 } },
    { do: "tap", at: "home.search" },
    { do: "text", value: "{{who}}" },
    { do: "waitFor", anchor: { text: "{{who}}" }, timeoutMs: 5_000 },
    { do: "tap", at: "search.firstUser" },
    { do: "expect", anchor: { focusChanged: true }, timeoutMs: 4_000 },
    { do: "tap", at: "profile.message" },
    { do: "waitFor", anchor: { focusChanged: true }, timeoutMs: 4_000 },
    { do: "tap", at: "chat.composer" },
    { do: "text", value: "{{text}}" },
    { do: "tap", at: "chat.send" },
    { do: "wait", ms: 600 },
    { do: "key", key: "back" },
    { do: "key", key: "back" },
  ],
});

/** One picture post from a file on this computer. The image goes into the gallery first, which is what a person who
 *  saved a picture would also have. */
export const publishImage = defineOperation({
  id: "douyin.publish_image",
  title: "抖音发图文",
  app: "douyin",
  tier: "content",
  args: {
    image: { type: "file", required: true, label: "图片" },
    caption: { type: "text", required: true, maxLength: 2_000, label: "文案" },
  },
  limits: { perHour: 3, perDay: 10, confirm: true },
  caveats: ["尚未在真机上采集任何一个控件的图片，首次运行会被拦下并列出缺哪些。"],
  steps: [
    { do: "push", file: "{{image}}", to: "/sdcard/DCIM/Camera" },
    { do: "rescan", path: "/sdcard/DCIM/Camera" },
    { do: "launch", activity: ".main.MainActivity", expect: { focusChanged: true, timeoutMs: 10_000 } },
    { do: "tap", at: "publish.plus" },
    { do: "tap", at: "publish.gallery" },
    { do: "tap", at: "publish.firstCell" },
    { do: "tap", at: "publish.next" },
    { do: "tap", at: "publish.caption" },
    { do: "text", value: "{{caption}}" },
    { do: "tap", at: "publish.submit" },
    { do: "waitFor", anchor: { package: "com.ss.android.ugc.aweme" }, timeoutMs: 10_000 },
    { do: "expect", anchor: { focusChanged: true }, timeoutMs: 10_000 },
  ],
});

export const douyinOperations = [dm, publishImage];
