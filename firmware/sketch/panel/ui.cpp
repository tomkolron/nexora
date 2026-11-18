// Compiled only by the panel_* envs (-DNEXORA_PANEL); other envs build the
// whole sketch dir.
#ifdef NEXORA_PANEL
// Wall panel screens, styled like the app (shared/ui/src/tokens.ts, the
// DeviceWidget tile, HomeCommands pills and the app's sheets). Layout:
//
//   ┌──────────────────────────── status bar 44 ─────────────────────────────┐
//   │ rail 88 │ content 712 × 436: Home / Room 1-3 / Settings                │
//   └─────────┴──────────────────────────────────────────────────────────────┘
//
// Fonts are LVGL's Montserrat for now; the app's own fonts and Lucide icons
// come as lv_font_conv subsets later (docs/plan-wall-panel.md §7).
#include "ui.h"

#include <lvgl.h>
#include <time.h>
#include "hal.h"
#include "model.h"

namespace ui {

// ── Tokens ───────────────────────────────────────────────────────────────────
static constexpr uint32_t BG = 0x151419, SURFACE = 0x1c1b21, SURFACE2 = 0x25242b, CHIP = 0x292830;
static constexpr uint32_t BORDER = 0x2d2c33, BORDER_STRONG = 0x3b3a43, TEXT = 0xe6e4ec, TEXT2 = 0xc4c1cc;
static constexpr uint32_t MUTED = 0x938f9e, FAINT = 0x6a6775, ACCENT = 0xb197fc, INK_ON_ACCENT = 0x16141c;
static constexpr uint32_t ONLINE = 0x7ccf9a, RECONNECTING = 0x9db4d6, DANGER = 0xf08a7a;
static constexpr uint32_t LIT_BG = 0x403956, LIT_BORDER = 0x584d79;   // accent 24% / 40% over surface

static constexpr int BAR_H = 44, RAIL_W = 88;
static constexpr int CONTENT_W = panel_hal::W - RAIL_W, CONTENT_H = panel_hal::H - BAR_H;
static constexpr int TILE_W = 164, TILE_H = 150, GAP = 12;
static constexpr uint32_t DIM_AFTER_MS = 60 * 1000;
static constexpr uint8_t BRIGHT_DIM = 12;

static lv_color_t c(uint32_t hex) { return lv_color_hex(hex); }

// ── State ────────────────────────────────────────────────────────────────────
struct TileView {
    const model::Tile* tile;
    lv_obj_t *box, *chip, *icon, *name, *status;
};

static lv_obj_t *s_clock, *s_dot, *s_conn, *s_rail, *s_content;
static std::vector<lv_obj_t*> s_railBtns;
static std::vector<TileView> s_tiles;          // tiles on the current view
static int s_view = 0;                         // 0 home, 1..3 rooms, 4 settings
static constexpr int VIEW_SETTINGS = 4;
static lv_obj_t* s_sheet = nullptr;
static const model::Tile* s_sheetTile = nullptr;
static lv_obj_t* s_sheetValue = nullptr;
static lv_obj_t* s_wakeShield = nullptr;
static uint8_t s_brightness = 100;
static bool s_dimmed = false;
static bool s_restart = false;
static Status s_status;
static lv_obj_t *s_infoLabel = nullptr;

static void showView(int v);
static void refreshTiles();

// ── Small builders ───────────────────────────────────────────────────────────

static lv_obj_t* box(lv_obj_t* parent, int w, int h, uint32_t bg, uint32_t border, int radius) {
    lv_obj_t* o = lv_obj_create(parent);
    lv_obj_remove_style_all(o);
    lv_obj_set_size(o, w, h);
    lv_obj_set_style_bg_opa(o, LV_OPA_COVER, 0);
    lv_obj_set_style_bg_color(o, c(bg), 0);
    if (border) {
        lv_obj_set_style_border_width(o, 1, 0);
        lv_obj_set_style_border_color(o, c(border), 0);
    }
    lv_obj_set_style_radius(o, radius, 0);
    lv_obj_remove_flag(o, LV_OBJ_FLAG_SCROLLABLE);
    return o;
}

static lv_obj_t* label(lv_obj_t* parent, const char* text, const lv_font_t* font, uint32_t color) {
    lv_obj_t* l = lv_label_create(parent);
    lv_label_set_text(l, text);
    lv_obj_set_style_text_font(l, font, 0);
    lv_obj_set_style_text_color(l, c(color), 0);
    return l;
}

static lv_obj_t* sectionLabel(lv_obj_t* parent, const char* text) {
    lv_obj_t* l = label(parent, text, &lv_font_montserrat_14, MUTED);
    lv_obj_set_style_text_letter_space(l, 1, 0);
    lv_obj_set_width(l, LV_PCT(100));
    return l;
}

static const char* iconFor(const String& type) {
    if (type == "toggle") return LV_SYMBOL_POWER;
    if (type == "dimmer") return LV_SYMBOL_IMAGE;
    if (type == "rgb") return LV_SYMBOL_TINT;
    if (type == "ac") return LV_SYMBOL_REFRESH;
    if (type == "tv") return LV_SYMBOL_VIDEO;
    if (type == "sensor" || type == "gauge") return LV_SYMBOL_EYE_OPEN;
    return LV_SYMBOL_DUMMY;
}

static const char* commandIcon(const String& icon) {
    if (icon == "moon") return LV_SYMBOL_EYE_CLOSE;
    if (icon == "power") return LV_SYMBOL_POWER;
    if (icon == "bolt") return LV_SYMBOL_CHARGE;
    if (icon == "home") return LV_SYMBOL_HOME;
    if (icon == "sun") return LV_SYMBOL_EYE_OPEN;
    if (icon == "film") return LV_SYMBOL_VIDEO;
    return LV_SYMBOL_PLAY;
}

static bool readOnly(const model::Tile& t) { return t.t == "sensor" || t.t == "gauge"; }

// ── Status text (the mono line under a tile's name) ─────────────────────────

static String statusText(const model::Tile& t) {
    if (!model::online(t.d)) return "Offline";
    String v = model::state(t.d, t.s);
    if (t.t == "toggle") return v == "ON" ? "On" : v == "OFF" ? "Off" : "-";
    if (t.t == "dimmer") {
        int p = v.toInt();
        return v.length() == 0 ? "-" : p > 0 ? "On · " + String(p) + "%" : "Off";
    }
    if (t.t == "rgb") return model::isOn(t) ? "On · " + v : "Off";
    if (t.t == "ac") {
        String power = model::state(t.d, t.s + "/power");
        if (power != "ON") return "Off";
        String temp = model::state(t.d, t.s + "/temp");
        String mode = model::state(t.d, t.s + "/mode");
        return mode + (temp.length() ? " · " + temp + "°" : "");
    }
    if (t.t == "tv") return model::isOn(t) ? "On" : "Off";
    if (v.length() == 0) return "-";
    return v + (t.unit.length() ? " " + t.unit : "");
}

// ── Tiles ────────────────────────────────────────────────────────────────────

static void openSheet(const model::Tile* t);

static void tileEvent(lv_event_t* e) {
    auto* tv = (TileView*)lv_event_get_user_data(e);
    const model::Tile& t = *tv->tile;
    if (!model::online(t.d) || readOnly(t)) return;
    lv_event_code_t code = lv_event_get_code(e);
    if (code == LV_EVENT_SHORT_CLICKED) {
        model::toggle(t);
        refreshTiles();
    } else if (code == LV_EVENT_LONG_PRESSED && (t.t == "dimmer" || t.t == "ac")) {
        openSheet(&t);
    }
}

static void addTile(lv_obj_t* parent, const model::Tile& t) {
    TileView tv{&t};
    tv.box = box(parent, TILE_W, TILE_H, SURFACE, BORDER, 18);
    lv_obj_set_style_pad_all(tv.box, 14, 0);
    lv_obj_add_flag(tv.box, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_transform_scale(tv.box, 245, LV_STATE_PRESSED);
    lv_obj_set_style_transform_pivot_x(tv.box, TILE_W / 2, 0);
    lv_obj_set_style_transform_pivot_y(tv.box, TILE_H / 2, 0);

    tv.chip = box(tv.box, 40, 40, CHIP, 0, LV_RADIUS_CIRCLE);
    lv_obj_remove_flag(tv.chip, LV_OBJ_FLAG_CLICKABLE);
    tv.icon = label(tv.chip, iconFor(t.t), &lv_font_montserrat_20, TEXT2);
    lv_obj_center(tv.icon);

    tv.name = label(tv.box, t.n.c_str(), &lv_font_montserrat_20, TEXT);
    lv_label_set_long_mode(tv.name, LV_LABEL_LONG_DOT);
    lv_obj_set_width(tv.name, TILE_W - 28);
    lv_obj_align(tv.name, LV_ALIGN_BOTTOM_LEFT, 0, -22);
    tv.status = label(tv.box, "-", &lv_font_montserrat_14, MUTED);
    lv_obj_align(tv.status, LV_ALIGN_BOTTOM_LEFT, 0, 0);

    s_tiles.push_back(tv);
}

static void wireTiles() {
    // After s_tiles stops growing (push_back moves the elements).
    for (auto& tv : s_tiles) {
        lv_obj_add_event_cb(tv.box, tileEvent, LV_EVENT_SHORT_CLICKED, &tv);
        lv_obj_add_event_cb(tv.box, tileEvent, LV_EVENT_LONG_PRESSED, &tv);
    }
}

static void refreshTiles() {
    for (auto& tv : s_tiles) {
        const model::Tile& t = *tv.tile;
        bool on = model::isOn(t);
        bool offline = !model::online(t.d);
        bool pend = model::pending(t.d, t.s) || model::pending(t.d, t.s + "/power");
        lv_obj_set_style_bg_color(tv.box, c(on ? LIT_BG : SURFACE), 0);
        lv_obj_set_style_border_color(tv.box, c(pend ? ACCENT : on ? LIT_BORDER : BORDER), 0);
        lv_obj_set_style_border_width(tv.box, pend ? 2 : 1, 0);
        lv_obj_set_style_bg_color(tv.chip, c(on ? ACCENT : CHIP), 0);
        lv_obj_set_style_text_color(tv.icon, c(on ? INK_ON_ACCENT : TEXT2), 0);
        lv_obj_set_style_opa(tv.box, offline ? LV_OPA_50 : LV_OPA_COVER, 0);
        String st = statusText(t);
        if (readOnly(t) && !offline) {
            // A sensor's value is the point of the tile: big, under the chip.
            lv_obj_set_style_text_font(tv.status, &lv_font_montserrat_28, 0);
            lv_obj_set_style_text_color(tv.status, c(TEXT), 0);
            lv_obj_align(tv.status, LV_ALIGN_TOP_RIGHT, 0, 4);
        } else {
            lv_obj_set_style_text_color(tv.status, c(offline ? RECONNECTING : MUTED), 0);
        }
        lv_label_set_text(tv.status, st.c_str());
    }
}

// ── Sheets (long-press: dimmer level, AC settings) ──────────────────────────

// Async: sheets close (and reopen) from their own buttons' handlers.
static void closeSheet() {
    if (s_sheet) lv_obj_delete_async(s_sheet);
    s_sheet = nullptr;
    s_sheetTile = nullptr;
    s_sheetValue = nullptr;
}

static void refreshSheet() {
    if (!s_sheetTile || !s_sheetValue) return;
    const model::Tile& t = *s_sheetTile;
    if (t.t == "dimmer") {
        lv_label_set_text_fmt(s_sheetValue, "%d%%", (int)model::state(t.d, t.s).toInt());
    } else if (t.t == "ac") {
        String temp = model::state(t.d, t.s + "/temp");
        lv_label_set_text_fmt(s_sheetValue, "%s°", temp.length() ? temp.c_str() : "--");
    }
}

static void openSheet(const model::Tile* t);
static void reopenSheet() {
    lv_async_call([](void* t) { if (t) openSheet((const model::Tile*)t); }, (void*)s_sheetTile);
}

static lv_obj_t* pillButton(lv_obj_t* parent, const char* text, int w, int h, bool active) {
    lv_obj_t* b = box(parent, w, h, active ? 0x2a2638 : SURFACE2, active ? ACCENT : BORDER, 12);
    lv_obj_add_flag(b, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_bg_color(b, c(BORDER_STRONG), LV_STATE_PRESSED);
    lv_obj_t* l = label(b, text, &lv_font_montserrat_20, active ? TEXT : TEXT2);
    lv_obj_center(l);
    return b;
}

static void openSheet(const model::Tile* tp) {
    closeSheet();
    const model::Tile& t = *tp;
    s_sheetTile = tp;
    s_sheet = box(lv_layer_top(), panel_hal::W, panel_hal::H, 0x000000, 0, 0);
    lv_obj_set_style_bg_opa(s_sheet, LV_OPA_60, 0);
    lv_obj_add_flag(s_sheet, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_sheet, [](lv_event_t* e) {
        if (lv_event_get_target(e) == lv_event_get_current_target(e)) closeSheet();
    }, LV_EVENT_CLICKED, nullptr);

    lv_obj_t* card = box(s_sheet, 560, 360, SURFACE, BORDER, 22);
    lv_obj_center(card);
    lv_obj_add_flag(card, LV_OBJ_FLAG_CLICKABLE);   // taps on the card don't close it
    lv_obj_set_style_pad_all(card, 24, 0);

    lv_obj_t* sw = box(card, 44, 44, ACCENT, 0, 12);
    lv_obj_t* si = label(sw, iconFor(t.t), &lv_font_montserrat_20, INK_ON_ACCENT);
    lv_obj_center(si);
    lv_obj_t* title = label(card, t.n.c_str(), &lv_font_montserrat_28, TEXT);
    lv_obj_align(title, LV_ALIGN_TOP_LEFT, 60, 6);

    lv_obj_t* close = pillButton(card, LV_SYMBOL_CLOSE, 52, 44, false);
    lv_obj_align(close, LV_ALIGN_TOP_RIGHT, 0, 0);
    lv_obj_add_event_cb(close, [](lv_event_t*) { closeSheet(); }, LV_EVENT_CLICKED, nullptr);

    s_sheetValue = label(card, "", &lv_font_montserrat_40, TEXT);
    lv_obj_align(s_sheetValue, LV_ALIGN_TOP_MID, 0, 70);

    if (t.t == "dimmer") {
        lv_obj_t* slider = lv_slider_create(card);
        lv_obj_set_size(slider, 460, 28);
        lv_obj_align(slider, LV_ALIGN_TOP_MID, 0, 170);
        lv_slider_set_range(slider, 0, 100);
        lv_slider_set_value(slider, model::state(t.d, t.s).toInt(), LV_ANIM_OFF);
        lv_obj_set_style_bg_color(slider, c(ACCENT), LV_PART_INDICATOR);
        lv_obj_set_style_bg_color(slider, c(ACCENT), LV_PART_KNOB);
        lv_obj_set_style_bg_color(slider, c(0x34333b), LV_PART_MAIN);
        lv_obj_add_event_cb(slider, [](lv_event_t* e) {
            int v = lv_slider_get_value((lv_obj_t*)lv_event_get_target(e));
            lv_label_set_text_fmt(s_sheetValue, "%d%%", v);
        }, LV_EVENT_VALUE_CHANGED, nullptr);
        lv_obj_add_event_cb(slider, [](lv_event_t* e) {
            if (s_sheetTile) model::setDimmer(*s_sheetTile, lv_slider_get_value((lv_obj_t*)lv_event_get_target(e)));
        }, LV_EVENT_RELEASED, nullptr);
        const int presets[] = {0, 25, 50, 75, 100};
        for (int i = 0; i < 5; i++) {
            char txt[8];
            snprintf(txt, sizeof txt, "%d%%", presets[i]);
            lv_obj_t* b = pillButton(card, txt, 84, 52, false);
            lv_obj_align(b, LV_ALIGN_BOTTOM_LEFT, i * 98, 0);
            lv_obj_add_event_cb(b, [](lv_event_t* e) {
                int v = (int)(intptr_t)lv_event_get_user_data(e);
                if (s_sheetTile) model::setDimmer(*s_sheetTile, v);
                refreshSheet();
            }, LV_EVENT_CLICKED, (void*)(intptr_t)presets[i]);
        }
    } else if (t.t == "ac") {
        lv_obj_t* minus = pillButton(card, LV_SYMBOL_MINUS, 90, 70, false);
        lv_obj_align(minus, LV_ALIGN_TOP_LEFT, 40, 70);
        lv_obj_t* plus = pillButton(card, LV_SYMBOL_PLUS, 90, 70, false);
        lv_obj_align(plus, LV_ALIGN_TOP_RIGHT, -40, 70);
        auto step = [](lv_event_t* e) {
            if (!s_sheetTile) return;
            int d = (int)(intptr_t)lv_event_get_user_data(e);
            int cur = model::state(s_sheetTile->d, s_sheetTile->s + "/temp").toInt();
            if (cur == 0) cur = 22;
            model::setAc(*s_sheetTile, "temp", String(constrain(cur + d, 16, 30)));
            refreshSheet();
        };
        lv_obj_add_event_cb(minus, step, LV_EVENT_CLICKED, (void*)(intptr_t)-1);
        lv_obj_add_event_cb(plus, step, LV_EVENT_CLICKED, (void*)(intptr_t)1);

        lv_obj_t* modeLabel = sectionLabel(card, "MODE");
        lv_obj_align(modeLabel, LV_ALIGN_TOP_LEFT, 0, 170);
        static const char* modes[] = {"Cool", "Heat", "Dry", "Fan", "Auto"};
        String curMode = model::state(t.d, t.s + "/mode");
        for (int i = 0; i < 5; i++) {
            lv_obj_t* b = pillButton(card, modes[i], 96, 48, curMode == modes[i]);
            lv_obj_align(b, LV_ALIGN_TOP_LEFT, i * 104, 196);
            lv_obj_add_event_cb(b, [](lv_event_t* e) {
                const char* m = (const char*)lv_event_get_user_data(e);
                if (s_sheetTile) {
                    model::setAc(*s_sheetTile, "mode", m);
                    reopenSheet();   // redraw the active segment
                }
            }, LV_EVENT_CLICKED, (void*)modes[i]);
        }
        bool on = model::isOn(t);
        lv_obj_t* power = pillButton(card, on ? LV_SYMBOL_POWER "  Turn off" : LV_SYMBOL_POWER "  Turn on", 512, 52, on);
        lv_obj_align(power, LV_ALIGN_BOTTOM_LEFT, 0, 0);
        lv_obj_add_event_cb(power, [](lv_event_t*) {
            if (!s_sheetTile) return;
            model::toggle(*s_sheetTile);
            reopenSheet();
        }, LV_EVENT_CLICKED, nullptr);
    }
    refreshSheet();
}

// ── Views ────────────────────────────────────────────────────────────────────

static lv_obj_t* scrollColumn() {
    lv_obj_clean(s_content);
    lv_obj_t* col = lv_obj_create(s_content);
    lv_obj_remove_style_all(col);
    lv_obj_set_size(col, CONTENT_W, CONTENT_H);
    lv_obj_set_style_pad_all(col, 20, 0);
    lv_obj_set_style_pad_row(col, 14, 0);
    lv_obj_set_flex_flow(col, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_scroll_dir(col, LV_DIR_VER);
    lv_obj_set_scrollbar_mode(col, LV_SCROLLBAR_MODE_OFF);
    return col;
}

static lv_obj_t* tileGrid(lv_obj_t* parent) {
    lv_obj_t* g = lv_obj_create(parent);
    lv_obj_remove_style_all(g);
    lv_obj_set_width(g, LV_PCT(100));
    lv_obj_set_height(g, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(g, LV_FLEX_FLOW_ROW_WRAP);
    lv_obj_set_style_pad_row(g, GAP, 0);
    lv_obj_set_style_pad_column(g, GAP, 0);
    lv_obj_remove_flag(g, LV_OBJ_FLAG_SCROLLABLE);
    return g;
}

static void emptyNote(lv_obj_t* parent, const char* title, const char* body) {
    lv_obj_t* t = label(parent, title, &lv_font_montserrat_28, TEXT);
    (void)t;
    lv_obj_t* b = label(parent, body, &lv_font_montserrat_20, MUTED);
    lv_label_set_long_mode(b, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(b, CONTENT_W - 60);
}

static void buildSetup(lv_obj_t* col) {
    if (!s_status.provisioned) {
        emptyNote(col, "Set up this panel",
                  "Open the Nexora app, tap Add device, and pick this panel from the list. "
                  "It shares your Wi-Fi with the panel and adds it to your home.");
        String name = "Shown in the app as: " + s_status.setupName;
        label(col, name.c_str(), &lv_font_montserrat_20, ACCENT);
    } else if (!s_status.server) {
        emptyNote(col, "Connecting…", s_status.wifi ? "Wi-Fi is up. Reaching the Nexora server."
                                                   : "Joining your Wi-Fi.");
    } else {
        emptyNote(col, "Almost there",
                  "This panel is connected. In the Nexora app, open this device and turn on "
                  "Wall panel, then pick up to 3 rooms to show here.");
        String id = "Device: " + s_status.deviceId;
        label(col, id.c_str(), &lv_font_montserrat_14, FAINT);
    }
}

static void buildHome() {
    lv_obj_t* col = scrollColumn();
    if (!model::hasLayout()) { buildSetup(col); return; }

    if (!model::commands.empty()) {
        sectionLabel(col, "COMMANDS");
        lv_obj_t* g = tileGrid(col);
        for (size_t i = 0; i < model::commands.size(); i++) {
            const model::Command& cmd = model::commands[i];
            lv_obj_t* p = box(g, 216, 70, SURFACE, BORDER, 16);
            lv_obj_add_flag(p, LV_OBJ_FLAG_CLICKABLE);
            lv_obj_set_style_bg_color(p, c(SURFACE2), LV_STATE_PRESSED);
            lv_obj_t* ib = box(p, 42, 42, CHIP, 0, 10);
            lv_obj_remove_flag(ib, LV_OBJ_FLAG_CLICKABLE);
            lv_obj_align(ib, LV_ALIGN_LEFT_MID, 14, 0);
            lv_obj_t* il = label(ib, commandIcon(cmd.icon), &lv_font_montserrat_20, cmd.color);
            lv_obj_center(il);
            lv_obj_t* n = label(p, cmd.name.c_str(), &lv_font_montserrat_20, TEXT);
            lv_label_set_long_mode(n, LV_LABEL_LONG_DOT);
            lv_obj_set_width(n, 140);
            lv_obj_align(n, LV_ALIGN_LEFT_MID, 68, -10);
            size_t count = cmd.send.size() + cmd.ac.size();
            String sub = String(count) + (count == 1 ? " device" : " devices");
            lv_obj_t* s = label(p, sub.c_str(), &lv_font_montserrat_14, MUTED);
            lv_obj_align(s, LV_ALIGN_LEFT_MID, 68, 12);
            lv_obj_add_event_cb(p, [](lv_event_t* e) {
                size_t idx = (size_t)(intptr_t)lv_event_get_user_data(e);
                if (idx >= model::commands.size()) return;
                model::runCommand(model::commands[idx]);
                // Brief "Done" on the pill, like the app.
                lv_obj_t* pill = (lv_obj_t*)lv_event_get_current_target(e);
                lv_obj_t* sub = lv_obj_get_child(pill, 2);
                lv_label_set_text(sub, LV_SYMBOL_OK " Done");
                lv_obj_set_style_text_color(sub, c(ONLINE), 0);
                lv_timer_t* t = lv_timer_create([](lv_timer_t* t) {
                    if (s_view == 0) showView(0);
                    lv_timer_delete(t);
                }, 1500, nullptr);
                (void)t;
                refreshTiles();
            }, LV_EVENT_CLICKED, (void*)(intptr_t)i);
        }
    }

    // Climate: ACs and sensors from the panel's rooms.
    bool any = false;
    lv_obj_t* g = nullptr;
    for (const auto& room : model::rooms) {
        for (const auto& t : room.tiles) {
            if (t.t != "ac" && t.t != "sensor" && t.t != "gauge") continue;
            if (!any) { sectionLabel(col, "CLIMATE"); g = tileGrid(col); any = true; }
            addTile(g, t);
        }
    }
    if (model::commands.empty() && !any) {
        emptyNote(col, "Home", "No home-screen commands yet. Mark a command \"Show on home\" in the app to put it here.");
    }
    wireTiles();
    refreshTiles();
}

static void buildRoom(size_t idx) {
    lv_obj_t* col = scrollColumn();
    if (idx >= model::rooms.size()) return;
    const model::Room& room = model::rooms[idx];
    lv_obj_t* title = label(col, room.name.c_str(), &lv_font_montserrat_28, TEXT);
    (void)title;
    if (room.tiles.empty()) {
        label(col, "Nothing in this room yet.", &lv_font_montserrat_20, MUTED);
        return;
    }
    lv_obj_t* g = tileGrid(col);
    for (const auto& t : room.tiles) addTile(g, t);
    wireTiles();
    refreshTiles();
}

static void refreshInfo() {
    if (!s_infoLabel) return;
    String txt = "Wi-Fi: " + String(s_status.wifi ? "connected" : "not connected");
    if (s_status.wifi) txt += "  ·  " + s_status.ip + "  ·  " + String(s_status.rssi) + " dBm";
    txt += "\nServer: " + String(s_status.server ? "connected" : "not connected");
    txt += "\nDevice: " + s_status.deviceId + "\nFirmware: " + s_status.version;
    lv_label_set_text(s_infoLabel, txt.c_str());
}

static void buildSettings() {
    lv_obj_t* col = scrollColumn();
    label(col, "Settings", &lv_font_montserrat_28, TEXT);
    sectionLabel(col, "BRIGHTNESS");
    lv_obj_t* slider = lv_slider_create(col);
    lv_obj_set_size(slider, CONTENT_W - 80, 28);
    lv_slider_set_range(slider, 10, 100);
    lv_slider_set_value(slider, s_brightness, LV_ANIM_OFF);
    lv_obj_set_style_bg_color(slider, c(ACCENT), LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(slider, c(ACCENT), LV_PART_KNOB);
    lv_obj_set_style_bg_color(slider, c(0x34333b), LV_PART_MAIN);
    lv_obj_add_event_cb(slider, [](lv_event_t* e) {
        s_brightness = lv_slider_get_value((lv_obj_t*)lv_event_get_target(e));
        panel_hal::setBacklight(s_brightness);
    }, LV_EVENT_VALUE_CHANGED, nullptr);

    sectionLabel(col, "CONNECTION");
    s_infoLabel = label(col, "", &lv_font_montserrat_20, TEXT2);
    lv_obj_set_style_text_line_space(s_infoLabel, 6, 0);
    refreshInfo();

    lv_obj_t* restart = pillButton(col, LV_SYMBOL_REFRESH "  Restart panel", 260, 56, false);
    lv_obj_add_event_cb(restart, [](lv_event_t*) { s_restart = true; }, LV_EVENT_CLICKED, nullptr);
}

static void styleRail() {
    for (size_t i = 0; i < s_railBtns.size(); i++) {
        lv_obj_t* b = s_railBtns[i];
        int view = (int)(intptr_t)lv_obj_get_user_data(b);
        bool active = view == s_view;
        lv_obj_set_style_bg_color(b, c(active ? LIT_BG : BG), 0);
        lv_obj_set_style_border_color(b, c(active ? LIT_BORDER : BG), 0);
        lv_obj_t* icon = lv_obj_get_child(b, 0);
        lv_obj_t* text = lv_obj_get_child(b, 1);
        lv_obj_set_style_text_color(icon, c(active ? ACCENT : MUTED), 0);
        lv_obj_set_style_text_color(text, c(active ? TEXT : MUTED), 0);
    }
}

static void buildRail() {
    lv_obj_clean(s_rail);
    s_railBtns.clear();
    struct Item { const char* icon; String name; int view; };
    std::vector<Item> items{{LV_SYMBOL_HOME, "Home", 0}};
    for (size_t i = 0; i < model::rooms.size() && i < 3; i++) {
        String n = model::rooms[i].name;
        if (n.length() > 9) n = n.substring(0, 8) + ".";
        items.push_back({LV_SYMBOL_LIST, n, (int)i + 1});
    }
    items.push_back({LV_SYMBOL_SETTINGS, "Settings", VIEW_SETTINGS});
    int y = 10;
    for (auto& it : items) {
        lv_obj_t* b = box(s_rail, 72, 76, BG, BG, 16);
        lv_obj_set_pos(b, 8, y);
        y += 84;
        lv_obj_add_flag(b, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_user_data(b, (void*)(intptr_t)it.view);
        lv_obj_t* i = label(b, it.icon, &lv_font_montserrat_28, MUTED);
        lv_obj_align(i, LV_ALIGN_TOP_MID, 0, 10);
        lv_obj_t* t = label(b, it.name.c_str(), &lv_font_montserrat_14, MUTED);
        lv_obj_align(t, LV_ALIGN_BOTTOM_MID, 0, -8);
        lv_obj_add_event_cb(b, [](lv_event_t* e) {
            showView((int)(intptr_t)lv_obj_get_user_data((lv_obj_t*)lv_event_get_current_target(e)));
        }, LV_EVENT_CLICKED, nullptr);
        s_railBtns.push_back(b);
    }
    styleRail();
}

static void showView(int v) {
    closeSheet();
    s_tiles.clear();
    s_infoLabel = nullptr;
    if (v >= 1 && v <= 3 && (size_t)v > model::rooms.size()) v = 0;
    s_view = v;
    if (v == 0) buildHome();
    else if (v == VIEW_SETTINGS) buildSettings();
    else buildRoom(v - 1);
    styleRail();
}

// ── Idle dimming ─────────────────────────────────────────────────────────────

static void wake() {
    if (s_wakeShield) { lv_obj_delete(s_wakeShield); s_wakeShield = nullptr; }
    s_dimmed = false;
    panel_hal::setBacklight(s_brightness);
}

static void checkIdle() {
    uint32_t idle = lv_display_get_inactive_time(nullptr);
    if (!s_dimmed && idle > DIM_AFTER_MS) {
        s_dimmed = true;
        panel_hal::setBacklight(BRIGHT_DIM);
        closeSheet();
        if (s_view != 0) showView(0);
        // The touch that wakes the panel only wakes it: it doesn't also
        // switch whatever tile was under the finger.
        s_wakeShield = box(lv_layer_sys(), panel_hal::W, panel_hal::H, 0x000000, 0, 0);
        lv_obj_set_style_bg_opa(s_wakeShield, LV_OPA_TRANSP, 0);
        lv_obj_add_flag(s_wakeShield, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_add_event_cb(s_wakeShield, [](lv_event_t*) { wake(); }, LV_EVENT_PRESSED, nullptr);
    }
}

// ── Frame ────────────────────────────────────────────────────────────────────

static void tickClock() {
    time_t now = time(nullptr);
    if (now < 1700000000) { lv_label_set_text(s_clock, "--:--"); return; }
    struct tm tm;
    localtime_r(&now, &tm);
    char buf[32];
    strftime(buf, sizeof buf, "%H:%M  ·  %a %d %b", &tm);
    lv_label_set_text(s_clock, buf);
}

void begin() {
    lv_obj_t* scr = lv_screen_active();
    lv_obj_set_style_bg_color(scr, c(BG), 0);
    lv_obj_remove_flag(scr, LV_OBJ_FLAG_SCROLLABLE);

    lv_obj_t* bar = box(scr, panel_hal::W, BAR_H, BG, 0, 0);
    lv_obj_set_style_border_side(bar, LV_BORDER_SIDE_BOTTOM, 0);
    lv_obj_set_style_border_width(bar, 1, 0);
    lv_obj_set_style_border_color(bar, c(0x27262d), 0);
    lv_obj_t* brand = label(bar, "nexora", &lv_font_montserrat_20, ACCENT);
    lv_obj_align(brand, LV_ALIGN_LEFT_MID, 20, 0);
    s_clock = label(bar, "--:--", &lv_font_montserrat_20, TEXT);
    lv_obj_align(s_clock, LV_ALIGN_CENTER, 0, 0);
    s_conn = label(bar, "", &lv_font_montserrat_14, MUTED);
    lv_obj_align(s_conn, LV_ALIGN_RIGHT_MID, -20, 0);
    s_dot = box(bar, 10, 10, RECONNECTING, 0, LV_RADIUS_CIRCLE);
    lv_obj_align_to(s_dot, s_conn, LV_ALIGN_OUT_LEFT_MID, -8, 0);

    s_rail = box(scr, RAIL_W, CONTENT_H, BG, 0, 0);
    lv_obj_set_pos(s_rail, 0, BAR_H);
    s_content = box(scr, CONTENT_W, CONTENT_H, BG, 0, 0);
    lv_obj_set_pos(s_content, RAIL_W, BAR_H);

    buildRail();
    showView(0);
    lv_timer_create([](lv_timer_t*) { tickClock(); }, 1000, nullptr);
    tickClock();
}

void update(uint32_t changes, const Status& st) {
    bool setupChanged = st.provisioned != s_status.provisioned || st.server != s_status.server ||
                        st.wifi != s_status.wifi;
    bool connChanged = setupChanged || st.ip != s_status.ip;
    s_status = st;

    if (changes & model::LAYOUT) {
        buildRail();
        showView(s_view);
    } else if (setupChanged && !model::hasLayout() && s_view == 0) {
        showView(0);
    } else if (changes & model::STATES) {
        refreshTiles();
        refreshSheet();
    }

    if (connChanged) {
        lv_obj_set_style_bg_color(s_dot, c(st.server ? ONLINE : RECONNECTING), 0);
        lv_label_set_text(s_conn, st.server ? "Online" : st.wifi ? "Connecting" : "No Wi-Fi");
        lv_obj_align(s_conn, LV_ALIGN_RIGHT_MID, -20, 0);
        lv_obj_align_to(s_dot, s_conn, LV_ALIGN_OUT_LEFT_MID, -8, 0);
        refreshInfo();
    }
    checkIdle();
}

bool restartRequested() { return s_restart; }

}  // namespace ui

#endif  // NEXORA_PANEL
