// Compiled only by the panel_* envs (-DNEXORA_PANEL); other envs build the
// whole sketch dir.
#ifdef NEXORA_PANEL
// Wall panel screens, portrait (480 x 800), styled like the app
// (shared/ui/src/tokens.ts, the DeviceWidget tile, HomeCommands pills and the
// app's sheets):
//
//   ┌ status bar: clock · date · connection · ⚙ ────┐
//   │ one vertical scroll:                          │
//   │   COMMANDS   pills, 2 per row                 │
//   │   <Room>     tiles, 3 per row                 │
//   │   <Room>     …                                │
//   └───────────────────────────────────────────────┘
//
// Fonts are LVGL's Montserrat for now; the app's own fonts come later as
// lv_font_conv subsets (docs/plan-wall-panel.md §7).
#include "ui.h"

#include <Preferences.h>
#include <lvgl.h>
#include <map>
#include <time.h>
#include "hal.h"
#include "model.h"

namespace ui {

// ── Tokens ───────────────────────────────────────────────────────────────────
static constexpr uint32_t BG = 0x151419, SURFACE = 0x1c1b21, SURFACE2 = 0x25242b, CHIP = 0x292830;
static constexpr uint32_t BORDER = 0x2d2c33, BORDER_STRONG = 0x3b3a43, HAIRLINE = 0x27262d;
static constexpr uint32_t TEXT = 0xe6e4ec, TEXT2 = 0xc4c1cc, MUTED = 0x938f9e, FAINT = 0x6a6775;
static constexpr uint32_t ACCENT = 0xb197fc, INK_ON_ACCENT = 0x16141c, TRACK_OFF = 0x34333b;
static constexpr uint32_t ONLINE = 0x7ccf9a, RECONNECTING = 0x9db4d6, DANGER = 0xf08a7a;
static constexpr uint32_t LIT_BG = 0x403956, LIT_BORDER = 0x584d79;   // accent 24% / 40% over surface
static constexpr uint32_t SEG_ACTIVE = 0x2a2638;                      // accent 13% over surface2

static constexpr int SW = panel_hal::UI_W, SH = panel_hal::UI_H;
static constexpr int BAR_H = 60, PAD = 16, GAP = 10;
static constexpr int CONTENT_H = SH - BAR_H;
static constexpr int COLS = 3;
static constexpr int TILE_W = (SW - 2 * PAD - (COLS - 1) * GAP) / COLS;   // 142
static constexpr int TILE_H = 128;
static constexpr int PILL_W = (SW - 2 * PAD - GAP) / 2;                    // 219
static constexpr int PILL_H = 64;
static constexpr uint32_t DIM_AFTER_MS = 60 * 1000;
static constexpr uint8_t BRIGHT_DIM = 12;

static lv_color_t c(uint32_t hex) { return lv_color_hex(hex); }

// ── State ────────────────────────────────────────────────────────────────────
struct TileView {
    const model::Tile* tile;
    lv_obj_t *box, *chip, *icon, *name, *status;
};

static lv_obj_t *s_clock, *s_date, *s_dot, *s_conn, *s_gear;
static lv_obj_t* s_scroll;
static std::vector<TileView> s_tiles;
static std::map<String, lv_image_dsc_t> s_iconDscs;
static lv_obj_t* s_sheet = nullptr;
static const model::Tile* s_sheetTile = nullptr;
static lv_obj_t* s_sheetValue = nullptr;
static lv_obj_t* s_settings = nullptr;
static lv_obj_t* s_infoLabel = nullptr;
static lv_obj_t* s_wakeShield = nullptr;
static uint8_t s_brightness = 100;
static bool s_flipped = false;
static bool s_dimmed = false;
static bool s_restart = false;
static bool s_setup = false;
static bool s_factoryReset = false;
static Status s_status;

static void rebuild();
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

static lv_obj_t* pillButton(lv_obj_t* parent, const char* text, int w, int h, bool active) {
    lv_obj_t* b = box(parent, w, h, active ? SEG_ACTIVE : SURFACE2, active ? ACCENT : BORDER, 12);
    lv_obj_add_flag(b, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_bg_color(b, c(BORDER_STRONG), LV_STATE_PRESSED);
    lv_obj_t* l = label(b, text, &lv_font_montserrat_16, active ? TEXT : TEXT2);
    lv_obj_center(l);
    return b;
}

static void styleSlider(lv_obj_t* s) {
    lv_obj_set_style_bg_color(s, c(ACCENT), LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(s, c(ACCENT), LV_PART_KNOB);
    lv_obj_set_style_bg_color(s, c(TRACK_OFF), LV_PART_MAIN);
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

// A server-drawn icon (an A8 mask, tinted), or null if the layout has none.
static const lv_image_dsc_t* maskImage(const String& key, const std::vector<uint8_t>& mask, int size) {
    auto it = s_iconDscs.find(key);
    if (it != s_iconDscs.end()) return &it->second;
    if (mask.empty()) return nullptr;
    lv_image_dsc_t d = {};
    d.header.magic = LV_IMAGE_HEADER_MAGIC;
    d.header.cf = LV_COLOR_FORMAT_A8;
    d.header.w = size;
    d.header.h = size;
    d.header.stride = size;
    d.data_size = mask.size();
    d.data = mask.data();
    return &(s_iconDscs[key] = d);
}

static const lv_image_dsc_t* commandIcon(const String& name) {
    return maskImage("c:" + name, model::iconMask(name), model::iconSize);
}

static const lv_image_dsc_t* tileIcon(const String& name) {
    return maskImage("t:" + name, model::tileIconMask(name), model::tileIconSize);
}

// Tints an icon, whichever it is: a server-drawn image or a symbol label.
static void tintIcon(lv_obj_t* icon, uint32_t color) {
    if (lv_obj_check_type(icon, &lv_image_class)) {
        lv_obj_set_style_image_recolor(icon, c(color), 0);
        lv_obj_set_style_image_recolor_opa(icon, LV_OPA_COVER, 0);
    } else {
        lv_obj_set_style_text_color(icon, c(color), 0);
    }
}

static bool readOnly(const model::Tile& t) { return t.t == "sensor" || t.t == "gauge"; }

// ── Status text (the line under a tile's name) ──────────────────────────────

static String statusText(const model::Tile& t) {
    if (!model::online(t.d)) return "Offline";
    String v = model::state(t.d, t.s);
    if (t.t == "toggle") return v == "ON" ? "On" : v == "OFF" ? "Off" : "-";
    if (t.t == "dimmer") {
        int p = v.toInt();
        return v.length() == 0 ? "-" : p > 0 ? "On · " + String(p) + "%" : "Off";
    }
    if (t.t == "rgb") return model::isOn(t) ? "On" : "Off";
    if (t.t == "ac") {
        if (model::state(t.d, t.s + "/power") != "ON") return "Off";
        String temp = model::state(t.d, t.s + "/temp");
        String mode = model::state(t.d, t.s + "/mode");
        return mode + (temp.length() ? " · " + temp + "°" : "");
    }
    if (t.t == "tv") return model::isOn(t) ? "On" : "Off";
    if (v.length() == 0) return "-";
    return v + (t.unit.length() ? " " + t.unit : "");
}

// ── Sheets (long-press: dimmer level, AC settings) ──────────────────────────

static void openSheet(const model::Tile* t);

// Async: sheets close (and reopen) from their own buttons' handlers.
static void closeSheet() {
    if (s_sheet) lv_obj_delete_async(s_sheet);
    s_sheet = nullptr;
    s_sheetTile = nullptr;
    s_sheetValue = nullptr;
}

static void reopenSheet() {
    lv_async_call([](void* t) { if (t) openSheet((const model::Tile*)t); }, (void*)s_sheetTile);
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

static lv_obj_t* scrim() {
    lv_obj_t* s = box(lv_layer_top(), SW, SH, 0x000000, 0, 0);
    lv_obj_set_style_bg_opa(s, LV_OPA_60, 0);
    lv_obj_add_flag(s, LV_OBJ_FLAG_CLICKABLE);
    return s;
}

static void openSheet(const model::Tile* tp) {
    closeSheet();
    const model::Tile& t = *tp;
    s_sheetTile = tp;
    s_sheet = scrim();
    lv_obj_add_event_cb(s_sheet, [](lv_event_t* e) {
        if (lv_event_get_target(e) == lv_event_get_current_target(e)) closeSheet();
    }, LV_EVENT_CLICKED, nullptr);

    // A bottom sheet, like the app's on a phone.
    const int cardH = t.t == "ac" ? 470 : 380;
    lv_obj_t* card = box(s_sheet, SW, cardH, SURFACE, BORDER, 24);
    lv_obj_align(card, LV_ALIGN_BOTTOM_MID, 0, 24);
    lv_obj_add_flag(card, LV_OBJ_FLAG_CLICKABLE);   // taps on the card don't close it
    lv_obj_set_style_pad_all(card, 22, 0);
    lv_obj_set_style_pad_bottom(card, 46, 0);

    lv_obj_t* sw = box(card, 44, 44, ACCENT, 0, 12);
    lv_obj_t* si;
    if (const lv_image_dsc_t* d = tileIcon(t.i)) {
        si = lv_image_create(sw);
        lv_image_set_src(si, d);
    } else {
        si = label(sw, iconFor(t.t), &lv_font_montserrat_20, INK_ON_ACCENT);
    }
    tintIcon(si, INK_ON_ACCENT);
    lv_obj_center(si);
    lv_obj_t* title = label(card, t.n.c_str(), &lv_font_montserrat_28, TEXT);
    lv_label_set_long_mode(title, LV_LABEL_LONG_DOT);
    lv_obj_set_width(title, SW - 44 - 140);
    lv_obj_align(title, LV_ALIGN_TOP_LEFT, 58, 6);
    lv_obj_t* close = pillButton(card, LV_SYMBOL_CLOSE, 52, 44, false);
    lv_obj_align(close, LV_ALIGN_TOP_RIGHT, 0, 0);
    lv_obj_add_event_cb(close, [](lv_event_t*) { closeSheet(); }, LV_EVENT_CLICKED, nullptr);

    s_sheetValue = label(card, "", &lv_font_montserrat_28, TEXT);
    lv_obj_align(s_sheetValue, LV_ALIGN_TOP_MID, 0, 72);
    const int inner = SW - 44;

    if (t.t == "dimmer") {
        lv_obj_t* slider = lv_slider_create(card);
        lv_obj_set_size(slider, inner - 20, 30);
        lv_obj_align(slider, LV_ALIGN_TOP_MID, 0, 160);
        lv_slider_set_range(slider, 0, 100);
        lv_slider_set_value(slider, model::state(t.d, t.s).toInt(), LV_ANIM_OFF);
        styleSlider(slider);
        lv_obj_add_event_cb(slider, [](lv_event_t* e) {
            lv_label_set_text_fmt(s_sheetValue, "%d%%", (int)lv_slider_get_value((lv_obj_t*)lv_event_get_target(e)));
        }, LV_EVENT_VALUE_CHANGED, nullptr);
        lv_obj_add_event_cb(slider, [](lv_event_t* e) {
            if (s_sheetTile) model::setDimmer(*s_sheetTile, lv_slider_get_value((lv_obj_t*)lv_event_get_target(e)));
        }, LV_EVENT_RELEASED, nullptr);
        static const int presets[] = {0, 25, 50, 75, 100};
        const int bw = (inner - 4 * 8) / 5;
        for (int i = 0; i < 5; i++) {
            char txt[8];
            snprintf(txt, sizeof txt, "%d%%", presets[i]);
            lv_obj_t* b = pillButton(card, txt, bw, 56, false);
            lv_obj_align(b, LV_ALIGN_TOP_LEFT, i * (bw + 8), 230);
            lv_obj_add_event_cb(b, [](lv_event_t* e) {
                if (s_sheetTile) model::setDimmer(*s_sheetTile, (int)(intptr_t)lv_event_get_user_data(e));
                refreshSheet();
            }, LV_EVENT_CLICKED, (void*)(intptr_t)presets[i]);
        }
    } else if (t.t == "ac") {
        lv_obj_t* minus = pillButton(card, LV_SYMBOL_MINUS, 96, 72, false);
        lv_obj_align(minus, LV_ALIGN_TOP_LEFT, 0, 66);
        lv_obj_t* plus = pillButton(card, LV_SYMBOL_PLUS, 96, 72, false);
        lv_obj_align(plus, LV_ALIGN_TOP_RIGHT, 0, 66);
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
        lv_obj_align(modeLabel, LV_ALIGN_TOP_LEFT, 0, 162);
        static const char* modes[] = {"Cool", "Heat", "Dry", "Fan", "Auto"};
        String cur = model::state(t.d, t.s + "/mode");
        const int bw = (inner - 4 * 8) / 5;
        for (int i = 0; i < 5; i++) {
            lv_obj_t* b = pillButton(card, modes[i], bw, 52, cur == modes[i]);
            lv_obj_align(b, LV_ALIGN_TOP_LEFT, i * (bw + 8), 188);
            lv_obj_add_event_cb(b, [](lv_event_t* e) {
                if (!s_sheetTile) return;
                model::setAc(*s_sheetTile, "mode", (const char*)lv_event_get_user_data(e));
                reopenSheet();   // redraw the active segment
            }, LV_EVENT_CLICKED, (void*)modes[i]);
        }
        bool on = model::isOn(t);
        lv_obj_t* power = pillButton(card, on ? LV_SYMBOL_POWER "  Turn off" : LV_SYMBOL_POWER "  Turn on", inner, 60, on);
        lv_obj_align(power, LV_ALIGN_TOP_LEFT, 0, 272);
        lv_obj_add_event_cb(power, [](lv_event_t*) {
            if (!s_sheetTile) return;
            model::toggle(*s_sheetTile);
            reopenSheet();
        }, LV_EVENT_CLICKED, nullptr);
    }
    refreshSheet();
}

// ── Tiles ────────────────────────────────────────────────────────────────────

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
    tv.box = box(parent, TILE_W, TILE_H, SURFACE, BORDER, 16);
    lv_obj_set_style_pad_all(tv.box, 12, 0);
    lv_obj_add_flag(tv.box, LV_OBJ_FLAG_CLICKABLE);
    // Scrolling the page starts on a tile: let the drag through.
    lv_obj_add_flag(tv.box, LV_OBJ_FLAG_SCROLL_CHAIN_VER);
    lv_obj_set_style_transform_scale(tv.box, 245, LV_STATE_PRESSED);
    lv_obj_set_style_transform_pivot_x(tv.box, TILE_W / 2, 0);
    lv_obj_set_style_transform_pivot_y(tv.box, TILE_H / 2, 0);

    tv.chip = box(tv.box, 36, 36, CHIP, 0, LV_RADIUS_CIRCLE);
    lv_obj_remove_flag(tv.chip, LV_OBJ_FLAG_CLICKABLE);
    if (const lv_image_dsc_t* d = tileIcon(t.i)) {
        tv.icon = lv_image_create(tv.chip);
        lv_image_set_src(tv.icon, d);
    } else {
        tv.icon = label(tv.chip, iconFor(t.t), &lv_font_montserrat_16, TEXT2);
    }
    tintIcon(tv.icon, TEXT2);
    lv_obj_center(tv.icon);

    tv.name = label(tv.box, t.n.c_str(), &lv_font_montserrat_16, TEXT);
    lv_label_set_long_mode(tv.name, LV_LABEL_LONG_DOT);
    lv_obj_set_width(tv.name, TILE_W - 24);
    lv_obj_align(tv.name, LV_ALIGN_BOTTOM_LEFT, 0, -20);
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
        tintIcon(tv.icon, on ? INK_ON_ACCENT : TEXT2);
        lv_obj_set_style_opa(tv.box, offline ? LV_OPA_50 : LV_OPA_COVER, 0);
        String st = statusText(t);
        if (readOnly(t) && !offline) {
            // A sensor's value is the point of the tile: big, beside the chip.
            lv_obj_set_style_text_font(tv.status, &lv_font_montserrat_20, 0);
            lv_obj_set_style_text_color(tv.status, c(TEXT), 0);
            lv_obj_align(tv.status, LV_ALIGN_TOP_RIGHT, 0, 6);
        } else {
            lv_obj_set_style_text_color(tv.status, c(offline ? RECONNECTING : MUTED), 0);
        }
        lv_label_set_text(tv.status, st.c_str());
    }
}

// ── The scroll: commands, then every room ───────────────────────────────────

static lv_obj_t* grid(lv_obj_t* parent) {
    lv_obj_t* g = lv_obj_create(parent);
    lv_obj_remove_style_all(g);
    lv_obj_set_width(g, LV_PCT(100));
    lv_obj_set_height(g, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(g, LV_FLEX_FLOW_ROW_WRAP);
    lv_obj_set_style_pad_row(g, GAP, 0);
    lv_obj_set_style_pad_column(g, GAP, 0);
    lv_obj_remove_flag(g, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(g, LV_OBJ_FLAG_SCROLL_CHAIN_VER);
    return g;
}

static lv_obj_t* section(lv_obj_t* parent) {
    lv_obj_t* s = lv_obj_create(parent);
    lv_obj_remove_style_all(s);
    lv_obj_set_width(s, LV_PCT(100));
    lv_obj_set_height(s, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(s, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(s, 10, 0);
    lv_obj_remove_flag(s, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(s, LV_OBJ_FLAG_SCROLL_CHAIN_VER);
    return s;
}

static void note(lv_obj_t* parent, const char* title, const char* body) {
    label(parent, title, &lv_font_montserrat_28, TEXT);
    lv_obj_t* b = label(parent, body, &lv_font_montserrat_20, MUTED);
    lv_label_set_long_mode(b, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(b, SW - 2 * PAD);
}

static void buildSetup(lv_obj_t* col) {
    if (!s_status.provisioned) {
        note(col, "Set up this panel",
             "Scan this code with your phone's camera, or in the Nexora app: "
             "Add a Nexora product. It adds the panel to your home and shares "
             "your Wi-Fi with it.");
        // A factory-made panel: its own setup code, like a product's label
        // (/setup?c=…, which every version of the app reads). One flashed by
        // hand has none: the app's deep link to Add device for this
        // Bluetooth name instead (newer apps only).
        String link = s_status.setupUrl;
        if (!link.length()) {
            link = "com.nexora.app://add?ble=" + s_status.setupName;
            link.replace(" ", "%20");
        }
        lv_obj_t* frame = box(col, 290, 290, 0xffffff, 0, 20);
        lv_obj_set_style_margin_top(frame, 6, 0);
        lv_obj_t* qr = lv_qrcode_create(frame);
        lv_qrcode_set_size(qr, 250);
        lv_qrcode_set_dark_color(qr, c(INK_ON_ACCENT));
        lv_qrcode_set_light_color(qr, lv_color_white());
        lv_qrcode_update(qr, link.c_str(), link.length());
        lv_obj_center(qr);
        if (s_status.setupCode.length()) {
            // For a phone that can't scan: typed in Add a Nexora product.
            sectionLabel(col, "SETUP CODE");
            label(col, s_status.setupCode.c_str(), &lv_font_montserrat_28, TEXT);
        }
        String shown = "Shown in the app as " + s_status.setupName + ".";
        lv_obj_t* l = label(col, shown.c_str(), &lv_font_montserrat_16, MUTED);
        lv_label_set_long_mode(l, LV_LABEL_LONG_WRAP);
        lv_obj_set_width(l, SW - 2 * PAD);
    } else if (!s_status.server) {
        note(col, "Connecting…", s_status.wifi ? "Wi-Fi is up. Reaching the Nexora server." : "Joining your Wi-Fi.");
    } else {
        note(col, "Almost there",
             "This panel is connected. In the Nexora app, open this device and turn on "
             "Wall panel, then pick the rooms to show here.");
        String id = "Device: " + s_status.deviceId;
        label(col, id.c_str(), &lv_font_montserrat_14, FAINT);
    }
}

static void commandPills(lv_obj_t* parent) {
    lv_obj_t* g = grid(parent);
    for (size_t i = 0; i < model::commands.size(); i++) {
        const model::Command& cmd = model::commands[i];
        lv_obj_t* p = box(g, PILL_W, PILL_H, SURFACE, BORDER, 16);
        lv_obj_add_flag(p, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_add_flag(p, LV_OBJ_FLAG_SCROLL_CHAIN_VER);
        lv_obj_set_style_bg_color(p, c(SURFACE2), LV_STATE_PRESSED);

        // Icon box: the command's colour, faint, behind its icon, like the app.
        lv_obj_t* ib = box(p, 42, 42, CHIP, 0, 11);
        lv_obj_set_style_bg_color(ib, lv_color_mix(c(cmd.color), c(SURFACE), 41), 0);
        lv_obj_remove_flag(ib, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_align(ib, LV_ALIGN_LEFT_MID, 11, 0);
        if (const lv_image_dsc_t* d = commandIcon(cmd.icon)) {
            lv_obj_t* img = lv_image_create(ib);
            lv_image_set_src(img, d);
            lv_obj_set_style_image_recolor(img, c(cmd.color), 0);
            lv_obj_set_style_image_recolor_opa(img, LV_OPA_COVER, 0);
            lv_obj_center(img);
        } else {
            lv_obj_t* il = label(ib, LV_SYMBOL_PLAY, &lv_font_montserrat_16, cmd.color);
            lv_obj_center(il);
        }

        lv_obj_t* n = label(p, cmd.name.c_str(), &lv_font_montserrat_16, TEXT);
        lv_label_set_long_mode(n, LV_LABEL_LONG_DOT);
        lv_obj_set_width(n, PILL_W - 72);
        lv_obj_align(n, LV_ALIGN_LEFT_MID, 62, -10);
        size_t count = cmd.send.size() + cmd.ac.size();
        String sub = String(count) + (count == 1 ? " device" : " devices");
        lv_obj_t* s = label(p, sub.c_str(), &lv_font_montserrat_14, MUTED);
        lv_obj_align(s, LV_ALIGN_LEFT_MID, 62, 12);
        lv_obj_set_user_data(s, (void*)(intptr_t)count);

        lv_obj_add_event_cb(p, [](lv_event_t* e) {
            size_t idx = (size_t)(intptr_t)lv_event_get_user_data(e);
            if (idx >= model::commands.size()) return;
            model::runCommand(model::commands[idx]);
            // A brief "Done", like the app, then back to the device count.
            lv_obj_t* pill = (lv_obj_t*)lv_event_get_current_target(e);
            lv_obj_t* sub = lv_obj_get_child(pill, 2);
            lv_label_set_text(sub, LV_SYMBOL_OK " Done");
            lv_obj_set_style_text_color(sub, c(ONLINE), 0);
            lv_timer_t* t = lv_timer_create([](lv_timer_t* t) {
                lv_obj_t* sub = (lv_obj_t*)lv_timer_get_user_data(t);
                if (lv_obj_is_valid(sub)) {
                    int n = (int)(intptr_t)lv_obj_get_user_data(sub);
                    lv_label_set_text_fmt(sub, "%d %s", n, n == 1 ? "device" : "devices");
                    lv_obj_set_style_text_color(sub, c(MUTED), 0);
                }
                lv_timer_delete(t);
            }, 1500, sub);
            (void)t;
            refreshTiles();
        }, LV_EVENT_CLICKED, (void*)(intptr_t)i);
    }
}

static void rebuild() {
    closeSheet();
    s_tiles.clear();
    s_iconDscs.clear();
    lv_obj_clean(s_scroll);
    lv_obj_scroll_to_y(s_scroll, 0, LV_ANIM_OFF);

    if (!model::hasLayout()) {
        buildSetup(s_scroll);
        return;
    }

    lv_obj_t* home = section(s_scroll);
    if (!model::commands.empty()) {
        sectionLabel(home, "COMMANDS");
        commandPills(home);
    } else {
        lv_obj_t* l = label(home, "Mark commands \"Show on home\" in the app to put them here.", &lv_font_montserrat_16, MUTED);
        lv_label_set_long_mode(l, LV_LABEL_LONG_WRAP);
        lv_obj_set_width(l, SW - 2 * PAD);
    }

    for (size_t r = 0; r < model::rooms.size(); r++) {
        const model::Room& room = model::rooms[r];
        lv_obj_t* sec = section(s_scroll);
        lv_obj_set_style_pad_top(sec, 8, 0);
        label(sec, room.name.c_str(), &lv_font_montserrat_20, TEXT);
        if (room.tiles.empty()) {
            label(sec, "Nothing in this room yet.", &lv_font_montserrat_16, MUTED);
            continue;
        }
        lv_obj_t* g = grid(sec);
        for (const auto& t : room.tiles) addTile(g, t);
    }
    // A little room below the last room.
    lv_obj_t* spacer = lv_obj_create(s_scroll);
    lv_obj_remove_style_all(spacer);
    lv_obj_set_size(spacer, 1, 40);

    wireTiles();
    refreshTiles();
}

// ── Settings (full screen, from the gear) ───────────────────────────────────

static void refreshInfo() {
    if (!s_infoLabel) return;
    String txt = "Wi-Fi: " + String(s_status.wifi ? "connected" : "not connected");
    if (s_status.wifi) txt += "\n" + s_status.ip + "  ·  " + String(s_status.rssi) + " dBm";
    txt += "\nServer: " + String(s_status.server ? "connected" : "not connected");
    txt += "\nDevice: " + s_status.deviceId + "\nFirmware: " + s_status.version;
    lv_label_set_text(s_infoLabel, txt.c_str());
}

static void closeSettings() {
    if (s_settings) lv_obj_delete_async(s_settings);
    s_settings = nullptr;
    s_infoLabel = nullptr;
}

// "Are you sure?" over Settings: a reset can't be undone from the panel.
static void confirmFactoryReset() {
    lv_obj_t* sc = scrim();
    lv_obj_t* card = box(sc, SW - 40, 330, SURFACE, BORDER, 22);
    lv_obj_center(card);
    lv_obj_add_flag(card, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_pad_all(card, 22, 0);
    lv_obj_set_flex_flow(card, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(card, 14, 0);
    label(card, "Factory reset?", &lv_font_montserrat_28, TEXT);
    lv_obj_t* b = label(card, "The panel forgets your Wi-Fi and its Nexora login, then restarts "
                              "into setup. Remove it from your home in the app too, then set it up "
                              "again from its QR code.", &lv_font_montserrat_16, MUTED);
    lv_label_set_long_mode(b, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(b, SW - 84);
    lv_obj_t* yes = pillButton(card, LV_SYMBOL_TRASH "  Reset the panel", SW - 84, 56, false);
    lv_obj_set_style_border_color(yes, c(DANGER), 0);
    lv_obj_set_style_text_color(lv_obj_get_child(yes, 0), c(DANGER), 0);
    lv_obj_add_event_cb(yes, [](lv_event_t*) { s_factoryReset = true; }, LV_EVENT_CLICKED, nullptr);
    lv_obj_t* no = pillButton(card, "Cancel", SW - 84, 52, false);
    lv_obj_add_event_cb(no, [](lv_event_t* e) {
        lv_obj_t* scr = lv_obj_get_parent(lv_obj_get_parent((lv_obj_t*)lv_event_get_current_target(e)));
        lv_obj_delete_async(scr);
    }, LV_EVENT_CLICKED, nullptr);
}

static void openSettings() {
    closeSheet();
    closeSettings();
    s_settings = box(lv_layer_top(), SW, SH, BG, 0, 0);
    lv_obj_add_flag(s_settings, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_pad_all(s_settings, 20, 0);
    lv_obj_set_style_pad_row(s_settings, 14, 0);
    lv_obj_set_flex_flow(s_settings, LV_FLEX_FLOW_COLUMN);
    lv_obj_add_flag(s_settings, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scrollbar_mode(s_settings, LV_SCROLLBAR_MODE_OFF);

    lv_obj_t* head = lv_obj_create(s_settings);
    lv_obj_remove_style_all(head);
    lv_obj_set_size(head, LV_PCT(100), 48);
    lv_obj_t* title = label(head, "Settings", &lv_font_montserrat_28, TEXT);
    lv_obj_align(title, LV_ALIGN_LEFT_MID, 0, 0);
    lv_obj_t* done = pillButton(head, "Done", 96, 44, true);
    lv_obj_align(done, LV_ALIGN_RIGHT_MID, 0, 0);
    lv_obj_add_event_cb(done, [](lv_event_t*) { closeSettings(); }, LV_EVENT_CLICKED, nullptr);

    sectionLabel(s_settings, "BRIGHTNESS");
    lv_obj_t* slider = lv_slider_create(s_settings);
    lv_obj_set_size(slider, SW - 60, 30);
    lv_obj_set_style_margin_left(slider, 10, 0);
    lv_slider_set_range(slider, 10, 100);
    lv_slider_set_value(slider, s_brightness, LV_ANIM_OFF);
    styleSlider(slider);
    lv_obj_add_event_cb(slider, [](lv_event_t* e) {
        s_brightness = lv_slider_get_value((lv_obj_t*)lv_event_get_target(e));
        panel_hal::setBacklight(s_brightness);
    }, LV_EVENT_VALUE_CHANGED, nullptr);

    sectionLabel(s_settings, "SCREEN");
    lv_obj_t* flip = pillButton(s_settings, LV_SYMBOL_LOOP "  Flip upside down", SW - 40, 56, false);
    lv_obj_add_event_cb(flip, [](lv_event_t*) {
        s_flipped = !s_flipped;
        Preferences p;
        if (p.begin("nxpanel", false)) {
            p.putBool("flip", s_flipped);
            p.end();
        }
        panel_hal::setFlipped(s_flipped);
    }, LV_EVENT_CLICKED, nullptr);

    sectionLabel(s_settings, "CONNECTION");
    s_infoLabel = label(s_settings, "", &lv_font_montserrat_20, TEXT2);
    lv_obj_set_style_text_line_space(s_infoLabel, 6, 0);
    refreshInfo();

    lv_obj_t* setup = pillButton(s_settings, LV_SYMBOL_BLUETOOTH "  New Wi-Fi: Bluetooth setup", SW - 40, 56, false);
    lv_obj_add_event_cb(setup, [](lv_event_t*) { s_setup = true; }, LV_EVENT_CLICKED, nullptr);
    lv_obj_t* restart = pillButton(s_settings, LV_SYMBOL_REFRESH "  Restart panel", SW - 40, 56, false);
    lv_obj_add_event_cb(restart, [](lv_event_t*) { s_restart = true; }, LV_EVENT_CLICKED, nullptr);

    sectionLabel(s_settings, "RESET");
    lv_obj_t* reset = pillButton(s_settings, LV_SYMBOL_TRASH "  Factory reset", SW - 40, 56, false);
    lv_obj_set_style_text_color(lv_obj_get_child(reset, 0), c(DANGER), 0);
    lv_obj_add_event_cb(reset, [](lv_event_t*) { confirmFactoryReset(); }, LV_EVENT_CLICKED, nullptr);
}

// ── Idle dimming ─────────────────────────────────────────────────────────────

static void wake() {
    if (s_wakeShield) { lv_obj_delete_async(s_wakeShield); s_wakeShield = nullptr; }
    s_dimmed = false;
    panel_hal::setBacklight(s_brightness);
}

static void checkIdle() {
    uint32_t idle = lv_display_get_inactive_time(nullptr);
    if (!s_dimmed && idle > DIM_AFTER_MS) {
        s_dimmed = true;
        panel_hal::setBacklight(BRIGHT_DIM);
        closeSheet();
        closeSettings();
        lv_obj_scroll_to_y(s_scroll, 0, LV_ANIM_OFF);
        // The touch that wakes the panel only wakes it: it doesn't also
        // switch whatever tile was under the finger.
        s_wakeShield = box(lv_layer_sys(), SW, SH, 0x000000, 0, 0);
        lv_obj_set_style_bg_opa(s_wakeShield, LV_OPA_TRANSP, 0);
        lv_obj_add_flag(s_wakeShield, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_add_event_cb(s_wakeShield, [](lv_event_t*) { wake(); }, LV_EVENT_PRESSED, nullptr);
    }
}

// ── Frame ────────────────────────────────────────────────────────────────────

static void tickClock() {
    time_t now = time(nullptr);
    if (now < 1700000000) {
        lv_label_set_text(s_clock, "--:--");
        lv_label_set_text(s_date, "");
        return;
    }
    struct tm tm;
    localtime_r(&now, &tm);
    char buf[24];
    strftime(buf, sizeof buf, "%H:%M", &tm);
    lv_label_set_text(s_clock, buf);
    strftime(buf, sizeof buf, "%a %d %b", &tm);
    lv_label_set_text(s_date, buf);
    lv_obj_align_to(s_date, s_clock, LV_ALIGN_OUT_RIGHT_BOTTOM, 10, -3);
}

bool savedFlip() {
    Preferences p;
    if (!p.begin("nxpanel", true)) return false;
    s_flipped = p.getBool("flip", false);
    p.end();
    return s_flipped;
}

void begin() {
    lv_obj_t* scr = lv_screen_active();
    lv_obj_set_style_bg_color(scr, c(BG), 0);
    lv_obj_remove_flag(scr, LV_OBJ_FLAG_SCROLLABLE);

    lv_obj_t* bar = box(scr, SW, BAR_H, BG, 0, 0);
    s_clock = label(bar, "--:--", &lv_font_montserrat_28, TEXT);
    lv_obj_align(s_clock, LV_ALIGN_LEFT_MID, PAD, 0);
    s_date = label(bar, "", &lv_font_montserrat_16, MUTED);
    lv_obj_align_to(s_date, s_clock, LV_ALIGN_OUT_RIGHT_BOTTOM, 10, -3);
    lv_obj_set_style_border_side(bar, LV_BORDER_SIDE_BOTTOM, 0);
    lv_obj_set_style_border_width(bar, 1, 0);
    lv_obj_set_style_border_color(bar, c(HAIRLINE), 0);
    lv_obj_t* gear = box(bar, 44, 44, SURFACE, BORDER, 22);
    lv_obj_align(gear, LV_ALIGN_RIGHT_MID, -PAD + 4, 0);
    lv_obj_add_flag(gear, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_ext_click_area(gear, 8);
    lv_obj_t* gl = label(gear, LV_SYMBOL_SETTINGS, &lv_font_montserrat_20, TEXT2);
    lv_obj_center(gl);
    lv_obj_add_event_cb(gear, [](lv_event_t*) { openSettings(); }, LV_EVENT_CLICKED, nullptr);
    s_conn = label(bar, "", &lv_font_montserrat_14, MUTED);
    lv_obj_align_to(s_conn, gear, LV_ALIGN_OUT_LEFT_MID, -12, 0);
    s_dot = box(bar, 9, 9, RECONNECTING, 0, LV_RADIUS_CIRCLE);
    lv_obj_align_to(s_dot, s_conn, LV_ALIGN_OUT_LEFT_MID, -7, 0);
    s_gear = gear;

    s_scroll = lv_obj_create(scr);
    lv_obj_remove_style_all(s_scroll);
    lv_obj_set_size(s_scroll, SW, CONTENT_H);
    lv_obj_set_y(s_scroll, BAR_H);
    lv_obj_set_style_pad_all(s_scroll, PAD, 0);
    lv_obj_set_style_pad_row(s_scroll, 18, 0);
    lv_obj_set_flex_flow(s_scroll, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_scroll_dir(s_scroll, LV_DIR_VER);
    lv_obj_set_scrollbar_mode(s_scroll, LV_SCROLLBAR_MODE_OFF);

    rebuild();
#ifdef PANEL_PERF_TEST
    // Scrolls the page up and down by itself, for the [perf] log.
    lv_timer_create([](lv_timer_t*) {
        static bool down = true;
        lv_obj_scroll_to_y(s_scroll, down ? lv_obj_get_scroll_y(s_scroll) + lv_obj_get_scroll_bottom(s_scroll) : 0, LV_ANIM_ON);
        down = !down;
    }, 1200, nullptr);
#endif
    lv_timer_create([](lv_timer_t*) { tickClock(); }, 1000, nullptr);
    tickClock();
}

void update(uint32_t changes, const Status& st) {
    bool setupChanged = st.provisioned != s_status.provisioned || st.server != s_status.server ||
                        st.wifi != s_status.wifi;
    bool connChanged = setupChanged || st.ip != s_status.ip || st.rssi != s_status.rssi;
    s_status = st;

    if (changes & model::LAYOUT) {
        rebuild();
    } else if (setupChanged && !model::hasLayout()) {
        rebuild();
    } else if (changes & model::STATES) {
        refreshTiles();
        refreshSheet();
    }

    if (connChanged) {
        lv_obj_set_style_bg_color(s_dot, c(st.server ? ONLINE : RECONNECTING), 0);
        lv_label_set_text(s_conn, st.server ? "Online" : st.wifi ? "Connecting" : "No Wi-Fi");
        lv_obj_align_to(s_conn, s_gear, LV_ALIGN_OUT_LEFT_MID, -12, 0);
        lv_obj_align_to(s_dot, s_conn, LV_ALIGN_OUT_LEFT_MID, -7, 0);
        refreshInfo();
    }
    checkIdle();
}

bool restartRequested() { return s_restart; }

bool takeFactoryReset() {
    if (!s_factoryReset) return false;
    s_factoryReset = false;
    return true;
}

bool takeSetupRequest() {
    if (!s_setup) return false;
    s_setup = false;
    return true;
}

}  // namespace ui

#endif  // NEXORA_PANEL
