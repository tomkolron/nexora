FROM rust:1.88-slim-bookworm AS builder
WORKDIR /app

# A slow or unreachable mirror fails the download after 30 s and retries
# instead of failing (or hanging) the whole build.
RUN printf 'Acquire::Retries "5";\nAcquire::http::Timeout "30";\n' > /etc/apt/apt.conf.d/80-retries
RUN apt-get update && apt-get install -y --no-install-recommends \
    libsqlite3-dev \
    pkg-config \
    libssl-dev \
    && rm -rf /var/lib/apt/lists/*

# Cache dependencies before copying source
# migrations must be present because embed_migrations! runs at compile time
COPY Cargo.toml Cargo.lock ./
COPY migrations ./migrations
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release \
    && rm -rf src

COPY src ./src
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim
# A slow or unreachable mirror fails the download after 30 s and retries
# instead of failing (or hanging) the whole build.
RUN printf 'Acquire::Retries "5";\nAcquire::http::Timeout "30";\n' > /etc/apt/apt.conf.d/80-retries
RUN apt-get update && apt-get install -y --no-install-recommends \
    libsqlite3-0 \
    ca-certificates \
    curl \
    git \
    python3 \
    python3-venv \
    && rm -rf /var/lib/apt/lists/*

# PlatformIO in an isolated venv — the ESP32 platform/toolchain downloads on the
# first build into /root/.platformio (mount a volume to cache it).
RUN python3 -m venv /opt/pio && /opt/pio/bin/pip install --no-cache-dir platformio

WORKDIR /app
COPY --from=builder /app/target/release/nexora ./nexora
# The generic firmware images CI built (firmware:release), which devices are
# updated with instead of compiling. Only a README when built without them.
COPY firmware-release ./firmware-release

ENV RUST_LOG=info \
    NEXORA_PIO=/opt/pio/bin/pio \
    NEXORA_FIRMWARE_RELEASE_DIR=/app/firmware-release
EXPOSE 8080
CMD ["./nexora"]
