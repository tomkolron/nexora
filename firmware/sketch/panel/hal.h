// Board layer for the wall panel: the display, touch and backlight, behind
// one interface so another board only needs another hal_*.cpp
// (docs/plan-wall-panel.md §10). Today: Elecrow CrowPanel 5.0" (DIS07050H).
#pragma once
#include <stdint.h>

namespace panel_hal {

constexpr int W = 800;
constexpr int H = 480;

// Brings up the RGB panel, the touch controller and LVGL (display + pointer
// input). Leaves the backlight off; call setBacklight once something is drawn.
// False if the panel couldn't start.
bool begin();

void setBacklight(uint8_t percent);

// Raw touch state, for diagnostics.
bool touchFound();
void lastRawTouch(int16_t& x, int16_t& y);

}  // namespace panel_hal
