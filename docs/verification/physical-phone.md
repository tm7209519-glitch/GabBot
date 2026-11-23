# The real phone beside a bot's own phone

The Android tab has two lanes: the per-bot ReDroid container every bot gets, and a real phone paired with this
computer. This recipe covers both halves of proving the real-phone lane — what a fixture can show without a phone, and
what only a phone can show.

## What a fixture proves

The routes, the registry and the boundary. No phone, no adb: `resolveAdbPath()` answers null in a fixture, and the
lane is supposed to say so rather than invent an empty list.

Start a fixture in one terminal (see [the verification README](README.md)):

```sh
node --experimental-strip-types scripts/control-omb.ts launch
```

Pass the printed URL explicitly from a second terminal:

```sh
BASE=http://127.0.0.1:PORT

# 1. adb is missing, and the answer says that rather than "no phones"
curl -s $BASE/api/physical-phones
# {"available":false,"reasonCode":"adb-unavailable","phones":[]}

# 2. a serial nobody paired is refused before any upgrade is attempted
curl -s -o /dev/null -w '%{http_code}\n' $BASE/api/physical-phones/NOSUCH/stream
# 404

# 3. a bot can be unbound even when it has no phone
curl -s -X POST -H 'content-type: application/json' -d '{"serial":null}' \
  $BASE/api/bots/scout/physical-phone
# {"ok":true}

# 4. the container lane is untouched
curl -s $BASE/api/android/status
# {"available":false,"reasonCode":"adb-unavailable","devices":[]}
```

Then in the panel: the bot's Android tab shows the real-phone section with its own empty state, and the container
section keeps its own.

A unit-test run covers the rest of the logic without a phone:

```sh
pnpm vitest run server/physical server/physical-phones.test.ts \
  server/routes/physical-phones.test.ts server/routes/physical-screen.test.ts \
  src/components/PhysicalPhoneSection.test.ts
```

## What only a phone proves

Run these before touching the panel. Any one of them failing means this phone cannot carry the lane, whatever the
software says.

```sh
adb devices -l
adb shell getprop ro.build.version.release        # 11 or newer, for wireless pairing
adb shell getprop ro.product.model
adb shell getevent -lp | grep -E 'ABS_MT_(PRESSURE|TOUCH_MAJOR)'
adb shell input tap 500 1000                      # SecurityException here = the phone refuses injection
adb shell screencap -p > /dev/null && echo ok
adb shell settings get global adb_enabled
```

`input tap` is the one that decides everything: without it the lane can mirror a screen but cannot touch it. On Xiaomi
and Redmi phones it needs **USB debugging (Security settings)**, which needs a signed-in account; on some builds a SIM
card as well.

The missing `ABS_MT_PRESSURE` is not fatal, but it rules out the pressure axis: the lane keeps working with the
choreographer's timing and no pressure envelope.

Then in the panel, in this order:

1. Plug the phone in and allow USB debugging. The section lists it with its model and Android version.
2. **Mirror** — the screen appears within three seconds; drag, tap and type.
3. Pull the cable. The row turns to "Not connected" without an error banner and without freezing.
4. **Pair over Wi-Fi**: on the phone, Developer options → Wireless debugging. Enter the address, the port it shows, the
   pairing port the dialog shows, and the six-digit code. `adb devices -l` afterwards lists `<ip>:<port>`.
5. Restart the app. The phone is still listed as remembered; **Connect** brings it back without pairing again.
6. **Use for this bot**, then give that bot a phone task. Its tools drive the real phone, not its container. The change
   applies from the bot's next task: the environment is injected when its tool server starts.
7. Unbind, and check the bot's own container still starts, mirrors and takes input.

## M0: fitting the phone's own rhythm

The choreographer's numbers are priors until this has run on the target phone. Thirty swipes and ten taps by a person,
on the screen the scenario will drive:

```sh
adb -s <SERIAL> shell getevent -lt /dev/input/eventN > human.log
node --experimental-strip-types scripts/calibrate-touch.ts human.log --model "<phone model>"
```

It writes `server/physical/profiles/kinematics.<slug>.json` and prints what it measured. Expect `reportHz`, `maxVel`,
the press distribution and the gap between taps; expect it to say, out loud, that Fitts' constants, the tap spread and
the dwell distribution are still priors — a touch log carries no control widths, no control centres and no scene
labels, and the file records that rather than pretending otherwise.

Only after this file exists is turning on `CHOREOGRAPHED_TOUCH` (in `server/routes/physical-screen.ts`) a measurement
rather than a guess.

## When the scrcpy server cannot be downloaded

The lane fetches `scrcpy-server-v5.0.1` from GitHub the first time a screen opens, and caches it under
`<data dir>/scrcpy/`. **Node's `fetch` does not use the system proxy**, so on a machine where GitHub is reachable only
through one, the download stalls until the 120-second timeout and the panel spins with no error worth reading.

Download it out of band and place it by hand — `ensureScrcpyServer` checks the cached file's SHA-256 first and skips the
download when it matches:

```sh
# 717383 bytes, SHA-256 764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536
curl -L -o scrcpy-server-v5.0.1 https://github.com/Genymobile/scrcpy/releases/download/v5.0.1/scrcpy-server-v5.0.1
mkdir -p ~/.openmausbot/scrcpy          # %USERPROFILE%\.openmausbot\scrcpy on Windows
cp scrcpy-server-v5.0.1 ~/.openmausbot/scrcpy/
```

A wrong file is refused with its own SHA in the message, so a bad copy cannot silently reach the phone.

## Evidence

Keep: the `adb devices -l` output, the eight commands' results, a screenshot of the panel with the phone listed and
mirrored, and — for anything that claims to be less detectable — the `getevent -lt` capture the thresholds were fitted
from:

```sh
adb -s <SERIAL> shell getevent -lt /dev/input/eventN > human.log       # a person, 30 swipes
adb -s <SERIAL> shell getevent -lt /dev/input/eventN > injected.log    # the lane, 30 swipes
```

## What this recipe does not prove

- Anything about the target app's own judgement. The observation loop (`server/physical/probe.ts`) needs a baseline
  from the same phone and the same screen before "2σ" means anything.
- The pressure axis being *seen* as human. `getevent` shows what the kernel received; only the target's behaviour says
  whether it mattered.
- Wireless pairing across a router that isolates clients, or a phone that sleeps its Wi-Fi. Pair again if the address
  stops answering.

## Cleanup

Interrupt the `launch` process with Ctrl-C. It stops the child it owns and removes only its temporary data directory.
A real phone is left as it was: the registry lives under the fixture's data directory, not the person's own.
