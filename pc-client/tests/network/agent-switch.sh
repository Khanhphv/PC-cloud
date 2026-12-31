#!/usr/bin/env bash
export LC_ALL=C.UTF-8
# Agent chuyển PC từ mạng Tailscale khác sang mạng PC Cloud (hostsetup.switchTailnet), gọi từ start.sh. "Mạng khác" là
# một Headscale thứ hai. Tham số: khóa của mạng PC Cloud.
set -euo pipefail
key=$1
socket=/var/run/tailscale/switch.sock
ts() { tailscale --socket=$socket "$@"; }
fail() { echo "LỖI agent chuyển mạng: $*"; ts status || true; tail -n 40 logs/khac.log logs/switch.log; exit 1; }
field() { python3 -c 'import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))' "$1"; }

mkdir -p /var/lib/khac
export HEADSCALE_SERVER_URL=https://khac.test:8444 HEADSCALE_LISTEN_ADDR=127.0.0.1:8444 HEADSCALE_UNIX_SOCKET=/var/lib/khac/sock \
  HEADSCALE_METRICS_LISTEN_ADDR=127.0.0.1:9091 HEADSCALE_GRPC_LISTEN_ADDR=127.0.0.1:50444 \
  HEADSCALE_NOISE_PRIVATE_KEY_PATH=/var/lib/khac/noise.key HEADSCALE_DATABASE_SQLITE_PATH=/var/lib/khac/db.sqlite \
  HEADSCALE_DERP_SERVER_STUN_LISTEN_ADDR=127.0.0.1:3479 HEADSCALE_DERP_SERVER_PRIVATE_KEY_PATH=/var/lib/khac/derp.key
headscale serve > logs/khac.log 2>&1 &
tailscaled --tun=userspace-networking --socket=$socket --statedir=/var/lib/ts-switch --port=41643 > logs/switch.log 2>&1 &
for _ in $(seq 100); do headscale users list >/dev/null 2>&1 && test -S $socket && break; sleep 0.1; done
user=$(headscale users create chu-may -o json | field 'd["id"]')
foreign_key=$(headscale preauthkeys create --user "$user" -o json | field 'd["key"]')
ts up --login-server=https://khac.test:8444 --auth-key="$foreign_key" --timeout=20s || fail "không vào được mạng khác"
old=$(ts switch --list --json | field '[p["id"] for p in d if p["selected"]][0]')

on() { # máy đang online ở mạng nào
  for _ in $(seq 30); do
    if [ "$(ts debug prefs | field 'd["ControlURL"]')" = "$1" ] && [ "$(ts status --json | field 'd["Self"]["Online"]')" = True ]; then return; fi
    sleep 0.5
  done
  fail "$2"
}
agent() { # khóa, IT_FAILS
  IT_TAILSCALE="/usr/local/bin/tailscale --socket=$socket" IT_SERVER=https://headscale.test:8443 IT_KEY=$1 IT_FAILS=$2 \
    ./hostsetup.test -test.run '^TestSwitchTailnetIT$' -test.v -test.timeout 150s || fail "kết quả không như mong đợi"
}

on https://khac.test:8444 "chưa ở mạng khác"
agent khoa-sai 1
on https://khac.test:8444 "khóa hỏng mà máy không về lại mạng cũ"
# Agent bị tắt giữa chừng: Tailscale đứng ở hồ sơ trống, chỉ còn sổ ghi tài khoản cũ.
ts login --login-server=https://headscale.test:8443 --timeout=2s >/dev/null 2>&1 || true
[ "$(ts switch --list --json | field 'any(p["selected"] for p in d)')" = False ] || fail "chưa dựng được cảnh bị ngắt"
echo "{\"old\":\"$old\",\"server\":\"https://headscale.test:8443\"}" > /it/move.json
IT_JOURNAL=/it/move.json agent "" 0
on https://khac.test:8444 "bị ngắt mà không về lại mạng cũ"
agent "$key" 0
on https://headscale.test:8443 "chưa sang mạng PC Cloud"
agent "$key" 0 # đã đúng mạng: không làm gì
# Chủ máy chuyển lại được bằng tài khoản cũ, không phải đăng nhập lại.
ts switch "$old" >/dev/null || fail "tài khoản cũ không dùng lại được"
on https://khac.test:8444 "chủ máy không về được mạng cũ"
echo "Agent chuyển mạng Tailscale: đạt"
