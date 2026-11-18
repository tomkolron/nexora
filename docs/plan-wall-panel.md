# Plan: Wall Panel — whole-house control on a CrowPanel 5" (ESP32-S3)

> **Status:** Board in hand (2026-11-18). P1 bring-up done (Elecrow timings: H 8/4/43, V 8/4/12, 15 MHz). First working version of P2 built: `panel_crowpanel_5` env, backend `panel` module, "Wall panel" card on the device page.
> **Board:** Elecrow CrowPanel 5.0" HMI — ESP32-S3-WROOM-1 **N4R8** (4 MB flash, 8 MB PSRAM), 800×480 RGB TFT, GT911 capacitive touch
> **Decisions (2026-11-07):** English only · each panel shows a Home view (the home-screen commands) + **up to 3 rooms** · personal use first, designed so it can become a product later
> **Mockup:** [`wall-panel-mockup.png`](wall-panel-mockup.png) (source: `wall-panel-mockup.html`)

## 1. Goal

A wall-mounted touchscreen for the home: the commands marked "show on home",
and the lights, dimmers, ACs, TVs, and sensors of up to 3 rooms picked for
that panel, with near-instant
feedback, plus physical buttons and rotary encoders. It runs Nexora firmware,
so it gets OTA, provisioning, and health monitoring like every other unit.

## 2. What we build on (findings from the current code)

| Fact | Where | What it means for the panel |
|---|---|---|
| State topics are **retained** (`publishState(…, retain=true)`) and `status` is retained `online`/`offline` | `NexoraDevice.cpp` | Subscribing to the home gives a full snapshot on boot. No extra "fetch state" API needed. |
| Commands are plain `…/<key>_cmd`, AC is whole-state JSON on `<key>/ac_cmd` | firmware README | The panel publishes exactly what the app publishes. Devices don't change. |
| Device logins can only touch **their own** topics (`login::acl`) | `backend/src/devices/login.rs` | The panel needs a new kind of login with home-wide read and command access (§5). |
| Generic devices get config as retained `<base>/settings` (max 3 KB, `rev` hash, applied on restart) | `NexoraSettings.cpp`, `ota/settings.rs` | The panel's home layout follows the same pattern but is bigger and must apply live, so it gets its own topic (§4). |
| Rooms = templates, scenes = `commands` (`actions`: device key → on/off, `show_on_home`) | `homes/db.rs` (`Topology`), `commands/models.rs` | These are the inputs to the layout. |
| Arduino-ESP32 3.3 on IDF 5.5 via pioarduino | `platformio.ini` | `esp_lcd` RGB panel driver is available. No framework change needed. |
| `boards.json` already has an `esp32s3` entry | `backend/src/ota/boards.json` | Add `crowpanel_5` next to it, with `kind: "panel"`. |

## 3. Hardware notes (check against the board when it arrives)

- **Flash: 4 MB (N4R8, confirmed).** The existing `partitions_ota.csv` layout (two app slots of about 1.9 MB) stays, so the panel OTAs like every other board. LVGL + Wi-Fi + TLS + MQTT + BLE prov will take roughly 1.4–1.6 MB, which leaves about 300 KB for fonts and icons. English only keeps fonts to a Latin subset. Track image size in CI from the first build. If it gets tight, drop BLE prov from the panel image first: the panel can pair with an on-screen QR code instead.
- **Display:** 16-bit RGB parallel, about 15 MHz pixel clock. The RGB bus uses most of the GPIOs.
- **Touch:** GT911 over I2C. Pin numbers come from the Elecrow wiki/schematic. Treat any pins written here as unverified until checked on the board.
- **Known S3 issue: RGB drift and tearing while Wi-Fi is busy.** The LCD DMA and Wi-Fi compete for PSRAM bandwidth. Fixes to apply from day one:
  - PSRAM at 80 MHz (octal).
  - `bounce_buffer_size_px` = 10 × width in the RGB panel config.
  - Two partial LVGL draw buffers in **internal** RAM (for example 800×40 px each), not full frames in PSRAM.
  - Run LVGL in its own task on core 1. Wi-Fi and MQTT stay on core 0.
- **Few free GPIOs**, so buttons and encoders go on **I2C**, sharing the bus with the touch controller:
  - Rotary: an I2C encoder board (for example Adafruit seesaw rotary or an M5 8-Encoder unit), or a PCF8574/MCP23017 expander with an INT line to one free GPIO.
  - Buttons: the same expander. Debounce in firmware, interrupt-driven, polled in the input task.
  - Decide once we see which header pins are actually free.

## 4. Data flow

```
              server (backend)                              panel (ESP32-S3)
 ┌─────────────────────────────────────┐        ┌────────────────────────────────────┐
 │ rooms/components/scenes changed     │        │ HomeModel  ◄── layout (retained)   │
 │   → build layout JSON, rev = hash   │──────► │    ▲            ◄── states (retained)│
 │   → publish retained                │ layout │    │                               │
 │     home/{h}/devices/{panel}/layout │        │    │ change events                 │
 └─────────────────────────────────────┘        │    ▼                               │
                                                │ UI (LVGL)  ── user action ──►      │
 devices ── home/{h}/devices/+/<key> ─────────► │ PanelLink  ── …/<key>_cmd ──► devices
                                                └────────────────────────────────────┘
```

- **Layout topic** `home/{h}/devices/{panelId}/layout` is retained and server-only, like `settings`.
  - Contents: `rev`, home name, the home-screen commands (`show_on_home`), **at most 3 rooms** (in order, picked in the app), each component in them (`deviceId`, `key`, `type`, `name`, `icon`, room, capabilities such as AC modes and temperature range), and panel prefs (idle timeout, brightness, input bindings).
  - Sized up to about 32 KB. The MQTT buffer for the panel lives in PSRAM.
  - Applied **live**: the model diffs it and the UI rebuilds the affected screens. No restart, unlike `settings`.
- **States:** subscribe `home/{h}/devices/+/+` and `home/{h}/devices/+/+/+` (AC and TV sub-keys). Ignore keys the layout doesn't know. Retained values give a snapshot on connect.
- **Commands:** publish to `…/{deviceId}/{key}_cmd`, and to `ac_cmd`, `power_cmd`, and so on. The UI is **optimistic**: it shows the new state with a pending marker, confirms when the device echoes the state, and reverts after 3 s without an echo.
- **Commands (scenes):** the panel runs them itself by publishing each action. This works even if the server is down and the broker is up. A server-side "run scene" topic is optional later.
- **Integration devices** (Tuya and the like, commanded by the server): out of v1. Later they can go through a server topic such as `home/{h}/integrations/{id}/cmd`.

## 5. Backend changes

1. **Panel login role.** The panel is a device with its own device login, flagged `role = panel`. New ACL rule (`login::panel_acl`):
   - subscribe/read: anything under `home/{h}/devices/` **except** server-only topics (`keys*`, `settings`);
   - publish: `…_cmd` topics and `ping` on any device in the home, plus its own lifecycle topics;
   - limited to the devices in the panel's (up to 3) rooms, plus the devices the home-screen commands act on. This reuses `member_acl`'s `Access` rules, so a panel can't read or command anything it doesn't show.
2. **Layout builder**, `backend/src/panel/layout.rs`. It builds from `Topology` + `template_components` + `commands`, uses the same rev hashing as `ota/settings.rs`, and republishes when rooms, components, commands, or panel prefs change. It refuses more than 3 rooms.
3. **`boards.json`:** `crowpanel_5` (chip `esp32s3`, `kind: "panel"`, pioEnv `generic_crowpanel_5`).
4. **App:** a "Panel" page under the device. It picks up to 3 rooms (in order), idle and brightness, and button and encoder bindings. Pairing works like other devices: BLE prov, or a QR code shown on the panel's own screen (§7).

## 6. Firmware layout

New library next to `NexoraDevice`, so the panel reuses Wi-Fi, MQTT, OTA, BLE prov, and health as they are:

```
firmware/library/NexoraPanel/src/
  hal/        display_crowpanel5.cpp   esp_lcd RGB + backlight PWM + GT911
              inputs.cpp               I2C expander/encoders → events
  model/      HomeModel.{h,cpp}        rooms, components, states, scenes; change events
              Layout.cpp               parse + diff the layout JSON
  link/       PanelLink.cpp            MQTT subscribe/publish via NexoraDevice's client
  ui/         theme.cpp                colours, fonts, styles
              screens/ home, room, settings, idle, setup
              tiles/   toggle, dimmer, rgb, sensor, ac, tv, command
              sheets/  dimmer_sheet, ac_sheet, rgb_sheet, tv_sheet
firmware/sketch/panel.cpp              generic image for the panel
firmware/sim/                          desktop simulator (SDL2), §8
```

**Rule:** the UI only reads `HomeModel` and calls `model.request(...)`. It never touches MQTT. The link layer is the only part that knows topics. Keeping that boundary is what lets the UI run in a desktop simulator with fixture JSON.

**Threading:** the LVGL task (core 1) owns all `lv_*` calls. The MQTT callback (core 0) writes to a lock-free queue, and the LVGL task drains it every frame. This is the same discipline as `publishState` vs its thread-safe variants.

**Stack:** LVGL 9.x, `lv_conf.h` with PSRAM allocator, fonts generated with `lv_font_conv` (Montserrat or Inter subset in sizes 14/18/24/40/72, plus about 60 Material Symbols icons as a font). The font and icon budget is about 300 KB on the N4R8.

## 7. UI design (800×480, landscape)

See the mockup. **The panel looks like the app.** It uses the app's design tokens (`shared/ui/src/tokens.ts`) and copies its components:

- **Colours:** bg `#151419`, surface `#1c1b21`, border `#2d2c33`, accent lavender `#b197fc`. A lit tile is the accent mixed 24% over the surface, with a 40% border (`LIT_BG`/`LIT_BORDER`).
- **Tiles** follow `DeviceWidget`'s `Tile`. They are 148 px tall, with a round 40 px icon chip (accent when lit) at the top left. The name is at the bottom (15/600), with a **monospace status line** under it ("On · 60%", "Offline" in `reconnecting` blue). Offline tiles fade to 55%.
- **Commands** follow `HomeCommands`: bordered pills with a rounded-square icon box, the name, and a mono "N devices". After a command runs, the box shows a ✓ and the pill shows "Done". On the panel they are 70 px tall for touch.
- **Sheets** follow the app's overlay: a dark scrim and a header with an accent icon swatch, title, and subtitle. Uppercase section labels sit above segmented groups, and the active segment has an accent border with a 13% fill.
- **Fonts:** Bricolage Grotesque for titles, numbers, and the clock. Onest for UI text. Geist Mono for status lines. They're converted with `lv_font_conv` as Latin-only subsets at the few sizes used.
- **Icons:** Lucide (the app's set), with about 40 glyphs converted into an icon font.
- **Theme in one place:** a script generates `ui/theme_tokens.h` from `tokens.ts`, so a colour change in the app reaches the panel on its next build.

Touch targets are ≥ 56 px, state is readable from 2 m away, and nothing is more than one tap from the rail except fine-grained control.

**Frame:**
- **Status bar (44 px):** time, date, indoor temperature (from any sensor marked as "panel temp"), Wi-Fi/broker status dot, and home name.
- **Nav rail (left, 88 px):** Home · Room 1 · Room 2 · Room 3 · Settings. The room buttons are labelled with the room names from the layout. With 3 rooms max, every view is one tap away, so there are no room tabs or swiping. The encoder can step through the rail (§7.3).
- **Content (712 × 436).**

**Screens:**
| Screen | Content |
|---|---|
| Home | **Commands:** the home-screen commands (`show_on_home`) as 3 × 2 pills, scrolling if there are more. **Climate:** a row of tiles for the ACs and temperature/humidity sensors in the panel's rooms. |
| Room (×3) | That room's tiles, 4 × 2 tiles of 164 × 150, scrolling vertically if there are more than 8. |
| Settings | Brightness, idle timeout, Wi-Fi/broker info, firmware version, a "check for update" button, and a restart button. |
| Idle | After N s: dim to 15%. After 2N: a big clock + indoor temperature over a **soft gradient** in the app's palette: lavender and indigo glows in the evening, warmer peach and lavender in the morning, blending through the day. The gradient is computed once into an 800×480 PSRAM buffer at boot and again when the palette shifts (about every 30 min). That costs no flash, and LVGL just blits it. It's dithered, so RGB565 doesn't band. At night the backlight dims further (configurable), so the panel doesn't light up a dark room. The TFT has no burn-in, so the gradient costs nothing there. Any touch or encoder wakes it, and **that first touch is swallowed** so it doesn't toggle something by accident. |
| Setup | First boot or no credentials: a QR code to pair from the app, plus BLE prov status. |

**Tiles** (one widget per component type):
| Type | Tile | Tap | Long-press → sheet |
|---|---|---|---|
| toggle | icon + name + On/Off, lit when on | toggle | — |
| dimmer | icon + name + % bar | toggle | arc slider 0–100 |
| rgb | icon tinted with the current colour | toggle | colour wheel + brightness |
| sensor/gauge | large value + unit + name | — | (later: 24 h sparkline) |
| ac | target temp + mode icon + power | power | temp arc ±, mode/fan/swing button rows |
| tv | power + app name | power | volume ±, app picker |
| command | icon + name in the command's colour, a brief check on success | run | — |

**Tile states:** on (accent fill), off (surface), **pending** (thin animated ring), **offline** (faded, "offline" caption, taps disabled).

### 7.3 Physical inputs

- **What "I2C encoder" means:** a rotary encoder needs 2 pins (A/B) plus 1 for its push button, and a plain button needs 1 pin. The CrowPanel's display uses almost every GPIO, so there aren't enough free pins to wire them directly. Instead they go through a small board on the **I2C bus**, the same 2 wires (SDA/SCL) the touch controller already uses. That board reads the knobs and buttons and reports them to the ESP32. Options:
  - **Ready-made I2C encoder modules** such as Adafruit's "I2C QT Rotary Encoder" (seesaw, about $6 each). Daisy-chain them on the Grove/I2C port and give each one its own address with solder jumpers. They include the push button and an RGB LED. This is the fastest route for the personal build.
  - **An I/O expander** (PCF8574 or MCP23017, about $1–2) with bare encoders and buttons wired to it, plus one INT line so the firmware reads only when something changes. This is cheaper per unit and is the likely choice for a product's own PCB.
- **Encoder = LVGL `ENCODER` indev with focus groups.** Turning moves focus, and pressing activates. In a sheet, turning adjusts the value (dimmer %, AC temp), and pressing confirms and closes.
- **Shortcut mode (optional per encoder):** bind an encoder directly to one dimmer or AC from the app. Turning changes it without touching the screen and briefly shows a value overlay.
- **Buttons:** each one is bound from the app to one of: toggle a component, run a command, or go to a view. Short and long press can have different bindings.
- Inputs wake the panel from idle. The wake turn or press is swallowed.

## 8. Simulator first (work that doesn't need the hardware)

The board arrives in a couple of weeks. Until then, the UI is built and reviewed on the desktop:

- `firmware/sim/`: PlatformIO `native` env (or CMake) with LVGL + SDL2 at 800×480. It uses the same `ui/` and `model/` sources as the firmware.
- `FakeLink` loads `sim/fixtures/home.json` (a realistic layout plus states) and echoes commands back after 150 ms, with a key to simulate offline devices and dropped echoes.
- Keyboard arrows + Enter emulate the encoder.
- Screenshots from the sim go into MRs for UI review.

## 8a. Power & dock

The panel runs on battery when it's lifted off a wall dock and charges on the dock.

**Battery:** start with **one 3000 mAh 1S LiPo** (already owned). If it isn't enough, wire a second identical 3000 mAh pack in parallel (6000 mAh).

**Estimates** (to be replaced by measurements; about 3.1 Wh usable per 1000 mAh after the boost to 5 V):

| State | Draw | 3000 mAh | 6000 mAh |
|---|---|---|---|
| Screen on, full brightness | ~1.5 W | ~6 h | ~12 h |
| Idle clock, backlight ~15% | ~0.7 W | ~13 h | ~26 h |
| Screen off, Wi-Fi up, wake on touch | ~0.3 W | ~30 h | ~2.5 days |
| Deep standby (Wi-Fi off) | ~0.05 W | ~1 week | ~2 weeks |

The RGB panel has no frame memory, so the ESP32 must keep feeding pixels while anything is shown. Screen-on time dominates battery life.

**Hardware:**
- A charger with power path (load sharing), so the panel runs from the dock and doesn't cycle the cell. Use the CrowPanel's own BAT input if it has one (check on arrival). Otherwise use a PowerBoost 1000C / IP5306-type module.
- Dock: pogo pins + magnets, 5 V at ≥ 1.5 A. No Qi: it's less efficient and heats the cell in a closed case.
- Fuel gauge: MAX17048 on the shared I2C bus.
- Dock detection: a "5 V present" signal into the I/O expander.

**Firmware:**
- On the dock: behaves as normal.
- Off the dock: dims sooner and turns the screen off after about 60 s, keeps Wi-Fi up, and wakes on touch or the knob. After a long while unused it goes to deep standby.
- Battery % and the charging state go in the status bar and the `health` JSON.

**Measurement checklist (when the board arrives):** use a USB power meter to read the draw in each state in the table at 100%, 50%, 15%, and 0% backlight, with Wi-Fi idle and with MQTT traffic flowing. Then update the table.

## 9. Phases

| Phase | Needs hardware | Deliverable |
|---|---|---|
| **P0 Sim + UI shell** | no | Simulator, theme, nav, Home, Room, and Settings views with all tile types against fixtures (3 rooms). Layout JSON schema written down. |
| **P1 Bring-up** | yes | Display + touch + backlight on the real board, the PSRAM/Wi-Fi drift fixes verified, LVGL at a steady 30+ fps while MQTT traffic flows. Partition table set for the actual flash size. |
| **P2 Live home** | yes | Backend panel role + ACL + layout builder. `PanelLink`, live state and commands, optimistic UI, offline tiles. `generic_crowpanel_5` built by CI and OTA-able. |
| **P3 Inputs** | yes + parts | I2C encoders and buttons, focus navigation, app-side bindings. |
| **P4 Polish** | — | Idle clock, setup QR, sparklines, LAN fallback via `nexora-lan/1` when the broker is unreachable (needs per-device LAN keys in the layout). |

## 10. Designing for a product later

For now this is for personal use, but these choices keep the path to selling it open at no extra cost today:

- **The board HAL stays behind one interface** (`hal/display_*`, `hal/inputs`). A future in-house PCB, or a bigger or cheaper screen, then only needs a new HAL file. The UI is laid out from the resolution, not hard-coded to 800×480 where that's avoidable.
- **Everything is configured from the app** (rooms, bindings, idle). Nothing per-home is compiled in, so one generic image serves every unit, like `generic.cpp` today.
- **Pairing works without a laptop** (the on-screen QR code), which is what a customer would need.
- Later, when it becomes a SKU: factory settings and the units flow, a branded boot screen, and marketing copy in the "automation + ease of use" tone.

## 11. Open questions

1. **Encoder hardware:** ready-made I2C encoder modules for the personal build (§7.3). The product version can decide between those and an expander on our own board.
2. **How many knobs and buttons**, and where on the enclosure? This sets how many I2C addresses we need.

Decided: integration devices (Tuya and similar) are out of v1. Home keeps the climate row.
