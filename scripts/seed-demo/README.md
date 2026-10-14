# Demo seed

Fills a demo account with a typical smart-home setup so the app can be recorded
without any hardware: five rooms, one board per room, 25 widgets, five one-tap
commands, and plausible sensor values with recent history.

| Room        | Board            | Widgets                                                            |
| ----------- | ---------------- | ------------------------------------------------------------------ |
| Living Room | Living Room Hub  | ceiling lights, floor lamp (dimmer), RGB strip, AC, TV, temp, humidity |
| Kitchen     | Kitchen Node     | counter lights, coffee machine, temp, humidity, fridge              |
| Bedroom     | Bedroom Node     | ceiling light, bedside lamp (dimmer), AC, temp, humidity            |
| Office      | Office Node      | desk lamp, monitor light (dimmer), temp, CO₂                        |
| Bathroom    | Bathroom Node    | mirror light, heated floor, humidity, temp                          |

Commands (all pinned to the home screen): **Good Night**, **Movie Night**,
**Good Morning**, **Focus**, **Leaving Home**. They're defined in `seed.mjs` by
`"Room|Widget label"`, which the script resolves to component ids after creating
the widgets — a reference that doesn't resolve is skipped with a warning rather
than writing a dangling action.

## Running it

The dev stack must be up with `NEXORA_DEV_LOGIN=true` (the script signs in via
`/auth/dev-login`, no OAuth):

```sh
./scripts/start_dev
node scripts/seed-demo/seed.mjs
```

Re-running wipes the demo account's rooms and devices first, so the seed is
idempotent. It only touches the account it logs into — `admin@demo.com` by
default.

| Env var                        | Default              | Purpose                        |
| ------------------------------ | -------------------- | ------------------------------ |
| `NEXORA_DEMO_EMAIL`            | `admin@demo.com`     | account to seed                |
| `NEXORA_API`                   | `http://localhost:8080` | backend base URL            |
| `NEXORA_MQTT_HOST` / `_PORT`   | `localhost` / `1883` | broker for host `mosquitto_pub` |
| `NEXORA_MOSQUITTO_CONTAINER`   | `nexora-mosquitto-1` | fallback when the host has no `mosquitto_pub` |

## How the values get there

Rooms, devices and widgets are created over the REST API. Widget *values* are
published as retained MQTT messages, which the backend persists into
`device_states` — and that's what the dashboard and room views hydrate from on
load. So the demo looks alive on a cold page load with nothing else running; no
simulator process to keep alive mid-recording.

Each gauge also gets ~40 readings so its chart draws a curve instead of "No data
yet". `SensorChart` spaces points evenly by index, so they render as a smooth
trend even though they were all recorded within the same second.

## Making devices look online

Seeded state is enough for values, but a device only shows as *online* when it
answers ping/pong. For recordings set:

```sh
# .env.development
NEXT_PUBLIC_FORCE_CONNECTED=true
```

then rebuild the frontend image (`./scripts/start_dev`) — it's a build-time
constant. Every device then renders as connected and every control stays
enabled.

If you want widgets to actually respond to clicks during a recording, run
`scripts/fake-esp32` alongside and point it at the seeded device ids: it answers
ping with pong and echoes `<suffix>_cmd` back as `<suffix>`.
