# Automations: timers and presence

Server-side rules that switch devices without an app open:

- **Timers** — one-shot ("turn the porch light off in 30 min", "turn on at
  22:00") and weekly schedules (days of the week + a time).
- **Sun timers** — at dawn, sunrise, sunset or dusk (± up to 3 h) on chosen
  days, e.g. "at sunset, if someone is home → porch light on".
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
| When | `trigger_json` | `once {at}` · `weekly {time, days}` · `sun {event, offset_min, days}` · `arrive {who}` · `leave {who}` |
| Only if | `condition_json` | optional `window {from,to}`, `days`, `presence` (someone / nobody home) |
| Then | `actions_json` | `[{target: component \| integration_device \| command, state: on \| off}]` |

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

An action can also **run a saved command** ("weekdays at 9:00, if someone is
home → run Morning"): the command's devices are switched as if it were
tapped, so changing the command changes what the automation does. Its
`state` is ignored. ACs in a command do switch: the server rebuilds the unit's
whole IR state from what it last reported (`device_states`), as the app's
`readAcState` does. A member can only schedule a command whose every device
they control. A command deleted later makes the action do nothing.

## Sunrise and sunset

`event` is `dawn` · `sunrise` · `sunset` · `dusk`. Dawn and dusk are *civil*
twilight (the sun 6° below the horizon: still light enough to see outside).
A window edge in "Only if" can be a sun event too: `"sunset"`,
`"sunrise+30"`, `"dusk-15"`. The app's "After dark" is `sunset → sunrise`, so
"when anyone arrives, after dark → porch light on" follows the seasons.

- **Computed on the server**, no third-party API: the standard sunrise
  equation in `automations/sun.rs`, accurate to about a minute below the polar
  circles. It runs once per firing (to find the next one) and once per
  condition check, so there is nothing worth caching. Devices don't need the
  times: rules run on the server and send ordinary commands.
- **Location.** `automation_settings.latitude/longitude`, set with "Share
  location" (the device's location prompt; Android declares coarse + fine
  location, and from Android 12 the user can grant "Approximate"). The app
  rounds to one decimal (~10 km) and the server rounds again before storing.
  That costs under half a minute of accuracy. `PUT /automations/settings
  {location: null}` forgets it. Settings return `location` and `sun_today`
  (today's dawn/sunrise/sunset/dusk) for display.
- Rules using the sun can't be saved without a location. Removing the location
  unschedules sun timers (and sun windows stop matching) until it's shared
  again; changing it reschedules them, as a timezone change does.
- **Polar days.** A day with no such event (midnight sun, polar night, or
  white nights for dawn/dusk) is skipped: the timer moves to the next day it
  happens, up to a year ahead. In a window, an event that doesn't happen
  today is treated as already past or not coming, whichever fits: "after
  dark" (sunset → sunrise) holds all day in the polar night and never under
  the midnight sun.
- The sun times for a date are those of the solar day whose noon falls on
  that local date, so zones far from their longitude (Samoa, Kiribati) get
  the right day.
- Both edges of a sun window are placed using the sun times of the current
  local date. For a window that wraps midnight, one edge therefore comes from
  the neighbouring day's sun times, which differ by a minute or so at most.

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
- **Between sweeps** the scanner keeps listening: a phone joining the Wi-Fi
  announces itself with ARP (gratuitous ARP, then ARP for the gateway), and a
  host the last sweep didn't see is reported at once on the same
  `presence/scan` topic. A report only ever adds sightings, so a partial one
  can't make anyone leave. Arrive rules then run the moment the report lands
  (measured locally: the light command goes out ~15 ms after the report).
- **Leave:** a person counts as gone only after their phone has been missing for
  the **leaving delay** (default 10 min, 5–30 in the UI) *and* the scanner has
  reported within the last 4 minutes. If the scanner goes offline (or the home
  internet drops), presence freezes instead of the whole household "leaving".
- A phone that's already on the LAN when it's registered starts as home, so
  registering doesn't fire an arrival.

### Adding a phone, and keeping up with its address

- **This phone (app).** The app reads its own IPv4 on the Wi-Fi
  (`lan_local_ip`, a connected-but-unused UDP socket) and asks
  `POST /presence/locate {ip}` which MAC the scanners saw there in the last
  3 minutes. If none yet, the server asks the scanners to sweep now
  (`presence/now`, not retained, at most every 8 s per user) and the app polls
  for up to 30 s. Android and iOS don't give apps their MAC, and it's a
  per-network private one anyway, so the IP is the link.
- **Re-learning.** If the user keeps "keep it up to date from this phone" on,
  the app remembers which person it is and, whenever it opens or comes back to
  the foreground on a Wi-Fi, calls `POST /presence/people/{id}/this-phone {ip}`.
  If the MAC at that IP changed (rotation, forgotten network, reset), the
  person follows it, but only when it looks like this phone's new address: a
  private MAC no one else registered, the old one quiet for a few minutes, and
  the new one first seen after the phone was last seen. That keeps a phone on
  some other Wi-Fi that hands out the same IP range from taking over the TV's
  address at home.
- **Manual.** Under "Another phone, or type the address", every address seen in
  the last 30 minutes, flagging randomised ("private") ones as "likely a
  phone", or a typed MAC.

### Watcher status and firmware

`presence_scanners` keeps each scanner's last report; settings return it as
`scanners`. The People tab shows each picked watcher as *Watching* (reported in
the last 5 min), *Quiet* (reported before, not lately: offline?) or *Pending*
(never reported: firmware from before Wi-Fi watching). For a pending watcher the
app offers "Build & update" when it's picked (after 15 s, enough for current
firmware to answer) and when the first phone is added. Nothing is built or
installed until the user approves it.

### Limits

- **Private MAC addresses.** iOS 14+ and Android 10+ use a random MAC per Wi-Fi
  network. It is stable for that network, so it works. When it changes (iOS
  "Rotate Wi-Fi address", Android per-connection randomisation, reset network
  settings), a phone set up from the app re-learns it the next time the app is
  opened at home; one typed in by hand must be edited. Until then, arrivals
  for that phone are missed.
- **Sleeping phones.** Some phones (iPhones especially, in deep sleep) skip ARP
  replies for minutes. The leaving delay absorbs that; a phone dark for longer
  than the delay will produce a false "left" and then an "arrived". Raise the
  delay if that happens.
- **Arrival latency** is a second or two after the phone joins the Wi-Fi with
  current firmware (up to one sweep, ~1 min, with older firmware). Joining
  itself may happen only once the phone is near the house.
- **Subnets.** Only the scanner's own /24 is swept (a larger subnet is narrowed
  to the /24 the scanner is in). Guest networks and client isolation hide
  phones from the scanner.
- The scanner needs firmware built from this version; older devices ignore
  `presence/cfg` (and `presence/now`) and show as *Pending*.
