# syntax=docker/dockerfile:1

# ==========================================
# 🔧 GLOBAL CONFIGURATION
# ==========================================
ARG GO_IMAGE=docker.io/library/golang:1.27.5-bookworm@sha256:d545147393d9f53226bb60624f0f53a6173493c9d3eb456ec800e15b9152036e
ARG REDIS_REPO_URL=https://github.com/Puneet-Pal-Singh/go-redis.git
ARG REDIS_REPO_REF=0c1f4b75474c3c7f64474ee0b0ddb1ef75df96e2
ARG BASE_IMAGE=docker.io/library/ubuntu:jammy-20260731.1@sha256:3b06811b2afd352be909dd088a004166d665dc76d38b13eada33522a9d915c6f
ARG NODE_IMAGE=docker.io/library/node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
ARG SANDBOX_IMAGE=docker.io/cloudflare/sandbox:1.0.3@sha256:fc1740c3cba26461f0ab1771287c84018ab2cca43a70ebb823087c85d780aaec
ARG SANDBOX_IMAGE_PLATFORM=linux/amd64
ARG UBUNTU_SNAPSHOT=20260802T000000Z

# ==========================================
# Stage 1: The Go Builder (Go-Redis)
# ==========================================
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS go-builder

ARG REDIS_REPO_URL
ARG REDIS_REPO_REF
ARG TARGETOS=linux
ARG TARGETARCH=amd64

WORKDIR /app
RUN git init \
    && git remote add origin "${REDIS_REPO_URL}" \
    && git fetch --depth 1 origin "${REDIS_REPO_REF}" \
    && git checkout --detach FETCH_HEAD
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o redis-binary ./cmd/redis-server/

FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS native-command-builder
ARG TARGETOS=linux
ARG TARGETARCH=amd64
WORKDIR /command-supervisor
COPY container-native/command-supervisor/ ./
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} GO111MODULE=off \
    go build -trimpath -ldflags="-s -w" -o /legioncode-command-supervisor .

# ==========================================
# Stage 2: Only ship bundled runtime code. CLI binaries are verified on demand.
# ==========================================
FROM --platform=${SANDBOX_IMAGE_PLATFORM} ${SANDBOX_IMAGE} AS sandbox-sdk
FROM --platform=${SANDBOX_IMAGE_PLATFORM} ${NODE_IMAGE} AS node-runtime
FROM node-runtime AS agent-builder
USER root
WORKDIR /build
COPY container-tools/agents/package*.json ./
COPY container-tools/agents/*.mjs ./
COPY container-tools/harness/ ./harness/
RUN --mount=type=tmpfs,target=/build/node_modules --mount=type=tmpfs,target=/root/.npm \
    npm ci --include=dev --ignore-scripts --no-audit --no-fund \
    && node_modules/.bin/esbuild run.mjs --bundle --platform=node --target=node22 --format=esm \
    --banner:js="import { createRequire } from 'node:module';const require = createRequire(import.meta.url);" \
    --outfile=/out/run.mjs \
    && node_modules/.bin/esbuild harness/status.ts --bundle --platform=node --target=node22 --format=esm \
    --outfile=/out/harness-status.mjs

# ==========================================
# Stage 3: Final Runtime Image
# ==========================================
FROM --platform=${SANDBOX_IMAGE_PLATFORM} ${BASE_IMAGE}
USER root

ARG UBUNTU_SNAPSHOT
ENV DEBIAN_FRONTEND=noninteractive
# 1. Install only the runtime packages we actually need.
COPY --from=sandbox-sdk /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
COPY --from=go-builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# Keep the system linker ready for native builds. Download the pinned Rust
# packages and their remaining dependencies without expanding them in the image.
COPY container-tools/prefetch-snapshot-package.mjs /tmp/prefetch-snapshot-package.mjs
RUN --mount=from=node-runtime,source=/usr/local/bin/node,target=/usr/local/bin/node \
    sed -i -E "s#http://(archive|security).ubuntu.com/ubuntu/#https://snapshot.ubuntu.com/ubuntu/${UBUNTU_SNAPSHOT}/#g" /etc/apt/sources.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl libstdc++6 \
    && node /tmp/prefetch-snapshot-package.mjs "${UBUNTU_SNAPSHOT}" \
    && rm /tmp/prefetch-snapshot-package.mjs \
    && apt-get install -y --no-install-recommends \
    ca-certificates curl file git jq unzip wget zip gcc libc6-dev binutils \
    gh=2.4.0+dfsg1-2 \
    netcat-openbsd=1.218-4ubuntu1 \
    python3=3.10.6-1~22.04.1 \
    python3-pip=22.0.2+dfsg-1ubuntu0.7 \
    ripgrep=13.0.0-2ubuntu0.1 \
    && mkdir -p /opt/legioncode/rust-packages/partial \
    && apt-get -o Dir::Cache::archives=/opt/legioncode/rust-packages \
    install -y --no-install-recommends --download-only \
    rustc=1.75.0+dfsg0ubuntu1~bpo0-0ubuntu0.22.04.1 \
    && apt-get clean \
    && rm -rf /var/cache/apt/* /var/lib/apt/lists/*

# Strip the binary before committing its layer. Preserve npm, headers and symlinks.
RUN --mount=from=node-runtime,source=/usr/local,target=/node-runtime \
    cp -a /node-runtime/. /usr/local/ \
    && strip --strip-unneeded /usr/local/bin/node

# 2. Add the lockfile-pinned Node, formatting, and TypeScript tools exposed by
# the runtime capability manifest.
COPY container-tools/package.json container-tools/package-lock.json /opt/legioncode/container-tools/
RUN npm ci --prefix /opt/legioncode/container-tools --omit=dev --no-audit --no-fund \
    && ln -s /opt/legioncode/container-tools/node_modules/.bin/pnpm /usr/local/bin/pnpm \
    && ln -s /opt/legioncode/container-tools/node_modules/.bin/tsx /usr/local/bin/tsx \
    && ln -s /opt/legioncode/container-tools/node_modules/.bin/tsc /usr/local/bin/tsc \
    && ln -s /opt/legioncode/container-tools/node_modules/.bin/prettier /usr/local/bin/prettier \
    && npm cache clean --force

# 3. Preinstall only the hash-locked lightweight Python packages we want available by default.
# Heavy libraries like numpy/pandas can still be installed on demand by the Python plugin.
COPY container-requirements.txt /tmp/container-requirements.txt
RUN python3 -m pip install --no-cache-dir --only-binary=:all: --require-hashes \
    -r /tmp/container-requirements.txt \
    && rm /tmp/container-requirements.txt

# 4. Copy Pre-compiled Go Binary from Stage 1
COPY --from=go-builder --chmod=0755 /app/redis-binary /usr/local/bin/my-redis-server
RUN mkdir -p /data

COPY --from=agent-builder /out/run.mjs /opt/legioncode/agents/run.mjs
COPY container-tools/agents/prepare.mjs /opt/legioncode/agents/prepare.mjs

# pip probes rustc --version for its user agent. Record the actual response
# without committing the expanded compiler to an image layer.
COPY --chmod=0755 container-tools/rust.sh /usr/local/bin/rustc
RUN ln -s rustc /usr/local/bin/rustdoc \
    && rustc --version > /tmp/rustc-version \
    && mv /tmp/rustc-version /opt/legioncode/rustc-version \
    && rm -r /opt/legioncode/rust

# The Node image links yarn from /usr/local/bin into /opt.
COPY --from=node-runtime /opt/ /opt/
COPY --from=native-command-builder /legioncode-command-supervisor /usr/local/libexec/legioncode-command-supervisor
# A collision fails the build; the external harness UID remains independently owned.
RUN ! getent passwd 65533 && ! getent group 65533 \
    && ! getent passwd legion-native && ! getent group legion-native \
    && groupadd --gid 65533 legion-native \
    && useradd --no-log-init --uid 65533 --gid 65533 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin legion-native \
    && chmod 0755 /usr/local/libexec/legioncode-command-supervisor \
    && install -d -m 0700 -o root -g root /run/legioncode/native-commands
# The private status probe has no driver, provider state or listening socket.
# A successful probe is never permission to launch repository work.
COPY --from=agent-builder /out/harness-status.mjs /opt/legioncode/harness-host/status.mjs
RUN groupadd --gid 65532 legion-harness \
    && useradd --no-log-init --uid 65532 --gid 65532 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin legion-harness \
    && /usr/bin/env -i /usr/bin/setpriv --reuid=65532 --regid=65532 --clear-groups --no-new-privs \
       /usr/local/bin/node /opt/legioncode/harness-host/status.mjs
# Private, on-demand graphical session. X11 uses a Unix socket only.
RUN apt-get update && apt-get install -y --no-install-recommends \
    xvfb xauth xdotool xterm openbox fonts-dejavu-core xfonts-base python3-pil \
    pcmanfm netsurf-gtk dbus-x11 \
    && apt-get clean && rm -rf /var/cache/apt/* /var/lib/apt/lists/* \
    && groupadd --gid 65531 viewer \
    && useradd --create-home --shell /bin/bash --uid 65531 --gid 65531 viewer
# Keep changes to the workspace tools independent of the compiler and desktop layers.
# The native namespace mounts container-tools read-only. Keep the review helper
# there as well as in the legacy preview image path.
COPY container-tools/inspect-changes.py /opt/legioncode/container-tools/inspect-changes.py
COPY container-tools/checkout-files.py container-tools/cloud-filesystem.py container-tools/inspect-changes.py container-tools/cloud-desktop.py /opt/legioncode/
# Local Wrangler routing only. No public preview/exposePort is used for control.
EXPOSE 3101

WORKDIR /root
CMD ["sleep", "infinity"]
