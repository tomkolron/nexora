Import("env")
import os

# Adafruit BusIO (transitive dep of Adafruit SHTC3) unconditionally includes
# SPI.h. PlatformIO's LDF doesn't propagate framework built-in library paths
# through transitive libdep chains, so SPI.h is never on the include path.
# Use the platform API (always resolved) to find the framework package and
# inject the SPI src/ directory into CPPPATH for all compilation units.
try:
    fw_dir = env.PioPlatform().get_package_dir("framework-arduinoespressif32")
    spi_src = os.path.join(fw_dir, "libraries", "SPI", "src")
    if os.path.isdir(spi_src):
        env.Append(CPPPATH=[spi_src])
    else:
        print(f"[nexora] WARNING: SPI library not found at: {spi_src}")
except Exception as e:
    print(f"[nexora] WARNING: could not resolve SPI include path: {e}")
