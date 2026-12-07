// WeChat, on any real phone.
//
// Every comment here records something the phone did when asked, because each of these behaviours cost a run to find:
// WeChat draws its screens instead of exposing a view tree, so a control is a picture rather than a resource id; its
// search box takes text only from an input method that is up and attached; its composer ignores a clipboard paste; and
// a chat opened from search results returns to the search page on back.
//
// Verified on com.tencent.mm 8.0.80, 1080x2400 @420dpi.
import { defineOperation } from "./types.ts";

/** What arrived, without opening anything: `dumpsys notification` costs a few hundred milliseconds and never touches
 *  the screen, so this is the only operation that runs while the person is using the phone. WeChat clears a
 *  notification once its chat is open, so an empty answer means "nothing new". */
export const readUnread = defineOperation({
  id: "wechat.read_unread",
  title: "微信读未读",
  app: "wechat",
  tier: "social",
  limits: { perHour: 60, perDay: 400 },
  steps: [{ do: "notifications", package: "com.tencent.mm", limit: 20 }],
});

/**
 * One message to one person, in one call.
 *
 * The contact row cannot be its own picture: the name in it changes with who was searched for. The section title above
 * it is the same picture for every search, so the row is the title plus the distance between them on this panel.
 */
export const sendMessage = defineOperation({
  id: "wechat.send_message",
  title: "微信发消息",
  app: "wechat",
  tier: "social",
  args: {
    to: { type: "string", required: true, maxLength: 40, label: "联系人" },
    text: { type: "text", required: true, maxLength: 1_000, label: "正文" },
  },
  limits: { perHour: 20, perDay: 80, confirm: false },
  result: { sent: "boolean" },
  caveats: [
    "对方开启了好友验证时，消息会显示红色感叹号：流程执行成功，只是微信拒绝送达。",
  ],
  steps: [
    { do: "launch", activity: ".ui.LauncherUI", reset: true, expect: { focus: "LauncherUI", timeoutMs: 6_000 } },
    { do: "tap", at: "home.search" },
    { do: "expect", anchor: { focus: "FTSMainUI", timeoutMs: 6_000 } },
    // The name is typed by the phone's own input method, which takes any UTF-8 — but only while its keyboard is up and
    // pointed at the field, so the engine presses the field first and clears whatever an earlier run left in it.
    { do: "text", value: "{{to}}", focus: "search.box" },
    { do: "wait", ms: 900 },
    // Pressing the box again is what a person does when the suggestions look frozen: it brings the keyboard back so the
    // rows below become a real, pressable result list instead of the search history.
    { do: "tap", at: "search.box" },
    { do: "wait", ms: 1_200 },
    // The first result row is found from the box, not from a section title: WeChat puts a recent contact under
    // 「最常使用」 and an unfamilliar one under 「联系人」, so any title-based picture matches only one of the two. The
    // magnifier in the box is the same picture in both states and in every result layout, and the row sits a fixed
    // distance below it while the keyboard is up — which the press above guarantees.
    {
      do: "tap",
      at: "search.box",
      offset: [59, 274],
      confirm: { focus: "ChattingUI", timeoutMs: 2_500 },
      sweep: 6,
      sweepPx: 16,
    },
    { do: "tap", at: "chat.composer" },
    { do: "wait", ms: 900 },
    // The composer keeps whatever a run that stopped halfway left in it, so the body starts from an empty field.
    { do: "text", value: "{{text}}", focus: "chat.composer" },
    { do: "wait", ms: 900 },
    // The send button sits where the plus button was, and the strip the phone's input method draws over that row
    // swallows presses: it is pressed a little above its middle, where the green is never covered.
    { do: "tap", at: "chat.send", offset: [0, -26], confirm: { focus: "ChattingUI", timeoutMs: 3_000 } },
    // The operation ends in the conversation: a chat opened from search returns to the search page on back, so walking
    // back to the chat list would land on the search page and prove nothing.
    { do: "expect", anchor: { focus: "ChattingUI", timeoutMs: 4_000 } },
  ],
});

/** One moment, from the share sheet: WeChat registers `ACTION_SEND` for `text/plain`, and `.ui.tools.ShareToTimeLineUI`
 *  is the moment composer, so this starts one step in instead of walking 发现 → 朋友圈 → 相机. */
export const postMoment = defineOperation({
  id: "wechat.post_moment",
  title: "微信发朋友圈",
  app: "wechat",
  tier: "content",
  args: {
    text: { type: "text", required: true, maxLength: 1_000, label: "正文" },
  },
  limits: { perHour: 3, perDay: 10, confirm: true },
  caveats: ["`moment.composer` 与 `moment.publish` 尚未在这台手机上采集图片，首次运行会被拦下。"],
  steps: [
    {
      do: "launch",
      intent: { action: "android.intent.action.SEND", type: "text/plain", text: "{{text}}" },
      expect: { focusChanged: true, timeoutMs: 8_000 },
    },
    { do: "tap", at: "moment.composer" },
    { do: "text", value: "{{text}}" },
    { do: "tap", at: "moment.publish" },
    { do: "waitFor", anchor: { package: "com.tencent.mm" }, timeoutMs: 8_000 },
    { do: "expect", anchor: { focusChanged: true }, timeoutMs: 8_000 },
  ],
});

export const wechatOperations = [readUnread, sendMessage, postMoment];
