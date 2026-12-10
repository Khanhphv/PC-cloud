#!/bin/sh
# Build pc-agent cho Windows và macOS.
# Có Go trên máy thì dùng Go; không có thì build bằng Docker.
#
# Đặt PC_SERVER/PC_TOKEN (biến môi trường, không commit) để bake sẵn
# server/token vào binary qua -ldflags -X, khỏi cần truyền -server/-token
# lúc chạy agent hay lưu trong install-agent.bat. Ví dụ:
#   PC_SERVER=ws://server.pc-cloud.vsharp.net:8080/ws PC_TOKEN=xxx ./build.sh
set -e
cd "$(dirname "$0")"
mkdir -p dist
LDFLAGS="-s -w"
if [ -n "$PC_SERVER" ]; then LDFLAGS="$LDFLAGS -X main.defaultServer=$PC_SERVER"; fi
if [ -n "$PC_TOKEN" ]; then LDFLAGS="$LDFLAGS -X main.defaultToken=$PC_TOKEN"; fi
build() {
  if command -v go >/dev/null 2>&1; then
    CGO_ENABLED=0 GOOS=$1 GOARCH=$2 go build -ldflags "$LDFLAGS" -o "dist/$3" .
  else
    docker run --rm -v "$PWD":/src -w /src -e CGO_ENABLED=0 -e GOOS=$1 -e GOARCH=$2 \
      golang:1.26-alpine go build -ldflags "$LDFLAGS" -o "dist/$3" .
  fi
  echo "built dist/$3"
}
build windows amd64 pc-agent.exe
build darwin  arm64 pc-agent-mac-arm64
build darwin  amd64 pc-agent-mac-amd64
cp scripts/install-agent.bat dist/
cp installers/Sunshine-Windows-AMD64-installer.msi dist/
