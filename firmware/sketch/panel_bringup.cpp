// CrowPanel 5" bring-up (wall panel plan, phase P1).
//
// Not a Nexora image: no MQTT, no setup, no OTA. It proves the board works:
//   - the RGB display (colour bars show whether the R/G/B pins are in order),
//   - GT911 touch (a dot follows your finger, raw + mapped coordinates shown),
//   - the backlight PWM (slider),
//   - LVGL frame rate, with and without Wi-Fi traffic (overlay bottom right).
//
//   pio run -e panel_bringup_crowpanel_5 -t upload && pio device monitor
//
// Wi-Fi stress test (optional): build with
//   PLATFORMIO_BUILD_FLAGS='-DPANEL_WIFI_SSID=\"name\" -DPANEL_WIFI_PASS=\"pass\"'
// and press "Wi-Fi load" on screen: core 0 downloads in a loop while you watch
// for drift/tearing and the fps number.
//
// Pins are from Elecrow's 5.0" (DIS07050H) examples. Anything marked VERIFY is
// unconfirmed on a real unit; serial output tells you what the board reports.

#include <Arduino.h>
#include <Wire.h>
#include <lvgl.h>
#include <esp_lcd_panel_ops.h>
#include <esp_lcd_panel_rgb.h>
#include <esp_heap_caps.h>

#if defined(PANEL_WIFI_SSID)
#include <WiFi.h>
#include <HTTPClient.h>
#endif

// ── Board ────────────────────────────────────────────────────────────────────
static constexpr int W = 800;
static constexpr int H = 480;

static constexpr int PIN_BL = 2;
static constexpr int PIN_DE = 40, PIN_VSYNC = 41, PIN_HSYNC = 39, PIN_PCLK = 0;
// esp_lcd data order: D0-D4 = B0-B4, D5-D10 = G0-G5, D11-D15 = R0-R4.
static constexpr int PIN_DATA[16] = {
    8, 3, 46, 9, 1,        // B0..B4
    5, 6, 7, 15, 16, 4,    // G0..G5
    45, 48, 47, 21, 14,    // R0..R4
};
static constexpr uint32_t PCLK_HZ = 15 * 1000 * 1000;

static constexpr int PIN_TOUCH_SDA = 19, PIN_TOUCH_SCL = 20;
static constexpr int PIN_TOUCH_RST = 38;   // VERIFY: -1 if the touch has no reset line
// Touch orientation fixes, if the dot doesn't follow the finger.
#ifndef TOUCH_SWAP_XY
#define TOUCH_SWAP_XY 0
#endif
#ifndef TOUCH_INVERT_X
#define TOUCH_INVERT_X 0
#endif
#ifndef TOUCH_INVERT_Y
#define TOUCH_INVERT_Y 0
#endif

// ── Display ──────────────────────────────────────────────────────────────────
static esp_lcd_panel_handle_t panel = nullptr;

static bool initPanel() {
    esp_lcd_rgb_panel_config_t cfg = {};
    cfg.clk_src = LCD_CLK_SRC_DEFAULT;
    cfg.timings.pclk_hz = PCLK_HZ;
    cfg.timings.h_res = W;
    cfg.timings.v_res = H;
    cfg.timings.hsync_pulse_width = 4;
    cfg.timings.hsync_back_porch = 43;   // Elecrow wiki values for the 5.0" (DIS07050H)
    cfg.timings.hsync_front_porch = 8;
    cfg.timings.vsync_pulse_width = 4;
    cfg.timings.vsync_back_porch = 12;
    cfg.timings.vsync_front_porch = 8;
    cfg.timings.flags.hsync_idle_low = 1;
    cfg.timings.flags.vsync_idle_low = 1;
    cfg.timings.flags.pclk_active_neg = 1;
    cfg.data_width = 16;
    cfg.bits_per_pixel = 16;
    cfg.num_fbs = 1;
    // Bounce buffers in internal RAM: the fix for drift while Wi-Fi hammers PSRAM.
    cfg.bounce_buffer_size_px = 10 * W;
    cfg.dma_burst_size = 64;
    cfg.hsync_gpio_num = PIN_HSYNC;
    cfg.vsync_gpio_num = PIN_VSYNC;
    cfg.de_gpio_num = PIN_DE;
    cfg.pclk_gpio_num = PIN_PCLK;
    cfg.disp_gpio_num = -1;
    for (int i = 0; i < 16; i++) cfg.data_gpio_nums[i] = PIN_DATA[i];
    cfg.flags.fb_in_psram = 1;

    esp_err_t err = esp_lcd_new_rgb_panel(&cfg, &panel);
    if (err != ESP_OK) {
        Serial.printf("[panel] esp_lcd_new_rgb_panel failed: %s\n", esp_err_to_name(err));
        return false;
    }
    esp_lcd_panel_reset(panel);
    esp_lcd_panel_init(panel);
    return true;
}

static void flushCb(lv_display_t* disp, const lv_area_t* a, uint8_t* px) {
    // Copies the rendered strip into the PSRAM framebuffer the RGB DMA scans out.
    esp_lcd_panel_draw_bitmap(panel, a->x1, a->y1, a->x2 + 1, a->y2 + 1, px);
    lv_display_flush_ready(disp);
}

static void setBacklight(uint8_t percent) {
    ledcWrite(PIN_BL, (uint32_t)percent * 255 / 100);
}

// ── GT911 touch ──────────────────────────────────────────────────────────────
static uint8_t gtAddr = 0;
static uint16_t gtMaxX = W, gtMaxY = H;
static int16_t lastRawX = -1, lastRawY = -1;

static bool gtRead(uint16_t reg, uint8_t* buf, size_t n) {
    Wire.beginTransmission(gtAddr);
    Wire.write(reg >> 8);
    Wire.write(reg & 0xff);
    if (Wire.endTransmission(false) != 0) return false;
    if (Wire.requestFrom((int)gtAddr, (int)n) != (int)n) return false;
    for (size_t i = 0; i < n; i++) buf[i] = Wire.read();
    return true;
}

static void gtWrite8(uint16_t reg, uint8_t v) {
    Wire.beginTransmission(gtAddr);
    Wire.write(reg >> 8);
    Wire.write(reg & 0xff);
    Wire.write(v);
    Wire.endTransmission();
}

static void initTouch() {
    if (PIN_TOUCH_RST >= 0) {
        pinMode(PIN_TOUCH_RST, OUTPUT);
        digitalWrite(PIN_TOUCH_RST, LOW);
        delay(10);
        digitalWrite(PIN_TOUCH_RST, HIGH);
        delay(60);
    }
    Wire.begin(PIN_TOUCH_SDA, PIN_TOUCH_SCL, 400000);

    Serial.print("[i2c] devices:");
    for (uint8_t a = 1; a < 127; a++) {
        Wire.beginTransmission(a);
        if (Wire.endTransmission() == 0) Serial.printf(" 0x%02X", a);
    }
    Serial.println();

    for (uint8_t a : {0x5D, 0x14}) {
        Wire.beginTransmission(a);
        if (Wire.endTransmission() == 0) { gtAddr = a; break; }
    }
    if (!gtAddr) {
        Serial.println("[touch] GT911 not found at 0x5D or 0x14");
        return;
    }
    uint8_t id[4] = {0}, res[4] = {0};
    gtRead(0x8140, id, 4);
    if (gtRead(0x8048, res, 4)) {
        uint16_t mx = res[0] | (res[1] << 8), my = res[2] | (res[3] << 8);
        if (mx && my) { gtMaxX = mx; gtMaxY = my; }
    }
    Serial.printf("[touch] GT911 at 0x%02X, product '%.4s', config resolution %ux%u\n",
                  gtAddr, (const char*)id, gtMaxX, gtMaxY);
}

static void touchCb(lv_indev_t*, lv_indev_data_t* data) {
    data->state = LV_INDEV_STATE_RELEASED;
    if (!gtAddr) return;
    uint8_t status;
    if (!gtRead(0x814E, &status, 1)) return;
    static int32_t lastX = 0, lastY = 0;
    static bool down = false;
    if (status & 0x80) {
        uint8_t points = status & 0x0f;
        if (points > 0) {
            uint8_t p[7];
            if (gtRead(0x814F, p, 7)) {
                int32_t x = p[1] | (p[2] << 8);
                int32_t y = p[3] | (p[4] << 8);
                lastRawX = x; lastRawY = y;
                uint16_t mx = gtMaxX, my = gtMaxY;
                if (TOUCH_SWAP_XY) { std::swap(x, y); std::swap(mx, my); }
                x = x * W / mx;
                y = y * H / my;
                if (TOUCH_INVERT_X) x = W - 1 - x;
                if (TOUCH_INVERT_Y) y = H - 1 - y;
                lastX = constrain(x, 0, W - 1);
                lastY = constrain(y, 0, H - 1);
            }
        }
        down = points > 0;
        gtWrite8(0x814E, 0);
    }
    data->point.x = lastX;
    data->point.y = lastY;
    data->state = down ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
}

// ── Optional Wi-Fi load on core 0 ────────────────────────────────────────────
static volatile bool wifiLoad = false;
static volatile uint32_t wifiBytes = 0;

#if defined(PANEL_WIFI_SSID)
static void wifiTask(void*) {
    WiFi.mode(WIFI_STA);
    WiFi.begin(PANEL_WIFI_SSID, PANEL_WIFI_PASS);
    while (WiFi.status() != WL_CONNECTED) vTaskDelay(pdMS_TO_TICKS(250));
    Serial.printf("[wifi] connected, ip %s\n", WiFi.localIP().toString().c_str());
    static uint8_t buf[4096];
    for (;;) {
        if (!wifiLoad) { vTaskDelay(pdMS_TO_TICKS(200)); continue; }
        HTTPClient http;
        http.begin("http://speedtest.tele2.net/10MB.zip");
        if (http.GET() == 200) {
            WiFiClient* s = http.getStreamPtr();
            while (wifiLoad && http.connected()) {
                int n = s->readBytes(buf, sizeof buf);
                if (n <= 0) break;
                wifiBytes += n;
            }
        }
        http.end();
    }
}
#endif

// ── UI ───────────────────────────────────────────────────────────────────────
static lv_obj_t* touchDot;
static lv_obj_t* touchLabel;
static lv_obj_t* statsLabel;

static void buildUi() {
    lv_obj_t* scr = lv_screen_active();
    lv_obj_set_style_bg_color(scr, lv_color_hex(0x151419), 0);   // app bg token
    lv_obj_remove_flag(scr, LV_OBJ_FLAG_SCROLLABLE);

    lv_obj_t* title = lv_label_create(scr);
    lv_label_set_text(title, "Nexora panel bring-up");
    lv_obj_set_style_text_font(title, &lv_font_montserrat_28, 0);
    lv_obj_set_style_text_color(title, lv_color_hex(0xb197fc), 0);  // accent token
    lv_obj_align(title, LV_ALIGN_TOP_LEFT, 20, 14);

    // Colour bars: pure R, G, B, white, then a grey ramp. A wrong data-pin
    // order shows up as swapped or missing colours; banding in the ramp means
    // a dead bit.
    const uint32_t bars[] = {0xff0000, 0x00ff00, 0x0000ff, 0xffffff, 0xffff00, 0x00ffff, 0xff00ff};
    for (int i = 0; i < 7; i++) {
        lv_obj_t* b = lv_obj_create(scr);
        lv_obj_remove_style_all(b);
        lv_obj_set_size(b, 60, 60);
        lv_obj_set_style_bg_opa(b, LV_OPA_COVER, 0);
        lv_obj_set_style_bg_color(b, lv_color_hex(bars[i]), 0);
        lv_obj_set_pos(b, 20 + i * 66, 60);
    }
    lv_obj_t* ramp = lv_obj_create(scr);
    lv_obj_remove_style_all(ramp);
    lv_obj_set_size(ramp, 456, 30);
    lv_obj_set_pos(ramp, 20, 130);
    lv_obj_set_style_bg_opa(ramp, LV_OPA_COVER, 0);
    lv_obj_set_style_bg_color(ramp, lv_color_black(), 0);
    lv_obj_set_style_bg_grad_color(ramp, lv_color_white(), 0);
    lv_obj_set_style_bg_grad_dir(ramp, LV_GRAD_DIR_HOR, 0);

    // Backlight slider.
    lv_obj_t* blLabel = lv_label_create(scr);
    lv_label_set_text(blLabel, "Backlight");
    lv_obj_set_pos(blLabel, 20, 185);
    lv_obj_t* slider = lv_slider_create(scr);
    lv_obj_set_size(slider, 300, 24);
    lv_obj_set_pos(slider, 140, 185);
    lv_slider_set_range(slider, 5, 100);
    lv_slider_set_value(slider, 100, LV_ANIM_OFF);
    lv_obj_add_event_cb(slider, [](lv_event_t* e) {
        setBacklight(lv_slider_get_value((lv_obj_t*)lv_event_get_target(e)));
    }, LV_EVENT_VALUE_CHANGED, nullptr);

    // A toggle that looks like an app tile, to check tap reliability.
    lv_obj_t* tile = lv_button_create(scr);
    lv_obj_set_size(tile, 164, 150);
    lv_obj_set_pos(tile, 20, 240);
    lv_obj_add_flag(tile, LV_OBJ_FLAG_CHECKABLE);
    lv_obj_set_style_radius(tile, 18, 0);
    lv_obj_set_style_bg_color(tile, lv_color_hex(0x1c1b21), 0);
    lv_obj_set_style_bg_color(tile, lv_color_hex(0x3d3550), LV_STATE_CHECKED);
    lv_obj_set_style_border_width(tile, 1, 0);
    lv_obj_set_style_border_color(tile, lv_color_hex(0x2d2c33), 0);
    lv_obj_set_style_border_color(tile, lv_color_hex(0x6a5c94), LV_STATE_CHECKED);
    lv_obj_t* tl = lv_label_create(tile);
    lv_label_set_text(tl, LV_SYMBOL_POWER "\n\nLamp\nOff");
    lv_obj_align(tl, LV_ALIGN_TOP_LEFT, 0, 0);
    lv_obj_add_event_cb(tile, [](lv_event_t* e) {
        lv_obj_t* t = (lv_obj_t*)lv_event_get_target(e);
        bool on = lv_obj_has_state(t, LV_STATE_CHECKED);
        lv_label_set_text(lv_obj_get_child(t, 0), on ? LV_SYMBOL_POWER "\n\nLamp\nOn" : LV_SYMBOL_POWER "\n\nLamp\nOff");
    }, LV_EVENT_VALUE_CHANGED, nullptr);

    // Wi-Fi load toggle.
    lv_obj_t* wifiBtn = lv_button_create(scr);
    lv_obj_set_size(wifiBtn, 200, 70);
    lv_obj_set_pos(wifiBtn, 200, 240);
    lv_obj_add_flag(wifiBtn, LV_OBJ_FLAG_CHECKABLE);
    lv_obj_t* wl = lv_label_create(wifiBtn);
#if defined(PANEL_WIFI_SSID)
    lv_label_set_text(wl, LV_SYMBOL_WIFI " Wi-Fi load");
#else
    lv_label_set_text(wl, "No Wi-Fi in build");
    lv_obj_add_state(wifiBtn, LV_STATE_DISABLED);
#endif
    lv_obj_center(wl);
    lv_obj_add_event_cb(wifiBtn, [](lv_event_t* e) {
        wifiLoad = lv_obj_has_state((lv_obj_t*)lv_event_get_target(e), LV_STATE_CHECKED);
    }, LV_EVENT_VALUE_CHANGED, nullptr);

    // A bar that sweeps forever, so the screen redraws every frame (fps test,
    // and tearing shows up as a broken edge).
    lv_obj_t* sweep = lv_obj_create(scr);
    lv_obj_remove_style_all(sweep);
    lv_obj_set_size(sweep, 40, 70);
    lv_obj_set_style_bg_opa(sweep, LV_OPA_COVER, 0);
    lv_obj_set_style_bg_color(sweep, lv_color_hex(0xb197fc), 0);
    lv_obj_set_y(sweep, 330);
    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, sweep);
    lv_anim_set_values(&a, 200, 760);
    lv_anim_set_duration(&a, 1500);
    lv_anim_set_playback_duration(&a, 1500);
    lv_anim_set_repeat_count(&a, LV_ANIM_REPEAT_INFINITE);
    lv_anim_set_exec_cb(&a, [](void* o, int32_t v) { lv_obj_set_x((lv_obj_t*)o, v); });
    lv_anim_start(&a);

    statsLabel = lv_label_create(scr);
    lv_obj_set_style_text_font(statsLabel, &lv_font_montserrat_14, 0);
    lv_obj_set_pos(statsLabel, 500, 60);

    touchLabel = lv_label_create(scr);
    lv_obj_set_style_text_font(touchLabel, &lv_font_montserrat_14, 0);
    lv_obj_set_pos(touchLabel, 500, 160);
    lv_label_set_text(touchLabel, "Touch: -");

    touchDot = lv_obj_create(scr);
    lv_obj_remove_style_all(touchDot);
    lv_obj_set_size(touchDot, 30, 30);
    lv_obj_set_style_radius(touchDot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_opa(touchDot, LV_OPA_70, 0);
    lv_obj_set_style_bg_color(touchDot, lv_color_hex(0xffffff), 0);
    lv_obj_add_flag(touchDot, (lv_obj_flag_t)(LV_OBJ_FLAG_HIDDEN | LV_OBJ_FLAG_IGNORE_LAYOUT));
    lv_obj_remove_flag(touchDot, LV_OBJ_FLAG_CLICKABLE);
}

static void statsTimer(lv_timer_t*) {
    static uint32_t lastBytes = 0;
    uint32_t b = wifiBytes;
    lv_label_set_text_fmt(statsLabel,
        "Internal free: %u KB\nPSRAM free: %u KB\nWi-Fi: %u KB/s",
        (unsigned)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024),
        (unsigned)(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / 1024),
        (unsigned)((b - lastBytes) / 1024));
    lastBytes = b;
}

// ── Arduino ──────────────────────────────────────────────────────────────────
void setup() {
    Serial.begin(115200);
    delay(200);
    Serial.printf("\n[boot] Nexora panel bring-up. Flash %u MB, PSRAM %u KB\n",
                  (unsigned)(ESP.getFlashChipSize() >> 20), (unsigned)(ESP.getPsramSize() >> 10));
    if (!psramFound()) Serial.println("[boot] WARNING: no PSRAM; the framebuffer won't fit");

    ledcAttach(PIN_BL, 5000, 8);
    setBacklight(0);   // keep dark until the first frame is drawn

    if (!initPanel()) return;
    initTouch();

    lv_init();
    lv_tick_set_cb([]() -> uint32_t { return millis(); });

    lv_display_t* disp = lv_display_create(W, H);
    lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
    // Two partial buffers in internal RAM (plan §3), not full frames in PSRAM.
    const size_t bufBytes = W * 40 * 2;
    void* b1 = heap_caps_malloc(bufBytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    void* b2 = heap_caps_malloc(bufBytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!b1 || !b2) Serial.println("[lvgl] WARNING: draw buffers didn't fit in internal RAM");
    lv_display_set_buffers(disp, b1, b2, bufBytes, LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(disp, flushCb);

    lv_indev_t* indev = lv_indev_create();
    lv_indev_set_type(indev, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(indev, touchCb);

    buildUi();
    lv_timer_create(statsTimer, 1000, nullptr);
    lv_timer_handler();
    setBacklight(100);

#if defined(PANEL_WIFI_SSID)
    xTaskCreatePinnedToCore(wifiTask, "wifi_load", 6144, nullptr, 1, nullptr, 0);
#endif
    Serial.println("[boot] ready");
}

void loop() {
    // Arduino's loop task runs on core 1; Wi-Fi stays on core 0.
    lv_timer_handler();

    lv_indev_t* indev = lv_indev_get_next(nullptr);
    if (indev && lv_indev_get_state(indev) == LV_INDEV_STATE_PRESSED) {
        lv_point_t p;
        lv_indev_get_point(indev, &p);
        lv_obj_remove_flag(touchDot, LV_OBJ_FLAG_HIDDEN);
        lv_obj_set_pos(touchDot, p.x - 15, p.y - 15);
        lv_label_set_text_fmt(touchLabel, "Touch: %d, %d\nraw: %d, %d",
                              (int)p.x, (int)p.y, lastRawX, lastRawY);
    } else {
        lv_obj_add_flag(touchDot, LV_OBJ_FLAG_HIDDEN);
    }
    delay(2);
}
