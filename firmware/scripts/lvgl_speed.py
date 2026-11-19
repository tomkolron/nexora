# LVGL compiled for speed (-O2) instead of size (-Os, the framework default):
# drawing is where the panel's frame time goes. A post script: the library
# builders exist by then, and SCons expands $CCFLAGS when it builds, so
# appending to LVGL's builder is enough (GCC takes the last -O).
Import("env")

for lb in env.GetLibBuilders():
    if lb.name.lower() == "lvgl":
        lb.env.Append(CCFLAGS=["-O2"])
        print("[nexora] LVGL built with -O2")
