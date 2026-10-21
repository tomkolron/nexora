# Startup states

Time-of-day states compiled into a device's firmware and applied at boot, before
Wi-Fi is attempted.

The problem: the power comes back at 21:00 and the lights stay off, because "on"
lives on a server the device cannot reach yet — or cannot reach at all, if it
was the router that died. Every other control path in Nexora (MQTT, the LAN
protocol, presence automations) needs a working network. This one does not.

## What the user sets

In a room, edit a **toggle**, **dimmer** or **RGB** component → *When it powers
on*:

- **Windows** — `18:00`–`23:00` → `ON`. Half-open `[from, to)` in local time.
  A window whose end is before its start wraps midnight (`22:00`–`06:00` is the
  night); `from == to` means all day. Checked in order, first match wins.
- **Otherwise** — the state used outside every window, and on a first-ever boot
  when the device has never known the time. Optional; with none set the output
  stays off, as it would on any cold boot.

AC and TV components are not offered: their state is a whole IR frame rather
than a value, and nothing about a power cut makes an air conditioner's last
setting recoverable. The firmware API accepts them (`addStartupRule` with an AC
JSON payload works), so a hand-edited sketch can do it.

## How the time is known without a network

An ESP32 has no battery-backed RTC. On a cold boot the clock reads 1970 and
there is no way to derive the real time locally. So the device **checkpoints the
wall clock to NVS every 10 minutes** while it is synced (`DeviceOptions::
clockPersistMs`), and restores that value at boot.

The restored clock is an estimate, and it is always behind — by up to one
checkpoint interval, plus however long the power was actually out:

| Boot situation | `ClockSource` | Accuracy |
|---|---|---|
| Software reset (OTA, `ESP.restart()`) | `Retained` | exact — the RTC never stopped |
| Power cut, checkpoint present | `Restored` | lags by ≤10 min + outage duration |
| First-ever boot, or NVS cleared | `None` | unknown — only the *Otherwise* state applies |
| After NTP | `Ntp` | exact |

A blink or a brownout lands within minutes of the truth, which is what this
feature is for. A four-hour outage does not: the device resumes believing it is
still the moment the power died and picks the rule for *that* time. It is wrong
in the same direction a human waking in a dark room is wrong, and it beats
sitting in the dark on purpose.

The error is not sticky. Within seconds of the network returning, NTP corrects
the clock and **the rules are evaluated a second time** — but only for
components the user has not touched since boot. Someone who reached for the app,
a LAN command or a physical button has expressed an intent more current than any
baked-in rule.

The chosen source is logged at boot:

```
[nexora] startup states: 21:14 local (clock restored)
[nexora] startup states: led = ON
[nexora] startup states: NTP says 23:47 local — re-evaluating
[nexora] startup states: led = OFF
```

## Timezone

Rules are local time, so the device needs the zone — as a **POSIX TZ string**
(`GMT0BST,M3.5.0/1,M10.5.0`), not an IANA name, because newlib on the ESP32 has
no tz database and the daylight-saving transition dates have to travel with it.

`posixTimezone()` in `shared/ui/src/lib/startup.ts` derives one from the
browser: it samples the UTC offset across the year and, if it changes,
binary-searches for the two transition instants and expresses each in the POSIX
`Mmonth.week.weekday/hour` form. The rules are read off the current year and
then applied by the device indefinitely — which is what a POSIX TZ string is,
and why a government moving its DST dates is a firmware rebuild. The editor
exposes the string for manual override.

Zone abbreviations fall back to `STD`/`DST` when the browser reports something
POSIX won't accept as a name (e.g. `GMT+5:30`). The name is decoration; only the
offset changes behaviour, and nothing on the device ever prints it.

## Where it lives

| Layer | File | Role |
|---|---|---|
| Storage | component `config` JSON, key `startup` | `{ tz, fallback, rules[] }` — the only free-form per-component store there is |
| App | `shared/ui/src/lib/startup.ts` | types, validation, POSIX TZ derivation |
| App | `shared/ui/src/components/StartupScheduleEditor.tsx` | the editor — shared, because there are **two** UIs |
| App | `app/` and `frontend/` `src/app/rooms/view/page.tsx` | both wire the editor into their add/edit modals |
| Backend | `backend/src/ota/web.rs` | passes `startup` through to codegen; promotes the first `tz` it finds to the top level |
| Backend | `backend/src/ota/sketch.rs` | emits the `clock` and `cst:<key>` managed regions |
| Firmware | `NexoraSchedule.{h,cpp}` | clock restore, rule evaluation, checkpointing |
| Firmware | `NexoraDevice.cpp` | `actuate()`, boot ordering, state persistence and republish |

Generated sketch:

```cpp
void setup() {
  // >>> nexora:managed id=clock
  dev.setTimezone("GMT0BST,M3.5.0/1,M10.5.0");
  // <<< nexora:managed id=clock
  // >>> nexora:managed id=cs:led
  dev.addToggle("led", 4, false);
  // <<< nexora:managed id=cs:led
  // >>> nexora:managed id=cst:led
  dev.addStartupRule("led", "18:00", "23:00", "ON");
  dev.setStartupFallback("led", "OFF");
  // <<< nexora:managed id=cst:led
  // >>> nexora:managed id=bringup
  dev.enableLan();
  dev.begin();
  // <<< nexora:managed id=bringup
}
```

A schedule gets its **own** region rather than joining `cs:<key>`. `cs:` is
user-editable and therefore preserved verbatim by *Sync components* — a schedule
living there could never reach an already-seeded sketch when the user changed a
window in the app. `cst:` is structural: regenerated wholesale, and dropped
entirely when the schedule is cleared or the component deleted.

This required one change to the merge engine: `sync()` used to retain any
managed region that was structural *or* still generated, which would have
stranded a `cst:` region forever. It now retains on "still generated" alone, and
structural-ness means only *how* a region is updated. The always-present
structural ids (`includes`, `identity`, `clock`, `bringup`) are emitted by
`generate_regions` unconditionally, so nothing else changes.

## Boot ordering

`NexoraDevice::begin()` configures pins and applies startup states **before**
resolving credentials. Two consequences worth knowing:

- A device with no credentials — never provisioned, or NVS cleared — drops into
  BLE provisioning mode, which never returns. It still lights up first. That is
  exactly the device that most needs to.
- States applied while the broker is unreachable are invisible to the app, so
  `republishStates()` re-asserts every component's last driven value on each
  MQTT connect.

## Restarts keep the last state

A restart that does not cut the power — an OTA update above all — must not
change what the outputs are doing. So every toggle, dimmer, RGB and AC value
the device drives (from the app, a LAN command, or a startup rule) is saved to
NVS (namespace `nexstate`, one JSON string for the whole device) about two
seconds after it last changed (`NEXORA_STATE_PERSIST_DELAY_MS`), so dragging a
dimmer is one flash write, not fifty. A write that would store what NVS already
holds is skipped; a failed write is logged and retried on the next change. OTA
flushes the pending save before it restarts into the new image, as do the other
deliberate restarts (`nvs_clear`, BLE re-provisioning). RGB and AC values are
stored normalised (`#rrggbb`, the five AC fields), so an entry's size is
bounded whatever the command payload carried.

"Nothing driven" is saved as `{}`, never as a missing key, so the two cases stay
apart: a missing key means a device that has never saved state (the first boot
after upgrading from firmware without this), and on that boot alone the
schedule applies as it used to.

At boot, `esp_reset_reason()` decides what happens:

| Reset | Examples | What the outputs do |
|---|---|---|
| **Warm** — the power never went away | OTA, `ESP.restart()`, crash, watchdog, reset pin | Return to the saved state, held against the schedule both at boot and at the NTP re-evaluation: a firmware update at 15:00 does not turn the lights off because a rule says `06:00`–`18:00` → `OFF`. A component with no saved value was never driven since the last cold boot, so it stays at its default — also held. |
| **Cold** — the power was cut | power-on, brownout | Unchanged: defaults, then the schedule. The saved state is overwritten with what that produced, so a later OTA does not resurrect the state from before the cut. |

Cold boots are deliberately left alone. Switching a heater or a pump back on,
unattended, hours after the mains failed is not something to do without the
user asking — and the startup schedule is how they ask. Brownout is cold for a
second reason: a relay switching on is a classic cause of one on a weak supply,
and restoring it would brown out again, forever.

The warm path has a crash-loop guard of its own. A flag in RTC no-init memory is
set just before restoring and cleared once the device has been up
`NEXORA_RESTORE_GUARD_MS` (15 s). If the next boot finds it still set and the
reset was not a deliberate `ESP.restart()`, the restored state may be what is
crashing the device, so that boot leaves the outputs at their defaults and the
device stays reachable over MQTT and OTA.

The restore happens with the pins, before Wi-Fi and before anything is
published, so the first state the app hears after an update is the restored one
— no flicker to "off" while the device comes back. It then republishes on MQTT
connect as before, which also overwrites any stale retained value.

That covers what the app sees, not what the relay does. Between the reset and
`begin()` the pads are back at their defaults, and a relay drops out within
milliseconds — about half a second of darkness on every update. So a deliberate
restart (`NexoraDevice::restart()`: OTA, the restart request, `nvs_clear`,
re-provisioning) latches each toggle pin with `gpio_hold_en` first and records
which in RTC no-init memory. Pad hold survives a software reset, so the relay
keeps its level through the reboot; `begin()` releases the pins only after the
restore and the schedule have set the output registers, normally to the same
level. Toggles only — a PWM pin held mid-cycle would freeze fully on or off, so
dimmers and RGB still dip. A crash or watchdog reset is not announced, so it
still has the gap.

Why on the device rather than the backend re-sending the state it has in
`device_states`: commands are not retained, the backend is not on the LAN path,
and a device restored from its own flash is right with the router down and with
the last LAN change the backend never saw. A rebuilt sketch that reuses a key
for a different component type ignores the saved value (`"ON"` means nothing to
a dimmer); a component removed from the sketch drops out of NVS on the next
save.

AC is restored to memory only — the state is republished, but no IR frame is
sent, because across a warm restart the unit kept its own state and re-sending
it would just beep. TVs have no state to restore.

## Limits

- `NEXORA_MAX_STARTUP_RULES` (24) rules per device, across all components.
- Rules are evaluated at boot and once after NTP. They are **not** a scheduler:
  nothing happens at 18:00 on a device that has been running since noon. Use a
  presence automation or a server-side rule for that.
- Flash wear: one NVS write per 10 minutes of uptime, ~52k/year — but only on
  devices that actually have rules. Every sketch calls `setTimezone()`, so the
  checkpoint is gated on the rule list being non-empty rather than on the
  schedule object existing.
