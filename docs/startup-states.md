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
| Firmware | `NexoraDevice.cpp` | `actuate()`, boot ordering, state republish |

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
  MQTT connect. This also fixes a pre-existing desync where a rebooted device
  came up with its pins off while the broker still held a retained `ON`.

An OTA reboot re-applies the rules, because it is a boot. A device updated at
15:00 with an `06:00`–`18:00` → `OFF` rule will go off.

## Limits

- `NEXORA_MAX_STARTUP_RULES` (24) rules per device, across all components.
- Rules are evaluated at boot and once after NTP. They are **not** a scheduler:
  nothing happens at 18:00 on a device that has been running since noon. Use a
  presence automation or a server-side rule for that.
- Flash wear: one NVS write per 10 minutes of uptime, ~52k/year — but only on
  devices that actually have rules. Every sketch calls `setTimezone()`, so the
  checkpoint is gated on the rule list being non-empty rather than on the
  schedule object existing.
