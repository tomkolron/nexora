# Automations: timers and presence

Server-side rules that switch devices without an app open:

- **Timers** — one-shot ("turn the porch light off in 30 min", "turn on at
  22:00") and weekly schedules (days of the week + a time).
- **Presence rules** — "when Tom arrives home after 18:00 → porch light on",
  "when everyone has left → everything off", driven by phones joining and
  leaving the home Wi-Fi.

Every automation has its own on/off switch, and can be listed, edited, tested
("Test now") and deleted from the **Automations** page. Quick timers live on
the clock badge of each light on the Home screen.

## Model

One table, `automations`, holds both kinds. Each row is a sentence:

| Part | JSON column | Shape |
|---|---|---|
| When | `trigger_json` | `once {at}` · `weekly {time, days}` · `arrive {who}` · `leave {who}` |
| Only if | `condition_json` | optional `window {from,to}`, `days`, `presence` (someone / nobody home) |
| Then | `actions_json` | `[{target: component \| integration_device, state: on \| off}]` |

`who` is `anyone`, `everyone` (first person to arrive at an empty home / last to
leave), or a specific `person`. Days are 0 = Monday … 6 = Sunday. Times are
`HH:MM` in the user's IANA timezone (`automation_settings.timezone`, NULL until
set). It follows the user's device: whenever a screen loads the settings —
the Automations page or a light's timer sheet, and again when the app regains
focus — a zone that differs from the device's is replaced with the device's,
which reschedules every timer. Windows are
half-open `[from, to)`, wrap midnight when `to < from`, and a window that wraps
belongs to the day it started on — the same rules as
[startup states](startup-states.md).

The shared types and plain-language descriptions are in
`shared/ui/src/lib/automations.ts`; the Rust side is `backend/src/automations/`.

## Running timers

`automations::engine` ticks every 10 s. Due rows (`next_fire_at <= now`) are
**claimed** with a compare-and-set on `next_fire_at` (or a conditional delete
for one-shots) before anything is sent, so a timer fires once even if two
backend processes overlap during a rolling deploy or a tick runs long.

- Recurring timers compute their next slot in the user's timezone. A time that
  doesn't exist on a DST spring-forward night slides forward by the gap; a time
  that happens twice in autumn fires on the first occurrence only.
- `next_fire_at` lives in the database, so timers survive restarts. A timer
  found more than **10 minutes** late (the backend was down) is skipped, not run
  late — nobody wants the porch light at 23:40 for an 18:00 rule. Recurring
  timers move to their next slot; one-shots are removed. The exception is a
  one-shot's **"turn off"** actions, which still run up to 12 h late (switching
  off late is the safe direction; a lost "off in 30 min" would otherwise leave
  the light on all night). Its "turn on" actions are dropped.
- A one-shot saved just after its moment passed (up to a minute; the app
  computes the time when you press Save) runs on the next tick.
- One-shot timers delete themselves once they've run (or been skipped).
- Changing the timezone reschedules every weekly timer.

Actions go through the same paths a tap does: an MQTT command for ESP32
components (`toggle` → `ON`/`OFF`, `dimmer` → `100`/`0`, `tv` → `power_cmd`),
the integration sidecar for integration lights and switches. AC is not offered:
its command is a whole IR state the server doesn't track.

## Presence

### Why the scan runs on an ESP32

The backend runs in the cloud and can't see the home network, and the app isn't
always open (and a phone can't reliably watch for *other* phones). The one thing
that is always on the LAN is a Nexora device. So the user picks one or more
devices as the **Wi-Fi watcher** (People tab → Wi-Fi watcher). The backend
publishes a retained `home/{uid}/devices/{did}/presence/cfg` = `60`; the device
(`firmware/.../NexoraPresence.{h,cpp}`) then ARP-sweeps its /24 every minute and
reports who answered on `presence/scan`:

```json
{"hosts":[["aa:bb:cc:dd:ee:ff","192.168.1.23"], …]}
```

ARP instead of ping: phones drop ICMP freely, but any host that wants IPv4 on
the LAN must answer ARP, and the access point buffers the broadcast for a
dozing phone until its next beacon wake-up. Only ARP packets *received during
the sweep* count — the device hooks the Wi-Fi netif's input and records each
ARP sender — never lwIP's ARP cache, which keeps an entry for up to 5 minutes
after a host has gone and would delay departures. Requests go out 16 at a time
every 200 ms with 1.5 s for late replies, so a /24 takes about 5 s. Large results are split over several messages to fit the 1 KB MQTT
buffer. An empty `presence/cfg` stops the scan. Any other LAN machine with the
user's MQTT credentials can publish the same message format (a router script,
say) — the backend doesn't care what the reporter is.

### Arriving and leaving

- **Arrive:** one sighting of a registered MAC flips its person to home. The
  flip is a compare-and-set, so concurrent processes report it once.
- **Leave:** a person counts as gone only after their phone has been missing for
  the **leaving delay** (default 10 min, 5–30 in the UI) *and* the scanner has
  reported within the last 4 minutes. If the scanner goes offline (or the home
  internet drops), presence freezes instead of the whole household "leaving".
- A phone that's already on the LAN when it's registered starts as home, so
  registering doesn't fire an arrival.

The People tab also lists every address a scanner saw in the last 30 minutes,
flagging randomised ("private") ones as "likely a phone", so users can pick
rather than type a MAC.

### Limits

- **Private MAC addresses.** iOS 14+ and Android 10+ use a random MAC per Wi-Fi
  network. It is stable for that network, so it works — the user must register
  the address shown *for the home network* (iPhone: Settings → Wi-Fi → ⓘ →
  Wi-Fi Address; Android: network details → Device MAC). Turning on iOS
  "Rotate Wi-Fi address" / Android "randomise per connection", or resetting
  network settings, changes it and the phone must be registered again.
- **Sleeping phones.** Some phones (iPhones especially, in deep sleep) skip ARP
  replies for minutes. The leaving delay absorbs that; a phone dark for longer
  than the delay will produce a false "left" and then an "arrived". Raise the
  delay if that happens.
- **Arrival latency** is up to one sweep (~1–1.5 min) after the phone joins the
  Wi-Fi, which itself may happen only once the phone is near the house.
- **Subnets.** Only the scanner's own /24 is swept (a larger subnet is narrowed
  to the /24 the scanner is in). Guest networks and client isolation hide
  phones from the scanner.
- The scanner needs firmware built from this version; older devices ignore
  `presence/cfg`.
