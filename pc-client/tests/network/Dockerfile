# Bài IT mạng của app, chạy bằng run.py (context = gốc repo). Phiên bản Tailscale phải trùng bản app và agent cài,
# Headscale trùng pc-server/headscale/docker-compose.yml: run.py kiểm và truyền vào.
ARG TAILSCALE_VERSION
ARG HEADSCALE_VERSION
FROM tailscale/tailscale:v${TAILSCALE_VERSION} AS tailscale
FROM headscale/headscale:${HEADSCALE_VERSION} AS headscale

# Code cấp khóa thật của server.
FROM node:24-trixie-slim AS server
WORKDIR /server
COPY pc-server-nest/package.json pc-server-nest/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY pc-server-nest/tsconfig.json ./
COPY pc-server-nest/src ./src
RUN npx tsc --rootDir . --outDir dist && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

# Phần chuyển mạng của agent, chạy với Tailscale thật (agent-switch.sh).
FROM golang:1.26-trixie AS agent
WORKDIR /agent
COPY pc-agent/go.mod pc-agent/go.sum ./
RUN go mod download
COPY pc-agent/internal ./internal
RUN CGO_ENABLED=0 go test -c -o /hostsetup.test ./internal/hostsetup

FROM debian:trixie-slim AS base
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
      build-essential pkg-config qt6-base-dev qt6-declarative-dev libssl-dev libsdl2-dev \
      openssl ca-certificates iproute2 iptables python3 >/dev/null && rm -rf /var/lib/apt/lists/*

FROM base AS libs
COPY pc-client/globaldefs.pri /src/pc-client/
COPY pc-client/moonlight-common-c /src/pc-client/moonlight-common-c
COPY pc-client/qmdnsengine /src/pc-client/qmdnsengine
RUN mkdir -p /build/a /build/b /libs \
 && (cd /build/a && qmake6 /src/pc-client/moonlight-common-c/moonlight-common-c.pro && make -s -j"$(nproc)" release) \
 && (cd /build/b && qmake6 /src/pc-client/qmdnsengine/qmdnsengine.pro && make -s -j"$(nproc)" release) \
 && find /build -name '*.a' -exec cp {} /libs/ \;

FROM libs AS app
COPY pc-client/app /src/pc-client/app
COPY pc-client/tests/network/network.pro pc-client/tests/network/tst_network.cpp /src/pc-client/tests/network/
RUN mkdir /build/it && cd /build/it && IT_LIBS=/libs qmake6 /src/pc-client/tests/network/network.pro \
 && IT_LIBS=/libs make -s -j"$(nproc)"

FROM base
COPY --from=tailscale /usr/local/bin/tailscale /usr/local/bin/tailscaled /usr/local/bin/
COPY --from=headscale /ko-app/headscale /usr/local/bin/headscale
COPY --from=server /usr/local/bin/node /usr/local/bin/node
COPY --from=server /server/node_modules /server/node_modules
COPY --from=server /server/dist /server/dist
COPY pc-server/headscale/config/config.yaml /etc/headscale/config.yaml
COPY --from=app /build/it/tst_network /it/tst_network
COPY --from=agent /hostsetup.test /it/hostsetup.test
COPY pc-client/tests/network/start.sh pc-client/tests/network/agent-switch.sh pc-client/tests/network/keyserver.cjs pc-client/tests/network/sunshine.py /it/
CMD ["bash", "/it/start.sh"]
