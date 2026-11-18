// Board layer for the wall panel: the display, touch and backlight, behind
// one interface so another board only needs another hal_*.cpp
// (docs/plan-wall-panel.md §10). Today: Elecrow CrowPanel 5.0" (DIS07050H).
#pragma once
#include <stdint.h>

namespace panel_hal {

// The panel itself (landscape).
constexpr int W = 800;
constexpr int H = 480;
// What the UI draws on: portrait, rotated in software in the flush.
constexpr int UI_W = 480;
constexpr int UI_H = 800;

// Brings up the RGB panel, the touch controller and LVGL (display + pointer
// input). Leaves the backlight off; call setBacklight once something is drawn.
// False if the panel couldn't start.
// `flipped`: portrait the other way up (the USB-C at the other end).
bool begin(bool flipped);
void setFlipped(bool flipped);

void setBacklight(uint8_t percent);

// Raw touch state, for diagnostics.
bool touchFound();
void lastRawTouch(int16_t& x, int16_t& y);

}  // namespace panel_hal
