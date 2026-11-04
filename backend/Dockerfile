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
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=builder /app/target/release/nexora ./nexora
# The generic firmware images CI built (firmware:release), which devices are
# updated with: nothing is compiled on the server.
COPY firmware-release ./firmware-release

ENV RUST_LOG=info \
    NEXORA_FIRMWARE_RELEASE_DIR=/app/firmware-release
EXPOSE 8080
CMD ["./nexora"]
