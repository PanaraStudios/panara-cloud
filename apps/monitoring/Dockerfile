# syntax=docker/dockerfile:1
# Panara Cloud monitoring collector: host and container metrics served on the
# port from METRICS_CONFIG. Build from the repo root:
#   docker build -f apps/monitoring/Dockerfile -t panara-cloud-monitoring .
#
# One static binary and nothing else: it reads the host's /proc and /sys
# (mounted at /host/proc and /host/sys), talks to the Docker Engine API on the
# mounted socket and keeps its readings in SQLite (compiled in). It runs as
# root: the socket's group id differs per host.
ARG RUST_VERSION=1.91
ARG ALPINE_VERSION=3.22

FROM rust:${RUST_VERSION}-alpine${ALPINE_VERSION} AS build
# SQLite and ring (HTTPS alert callbacks) are C; musl links them statically.
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY apps/monitoring/Cargo.toml apps/monitoring/Cargo.lock ./
COPY apps/monitoring/src src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
	--mount=type=cache,target=/src/target \
	cargo build --release --locked && \
	cp target/release/panara-cloud-monitoring /panara-cloud-monitoring

FROM scratch
COPY --from=build /panara-cloud-monitoring /usr/local/bin/panara-cloud-monitoring
ARG PANARA_CLOUD_VERSION=0.0.0-dev
LABEL org.opencontainers.image.title="Panara Cloud monitoring" \
	org.opencontainers.image.version=$PANARA_CLOUD_VERSION \
	org.opencontainers.image.source="https://github.com/PanaraStudios/panara-cloud" \
	org.opencontainers.image.licenses=MIT
ENV HOST_PROC=/host/proc \
	HOST_SYS=/host/sys \
	PANARA_CLOUD_VERSION=$PANARA_CLOUD_VERSION
# The agent bind-mounts the metrics database at /app/monitoring.db.
WORKDIR /app
EXPOSE 3001
ENTRYPOINT ["/usr/local/bin/panara-cloud-monitoring"]
