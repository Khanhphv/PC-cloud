#!/bin/sh
# Build pc-agent cho Windows và macOS.
# Có Go trên máy thì dùng Go; không có thì build bằng Docker.
#
# Đặt PC_SERVER (biến môi trường) để bake sẵn server khác mặc định vào binary
# qua -ldflags -X. Không có token: agent tự kích hoạt (enroll.go). Ví dụ:
#   PC_SERVER=wss://staging.example:8443/ws ./build.sh
set -e
cd "$(dirname "$0")"
mkdir -p dist
LDFLAGS="-s -w"
if [ -n "$PC_SERVER" ]; then LDFLAGS="$LDFLAGS -X main.defaultServer=$PC_SERVER"; fi
# build GOOS GOARCH file [package] [ldflags thêm]
build() {
  pkg=${4:-.}
  flags="$LDFLAGS $5"
  if command -v go >/dev/null 2>&1; then
    CGO_ENABLED=0 GOOS=$1 GOARCH=$2 go build $EMBED_TAGS -ldflags "$flags" -o "dist/$3" "$pkg"
  else
    docker run --rm -v "$PWD":/src -w /src -e CGO_ENABLED=0 -e GOOS=$1 -e GOARCH=$2 \
      golang:1.26-alpine go build $EMBED_TAGS -ldflags "$flags" -o "dist/$3" "$pkg"
  fi
  echo "built dist/$3"
}
# -H windowsgui: agent chạy nền qua Task Scheduler không bật cửa sổ console (xem console_windows.go)
build windows amd64 pc-cloud-tray.exe ./cmd/pc-cloud-tray "-H windowsgui"
# Nhúng tray vào agent (traysync.go): agent tự cập nhật thì thay luôn tray.
mkdir -p traybin && cp dist/pc-cloud-tray.exe traybin/pc-cloud-tray.exe
EMBED_TAGS="-tags embedtray" build windows amd64 pc-agent.exe . "-H windowsgui"
build darwin  arm64 pc-agent-mac-arm64
build darwin  amd64 pc-agent-mac-amd64
cp scripts/install-release.ps1 dist/
# MSI Sunshine bản vá pilot: tải + kiểm SHA256 theo hằng số ghim trong internal/hostsetup/hostsetup.go
go run . -download-sunshine dist >/dev/null
