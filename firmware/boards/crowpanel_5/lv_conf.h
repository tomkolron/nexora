// LVGL 9 config for the CrowPanel 5" wall panel (800x480, RGB565).
// Only the settings that differ from LVGL's defaults are here; lv_conf_internal.h
// fills in the rest. Picked up via -DLV_CONF_INCLUDE_SIMPLE and -I boards/crowpanel_5.
#ifndef LV_CONF_H
#define LV_CONF_H

#define LV_COLOR_DEPTH 16

// Use the C heap. On the S3 with PSRAM, large allocations land in PSRAM
// (CONFIG_SPIRAM_USE_MALLOC), which is where LVGL's object memory should live.
#define LV_USE_STDLIB_MALLOC  LV_STDLIB_CLIB
#define LV_USE_STDLIB_STRING  LV_STDLIB_CLIB
#define LV_USE_STDLIB_SPRINTF LV_STDLIB_CLIB

#define LV_DEF_REFR_PERIOD 16   // ms; aim for ~60 fps, the panel itself scans at ~30
#define LV_DPI_DEF 160

// Frame-rate / CPU overlay, used to check the bring-up target (steady 30+ fps).
#define LV_USE_SYSMON 1
#define LV_USE_PERF_MONITOR 1
#define LV_USE_PERF_MONITOR_POS LV_ALIGN_BOTTOM_RIGHT
#define LV_USE_MEM_MONITOR 1
#define LV_USE_MEM_MONITOR_POS LV_ALIGN_BOTTOM_LEFT

#define LV_USE_LOG 1
#define LV_LOG_LEVEL LV_LOG_LEVEL_WARN
#define LV_LOG_PRINTF 1

// Bring-up only uses the built-in Montserrat. The app fonts (Bricolage, Onest,
// Geist Mono) come in P0/P2 as lv_font_conv subsets.
#define LV_FONT_MONTSERRAT_14 1
#define LV_FONT_MONTSERRAT_20 1
#define LV_FONT_MONTSERRAT_28 1
#define LV_FONT_MONTSERRAT_48 1
#define LV_FONT_DEFAULT &lv_font_montserrat_20

#define LV_USE_THEME_DEFAULT 1
#define LV_THEME_DEFAULT_DARK 1
#endif  // LV_CONF_H
