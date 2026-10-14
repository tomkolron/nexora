FROM rust:1.88-slim-bookworm AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libsqlite3-dev \
    pkg-config \
    libssl-dev \
    && rm -rf /var/lib/apt/lists/*

# The build context is the REPOSITORY ROOT, not backend/ — the crate depends on
# shared/nexora-types by relative path, so that sibling has to exist inside the
# image at the same depth. backend/Dockerfile.dockerignore keeps the context to
# just these two directories. Build with:
#   docker build -f backend/Dockerfile .
WORKDIR /app/backend

# Copied before the dependency layer: a path dependency must be readable for
# `cargo build` to resolve it, dummy main or not.
COPY shared/nexora-types /app/shared/nexora-types

# Cache dependencies before copying source
# migrations must be present because embed_migrations! runs at compile time
#
# backend/Cargo.lock exists solely for this build. Locally the crate resolves
# against the workspace lock at the repo root and this file is ignored, so keep
# it in step by copying the root lock over it — cargo prunes the members that do
# not apply. Regenerating it independently would pin different versions here
# than the ones that were tested.
COPY backend/Cargo.toml backend/Cargo.lock ./
COPY backend/migrations ./migrations
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release \
    && rm -rf src

COPY backend/src ./src
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim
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
COPY --from=builder /app/backend/target/release/nexora ./nexora

ENV RUST_LOG=info \
    NEXORA_PIO=/opt/pio/bin/pio
EXPOSE 8080
CMD ["./nexora"]
