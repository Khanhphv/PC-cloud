#!/bin/sh
# Build pc-agent cho Windows và macOS.
# Có Go trên máy thì dùng Go; không có thì build bằng Docker.
set -e
cd "$(dirname "$0")"
mkdir -p dist
build() {
  if command -v go >/dev/null 2>&1; then
    CGO_ENABLED=0 GOOS=$1 GOARCH=$2 go build -ldflags "-s -w" -o "dist/$3" .
  else
    docker run --rm -v "$PWD":/src -w /src -e CGO_ENABLED=0 -e GOOS=$1 -e GOARCH=$2 \
      golang:1.26-alpine go build -ldflags "-s -w" -o "dist/$3" .
  fi
  echo "built dist/$3"
}
build windows amd64 pc-agent.exe
build darwin  arm64 pc-agent-mac-arm64
build darwin  amd64 pc-agent-mac-amd64
cp scripts/install-agent.bat dist/
