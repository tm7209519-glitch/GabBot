---
name: phone-flow-author
description: "Add or repair one fixed phone operation (a Unit Operation / phone_flow) for the person's real phone: WeChat, Douyin, Xiaohongshu, Kuaishou. Use when they ask to add, create, or change a phone operation such as sending a message, adding a friend, commenting, posting, or DMing, or when an existing operation stops working because a screen moved."
---

# Adding or repairing one phone operation

A phone operation is one list of steps the phone replays in a few seconds with no screenshots and no model in the
loop. It is **code**: `server/physical/operations/<app>.ts`. There is no form, no draft, no recording mode — you read
that file, change it, and run it.

## What you have

- `phone_flow {action:"list"}` — every operation this build defines, with its id, app and arguments.
- `phone_flow {action:"run", id, args}` — runs one on the attached phone and reports every step.
- The source: `server/physical/operations/{wechat,douyin,xiaohongshu}.ts` and `types.ts`. **Read the file before
  changing a step**; the comments there record what the app actually did when asked.
- `scripts/flows-locate.ts` — prints, per control, whether its picture is on the screen in front of the phone right now,
  and where. This is the answer to "why did it stop": `not on this screen` means the picture no longer matches.
- `scripts/flows-crop.ts` — takes a new picture for one control: `--point <name> --x <px> --y <px> [--half n]
  --expect <activity suffix>`. It refuses when the phone is not on the named screen, and refuses a picture that matches
  two places.

## The loop

1. **Read what exists.** `phone_flow {action:"list"}`. If an operation already does this, change it instead of adding a
   second one under a different name.
2. **Say the plan in one line, in the person's words**: app, entry point, and the arguments (who / what / text). Ask at
   most one question, and only when the answer changes the steps.
3. **Start from what the phone can already do.** An `ACTION_SEND` intent skips the navigation a person would perform by
   hand; check for one before writing taps.
4. **Find each control's picture on the phone that will replay it.** Screenshot with the mirror or `adb`, read the
   control's pixel, then `scripts/flows-crop.ts`. The name is what the flow will say later; keep it short and reused:
   `home.search`, `chat.composer`, `chat.send`.
   - **A control whose picture contains data cannot be its own picture.** A contact row carries the contact's name, so
     searching for a different person matches nothing. Anchor on the section title above it and write the distance
     between them as `offset: [0, 122]`.
5. **Write the steps.** Add the operation to the app's file with `defineOperation`. A wrong field fails at import with
   its own name, so a typo never reaches the phone.
6. **Text is one call, never key by key.** One `text` step with the whole string, and `focus: <control>` so the engine
   presses the field and clears what an earlier run left in it.
   - **Never** tap keyboard keys, never type pinyin, never let an IME compose a word on screen.
   - `clear` defaults to on: a composer that keeps an abandoned draft sends three attempts' worth of text as one message.
7. **Close the run with an assertion.** The last step is `expect` on the screen the operation is supposed to end on. A
   flow that ends with a tap proves nothing about whether the tap landed.
8. **Dry run, then one real run.** `phone_flow {action:"run", id, args, dryRun:true}` checks every picture without
   pressing anything; then run it once for real and read the report.

## When a run stops

The report names the step and the reason. `"<name>" is not on this screen` means the picture moved; everything else is
a screen or an app behaviour.

1. `scripts/flows-locate.ts --flow <id> --serial <serial>` on the same screen tells you which controls are still
   recognisable.
2. If one is missing: take a new picture with `scripts/flows-crop.ts` on that screen, then re-run.
3. If the screen itself is different from what the steps assume (a new banner, a different entry point), change the
   steps and say what you changed and why.

## Rules that keep this safe

- **No guessing.** Never write a coordinate you did not see on a real screen.
- **No payment, no wallet, no red packets, no codes.** Those stay manual; say so and stop.
- **Irreversible steps need a yes.** Publishing a post, sending a friend request, messaging a group: ask before the
  final tap unless the person already told you to do it now.
- **One operation per request.** Two in one go produce a file nobody can repair.
- **A behaviour belongs in a comment, with what was measured.** "Its composer ignores the clipboard" is worth writing
  down; "this is the send button" is not — the picture says that.
- If `phone_flow` is missing, the engine is not enabled on this computer: say that in one sentence and offer the
  step-by-step alternative.
