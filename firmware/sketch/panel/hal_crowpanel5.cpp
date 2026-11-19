// Compiled only by the panel_* envs (-DNEXORA_PANEL); other envs build the
// whole sketch dir.
#ifdef NEXORA_PANEL
// Elecrow CrowPanel 5.0" (DIS07050H): ESP32-S3 N4R8, 800x480 RGB565 TFT on
// the S3's RGB LCD peripheral, GT911 touch on I2C, PWM backlight on GPIO 2.
// Timings and pins from Elecrow's wiki for this panel; verified on a unit.
#include "hal.h"

#include <Arduino.h>
#include <Wire.h>
#include <lvgl.h>
#include <esp_heap_caps.h>
#include <esp_lcd_panel_ops.h>
#include <esp_lcd_panel_rgb.h>

namespace panel_hal {

static constexpr int PIN_BL = 2;
static constexpr int PIN_DE = 40, PIN_VSYNC = 41, PIN_HSYNC = 39, PIN_PCLK = 0;
// esp_lcd data order: D0-D4 = B0-B4, D5-D10 = G0-G5, D11-D15 = R0-R4.
static constexpr int PIN_DATA[16] = {
    8, 3, 46, 9, 1,        // B0..B4
    5, 6, 7, 15, 16, 4,    // G0..G5
    45, 48, 47, 21, 14,    // R0..R4
};
static constexpr int PIN_TOUCH_SDA = 19, PIN_TOUCH_SCL = 20, PIN_TOUCH_RST = 38;

static esp_lcd_panel_handle_t s_panel = nullptr;

static bool initPanel() {
    esp_lcd_rgb_panel_config_t cfg = {};
    cfg.clk_src = LCD_CLK_SRC_DEFAULT;
    cfg.timings.pclk_hz = 15 * 1000 * 1000;
    cfg.timings.h_res = W;
    cfg.timings.v_res = H;
    cfg.timings.hsync_pulse_width = 4;
    cfg.timings.hsync_back_porch = 43;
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
    // Bounce buffers in internal RAM: keeps the picture steady while Wi-Fi
    // competes for PSRAM bandwidth.
    cfg.bounce_buffer_size_px = 10 * W;
    cfg.dma_burst_size = 64;
    cfg.hsync_gpio_num = PIN_HSYNC;
    cfg.vsync_gpio_num = PIN_VSYNC;
    cfg.de_gpio_num = PIN_DE;
    cfg.pclk_gpio_num = PIN_PCLK;
    cfg.disp_gpio_num = -1;
    for (int i = 0; i < 16; i++) cfg.data_gpio_nums[i] = PIN_DATA[i];
    cfg.flags.fb_in_psram = 1;

    esp_err_t err = esp_lcd_new_rgb_panel(&cfg, &s_panel);
    if (err != ESP_OK) {
        Serial.printf("[panel] esp_lcd_new_rgb_panel failed: %s\n", esp_err_to_name(err));
        return false;
    }
    esp_lcd_panel_reset(s_panel);
    esp_lcd_panel_init(s_panel);
    return true;
}

static uint16_t* s_fb = nullptr;      // the panel's framebuffer (PSRAM, landscape)
static lv_display_t* s_disp = nullptr;

// Frame timing, logged every 5 s while the screen is redrawing.
static uint32_t s_flushUs = 0, s_refrUs = 0, s_frames = 0, s_refrStart = 0, s_lastLog = 0;

static void refrEvent(lv_event_t* e) {
    if (lv_event_get_code(e) == LV_EVENT_REFR_START) {
        s_refrStart = micros();
        return;
    }
    s_refrUs += micros() - s_refrStart;
    s_frames++;
    uint32_t now = millis();
    if (now - s_lastLog >= 5000) {
        if (s_frames > 20) {
            Serial.printf("[perf] %lu frames in %lus: %.1f fps, frame %lu us (flush %lu us)\n",
                          (unsigned long)s_frames, (unsigned long)((now - s_lastLog) / 1000),
                          s_frames * 1000.0f / (now - s_lastLog), (unsigned long)(s_refrUs / s_frames),
                          (unsigned long)(s_flushUs / s_frames));
        }
        s_lastLog = now;
        s_frames = s_refrUs = s_flushUs = 0;
    }
}

// LVGL renders portrait strips; the panel scans landscape. Each strip is
// rotated straight into the framebuffer in one pass, walking the framebuffer
// row by row (sequential writes to PSRAM) and the strip by column (strided
// reads from internal RAM). The LCD's bounce buffers read the framebuffer
// through the cache, so no write-back is needed. Mapping as
// lv_display_rotate_area: at 90, (x, y) -> (y, H-1-x); at 270, (x, y) -> (W-1-y, x).
static void flushCb(lv_display_t* disp, const lv_area_t* area, uint8_t* px) {
    uint32_t t0 = micros();
    const uint16_t* src = (const uint16_t*)px;
    const int32_t w = lv_area_get_width(area);
    const int32_t x1 = area->x1, x2 = area->x2, y1 = area->y1, y2 = area->y2;
    lv_display_rotation_t rot = lv_display_get_rotation(disp);
    if (rot == LV_DISPLAY_ROTATION_90) {
        for (int32_t lx = x2; lx >= x1; lx--) {              // physical rows, top down
            uint16_t* dst = s_fb + (size_t)(H - 1 - lx) * W + y1;
            const uint16_t* col = src + (lx - x1);
            for (int32_t ly = y1; ly <= y2; ly++, col += w) *dst++ = *col;
        }
    } else if (rot == LV_DISPLAY_ROTATION_270) {
        for (int32_t lx = x1; lx <= x2; lx++) {
            uint16_t* dst = s_fb + (size_t)lx * W + (W - 1 - y2);
            const uint16_t* col = src + (size_t)(y2 - y1) * w + (lx - x1);
            for (int32_t ly = y2; ly >= y1; ly--, col -= w) *dst++ = *col;
        }
    } else {
        esp_lcd_panel_draw_bitmap(s_panel, x1, y1, x2 + 1, y2 + 1, px);
    }
    s_flushUs += micros() - t0;
    lv_display_flush_ready(disp);
}

// ── GT911 ────────────────────────────────────────────────────────────────────
static uint8_t s_gt = 0;
static uint16_t s_maxX = W, s_maxY = H;
static int16_t s_rawX = -1, s_rawY = -1;

static bool gtRead(uint16_t reg, uint8_t* buf, size_t n) {
    Wire.beginTransmission(s_gt);
    Wire.write(reg >> 8);
    Wire.write(reg & 0xff);
    if (Wire.endTransmission(false) != 0) return false;
    if (Wire.requestFrom((int)s_gt, (int)n) != (int)n) return false;
    for (size_t i = 0; i < n; i++) buf[i] = Wire.read();
    return true;
}

static void gtClear() {
    Wire.beginTransmission(s_gt);
    Wire.write(0x81);
    Wire.write(0x4E);
    Wire.write(0);
    Wire.endTransmission();
}

static void initTouch() {
    pinMode(PIN_TOUCH_RST, OUTPUT);
    digitalWrite(PIN_TOUCH_RST, LOW);
    delay(10);
    digitalWrite(PIN_TOUCH_RST, HIGH);
    delay(60);
    Wire.begin(PIN_TOUCH_SDA, PIN_TOUCH_SCL, 400000);
    for (uint8_t a : {0x5D, 0x14}) {
        Wire.beginTransmission(a);
        if (Wire.endTransmission() == 0) { s_gt = a; break; }
    }
    if (!s_gt) {
        Serial.println("[panel] GT911 touch not found");
        return;
    }
    uint8_t res[4];
    if (gtRead(0x8048, res, 4)) {
        uint16_t mx = res[0] | (res[1] << 8), my = res[2] | (res[3] << 8);
        if (mx && my) { s_maxX = mx; s_maxY = my; }
    }
}

static void touchCb(lv_indev_t*, lv_indev_data_t* data) {
    static int32_t x = 0, y = 0;
    static bool down = false;
    uint8_t status;
    if (s_gt && gtRead(0x814E, &status, 1) && (status & 0x80)) {
        uint8_t n = status & 0x0f;
        uint8_t p[7];
        if (n > 0 && gtRead(0x814F, p, 7)) {
            s_rawX = p[1] | (p[2] << 8);
            s_rawY = p[3] | (p[4] << 8);
            x = constrain((int32_t)s_rawX * W / s_maxX, 0, W - 1);
            y = constrain((int32_t)s_rawY * H / s_maxY, 0, H - 1);
        }
        down = n > 0;
        gtClear();
    }
    data->point.x = x;
    data->point.y = y;
    data->state = down ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
}

// ── Public ───────────────────────────────────────────────────────────────────

bool begin(bool flipped) {
    ledcAttach(PIN_BL, 5000, 8);
    setBacklight(0);
    if (!initPanel()) return false;
    initTouch();

    lv_init();
    lv_tick_set_cb([]() -> uint32_t { return millis(); });
    lv_display_t* disp = lv_display_create(W, H);
    lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
    void* fb = nullptr;
    if (esp_lcd_rgb_panel_get_frame_buffer(s_panel, 1, &fb) != ESP_OK || !fb) {
        Serial.println("[panel] no framebuffer");
        return false;
    }
    s_fb = (uint16_t*)fb;
    // Two partial buffers in internal RAM (not PSRAM, which the panel's DMA
    // is busy reading): 24 landscape lines' worth each. Bluetooth setup and
    // Wi-Fi need the rest of internal RAM.
    const size_t bytes = W * 24 * 2;
    void* b1 = heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    void* b2 = heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!b1 || !b2) {
        Serial.println("[panel] draw buffers didn't fit in internal RAM");
        return false;
    }
    lv_display_set_buffers(disp, b1, b2, bytes, LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(disp, flushCb);
    s_disp = disp;
    lv_display_add_event_cb(disp, refrEvent, LV_EVENT_REFR_START, nullptr);
    lv_display_add_event_cb(disp, refrEvent, LV_EVENT_REFR_READY, nullptr);
    setFlipped(flipped);   // portrait: LVGL then lays out 480x800

    lv_indev_t* indev = lv_indev_create();
    lv_indev_set_type(indev, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(indev, touchCb);
    return true;
}

void setFlipped(bool flipped) {
    if (!s_disp) return;
    // Touch follows: LVGL rotates pointer input with the display.
    // Not flipped: the USB-C at the top, as the panel hangs on the wall.
#ifdef PANEL_NO_ROTATE
    (void)flipped;   // measurement build only
#else
    lv_display_set_rotation(s_disp, flipped ? LV_DISPLAY_ROTATION_90 : LV_DISPLAY_ROTATION_270);
#endif
    lv_obj_invalidate(lv_screen_active());
}

void setBacklight(uint8_t percent) {
    ledcWrite(PIN_BL, (uint32_t)min<uint8_t>(percent, 100) * 255 / 100);
}

bool touchFound() { return s_gt != 0; }

void lastRawTouch(int16_t& x, int16_t& y) {
    x = s_rawX;
    y = s_rawY;
}

}  // namespace panel_hal

#endif  // NEXORA_PANEL
