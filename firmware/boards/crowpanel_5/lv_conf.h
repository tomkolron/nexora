// LVGL 9 config for the CrowPanel 5" wall panel (800x480, RGB565).
// Only the settings that differ from LVGL's defaults are here; lv_conf_internal.h
// fills in the rest. Picked up via -DLV_CONF_INCLUDE_SIMPLE and -I boards/crowpanel_5.
#ifndef LV_CONF_H
#define LV_CONF_H

#define LV_COLOR_DEPTH 16

// LVGL's objects in a pool of its own in PSRAM. On the C heap, its many small
// allocations landed in internal RAM, which Wi-Fi needs (the panel ran out).
#define LV_USE_STDLIB_MALLOC  LV_STDLIB_BUILTIN
#define LV_MEM_SIZE (512 * 1024)
#define LV_MEM_POOL_INCLUDE <esp_heap_caps.h>
#define LV_MEM_POOL_ALLOC(size) heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
#define LV_USE_STDLIB_STRING  LV_STDLIB_CLIB
#define LV_USE_STDLIB_SPRINTF LV_STDLIB_CLIB

#define LV_DEF_REFR_PERIOD 16   // ms; aim for ~60 fps, the panel itself scans at ~30
#define LV_DPI_DEF 160

// Flash is tight (4 MB, two OTA slots): everything the panel doesn't draw is off.
#define LV_USE_SYSMON 0
#define LV_USE_LOG 0

#define LV_USE_ANIMIMG 0
#define LV_USE_ARC 0
#define LV_USE_BUTTONMATRIX 0
#define LV_USE_CALENDAR 0
#define LV_USE_CANVAS 1   // the QR code draws on one
#define LV_USE_CHART 0
#define LV_USE_CHECKBOX 0
#define LV_USE_DROPDOWN 0
#define LV_USE_IMAGEBUTTON 0
#define LV_USE_KEYBOARD 0
#define LV_USE_LED 0
#define LV_USE_LINE 0
#define LV_USE_LIST 0
#define LV_USE_MENU 0
#define LV_USE_MSGBOX 0
#define LV_USE_ROLLER 0
#define LV_USE_SCALE 0
#define LV_USE_SPAN 0
#define LV_USE_SPINBOX 0
#define LV_USE_SPINNER 0
#define LV_USE_SWITCH 0
#define LV_USE_TABLE 0
#define LV_USE_TABVIEW 0
#define LV_USE_TEXTAREA 0
#define LV_USE_TILEVIEW 0
#define LV_USE_WIN 0
#define LV_USE_THEME_SIMPLE 0
#define LV_USE_THEME_MONO 0
#define LV_USE_OBSERVER 0
#define LV_USE_SNAPSHOT 0
#define LV_USE_FRAGMENT 0
#define LV_USE_IMGFONT 0
#define LV_USE_GRID 0
#define LV_USE_QRCODE 1   // the setup screen's QR code
#define LV_USE_FLOAT 0
#define LV_USE_MATRIX 0
#define LV_USE_DRAW_SW_COMPLEX_GRADIENTS 0

// Bring-up only uses the built-in Montserrat. The app fonts (Bricolage, Onest,
// Geist Mono) come in P0/P2 as lv_font_conv subsets.
#define LV_FONT_MONTSERRAT_14 1
#define LV_FONT_MONTSERRAT_16 1
#define LV_FONT_MONTSERRAT_20 1
#define LV_FONT_MONTSERRAT_28 1
#define LV_FONT_MONTSERRAT_40 0
#define LV_FONT_DEFAULT &lv_font_montserrat_20

#define LV_USE_THEME_DEFAULT 1
#define LV_THEME_DEFAULT_DARK 1
#endif  // LV_CONF_H
