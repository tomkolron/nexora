# fake-probe-node

Stands in for an ESP32 running `NexoraProbe`, so presence detection can be
tested without hardware.

It speaks the wire protocol in `shared/nexora-types/src/presence.rs` exactly:
it subscribes to every probe command addressed to any of your devices and
answers on that device's reply topic, chunking sweep results the same way the
firmware does. The ARP work is genuine — the Mac sits on the same LAN as the
phone, so the property the whole design rests on (a sleeping phone answers ARP
from its WiFi chipset while ignoring everything else) is what gets exercised.

**What this does not test:** the lwIP code in `NexoraProbe.cpp` — the flush,
the `tcpip_callback` marshalling, the chunked cache walk. Those still need a
board. What it does test is everything above the node: correlation by `req_id`,
the state machine, the debounce, the gates, and the device commands.

## Run it

```sh
set -a; . ./.env.development; set +a
cd scripts/fake-probe-node
go build -o fake-probe-node .
sudo -E ./fake-probe-node -uid <your-user-id> -v
```

Build first, then elevate — `sudo go run` writes the Go build cache as root and
leaves your later builds failing on permissions.

## What you see

Every probe prints a line, so a quiet terminal means the backend stopped
asking rather than the node sitting on an answer — and if nothing arrives for
90 seconds it says so. Changes in reachability, and the backend's own verdict,
are called out:

```
22:07:04  found       192.168.1.55 is 5e:54:f3:c2:a4:42

  ══ DEVICE FOUND ══
     192.168.1.55 answered from 5e:54:f3:c2:a4:42

22:07:34  found       192.168.1.55 is 5e:54:f3:c2:a4:42
22:08:04  no answer   192.168.1.55

  ══ DEVICE DISCONNECTED ══
     192.168.1.55 stopped answering — the backend now starts its countdown

22:13:07  no answer   192.168.1.55

  ══ BACKEND SAYS: AWAY ══
     the leaving action has run, if one is configured
```

The last banner comes from `home/<uid>/presence/<subject>/state`, so both
halves of the chain are visible in one place: what the node saw, and what the
state machine made of it. Note the gap between the address going quiet and the
verdict — that is the debounce doing its job, not a hang.

A sweep prints the hosts it found, ordered numerically, marking the randomized
addresses that modern phones use:

```
22:08:37  sweep       found 8 host(s)
           192.168.1.1      58:fc:20:80:a7:ef
           192.168.1.18     92:1d:be:9e:3a:fb  ← randomized address, likely a phone
           192.168.1.36     34:8e:89:49:fa:42
```

The backend fans one probe out to every device on the account, so a single
cycle arrives here as several commands sharing a `req_id`. They are measured
once and answered from that result, so one cycle is one line rather than four.
Pass `-v` to see the duplicates.

Your user id appears in the backend log, e.g. `[presence] pairing failed for
<uid> …`, or in the `users` table.

**Root is not optional.** Every targeted probe flushes the address from the ARP
cache first, for the same reason the firmware calls `etharp_cleanup_netif()`
before every probe: macOS holds entries for around 20 minutes, so without the
flush a phone that left an hour ago still resolves and presence never goes
away. The tool warns at startup if it cannot flush, and its answers are close
to worthless in that state.

## Testing a departure and a return

1. Start the stack and this tool.
2. In the app: **Automations → Presence → Set up**. Auto-pairing resolves
   whichever machine is running the app, so from the desktop app use **Pick
   from network** and choose the phone from the list. Randomized phone MACs
   sort to the top. (From the Android app, auto-pairing does the right thing.)
3. Choose the devices to switch, set the away delay to 5 minutes, and enable it.
4. Turn the phone's WiFi off. After the delay, presence flips to `away` and the
   off-set fires.
5. Turn WiFi back on. The next cycle sees it and the on-set fires, subject to
   the return gates.

Watch it happen:

```sh
docker logs -f nexora-backend-1 2>&1 | grep presence
```

and the published state, which is retained:

```sh
mosquitto_sub -h localhost -p 1883 -u "$MQTT_USER" -P "$MQTT_PASSWORD" \
  -t 'home/<uid>/presence/#' -v
```

## Things that will make a test look broken when it isn't

- **The return action is suppressed after a short absence.** A departure and
  return inside `PRESENCE_MIN_ABSENCE_SECS` (default 300) is treated as a WiFi
  blip rather than an outing, so no lights come on — deliberately, so the
  automation cannot overrule a switch you flicked by hand. Set
  `PRESENCE_MIN_ABSENCE_SECS=60` in `.env.development` while testing.
- **Return conditions ship on.** `require_dark` does nothing in daylight, and
  `require_room_empty` needs an occupancy sensor that does not exist yet. Turn
  both off unless that is what you are testing.
- **Departure takes the full away delay by design.** The state machine wants
  sustained absence across many cycles; a phone missing one probe is normal.
  Presence going `away` five seconds after the WiFi drops would be the bug.
