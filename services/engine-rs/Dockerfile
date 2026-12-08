# Multi-stage minimal, hardened non-root production build for Netic Rust Engine
FROM rust:1.83-slim-bookworm AS builder
WORKDIR /app

COPY Cargo.toml ./
COPY src ./src

RUN cargo build --release

FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system netic \
    && useradd --system --gid netic --no-create-home --shell /usr/sbin/nologin netic

WORKDIR /app
COPY --from=builder /app/target/release/netic-engine /usr/local/bin/netic-engine
RUN chown root:netic /usr/local/bin/netic-engine && chmod 0550 /usr/local/bin/netic-engine

USER netic
EXPOSE 8787
ENV RUST_LOG=netic_engine=info
CMD ["netic-engine"]
