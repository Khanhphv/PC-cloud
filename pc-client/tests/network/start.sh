#!/usr/bin/env bash
export LC_ALL=C.UTF-8
# Dựng mạng thật trong container rồi chạy tst_network: Headscale (cấu hình production, chỉ đổi địa chỉ, chứng chỉ và
# DERP), một Tailscale đóng vai PC cho thuê, một Tailscale đóng vai máy khách mà app điều khiển.
set -euo pipefail
cd /it
mkdir -p logs /var/run/tailscale /var/lib/headscale
echo "127.0.0.1 headscale.test server.test khac.test" >> /etc/hosts
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=pc-cloud-it -keyout tls.key -out tls.crt \
  -addext "subjectAltName=DNS:headscale.test,DNS:server.test,DNS:khac.test" 2>/dev/null
cp tls.crt /usr/local/share/ca-certificates/pc-cloud-it.crt
update-ca-certificates >/dev/null 2>&1

wait_for() { # tên, lệnh...
  local name=$1; shift
  for _ in $(seq 100); do "$@" >/dev/null 2>&1 && return; sleep 0.1; done
  echo "LỖI: $name không sẵn sàng"; tail -n 30 logs/*.log; exit 1
}

echo "regions: {}" > /etc/headscale/derp.yaml
export HEADSCALE_SERVER_URL=https://headscale.test:8443 HEADSCALE_LISTEN_ADDR=127.0.0.1:8443 \
  HEADSCALE_TLS_CERT_PATH=/it/tls.crt HEADSCALE_TLS_KEY_PATH=/it/tls.key \
  HEADSCALE_DERP_SERVER_ENABLED=true HEADSCALE_DERP_SERVER_REGION_ID=999 HEADSCALE_DERP_SERVER_REGION_CODE=it \
  HEADSCALE_DERP_SERVER_REGION_NAME=it HEADSCALE_DERP_SERVER_STUN_LISTEN_ADDR=127.0.0.1:3478 \
  HEADSCALE_DERP_SERVER_PRIVATE_KEY_PATH=/var/lib/headscale/derp.key HEADSCALE_DERP_SERVER_IPV4=127.0.0.1 \
  HEADSCALE_DERP_SERVER_AUTOMATICALLY_ADD_EMBEDDED_DERP_REGION=true
headscale serve > logs/headscale.log 2>&1 &
wait_for headscale headscale users list
id_of() { python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])'; }
host_user=$(headscale users create pccloud -o json | id_of)
CLIENT_USER=$(headscale users create pccloud-client -o json | id_of)
API_KEY=$(headscale apikeys create | tail -n 1)
host_key=$(headscale preauthkeys create --user "$host_user" -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["key"])')
export CLIENT_USER API_KEY KEYS_LOG=/it/keys.log
touch "$KEYS_LOG"
NODE_EXTRA_CA_CERTS=/it/tls.crt node keyserver.cjs > logs/keyserver.log 2>&1 &
python3 sunshine.py > logs/sunshine.log 2>&1 &

export HOST_SOCKET=/var/run/tailscale/host.sock
tailscaled --tun=userspace-networking --socket=$HOST_SOCKET --statedir=/var/lib/ts-host --port=41642 > logs/host.log 2>&1 &
tailscaled --statedir=/var/lib/ts-client --port=41641 > logs/client.log 2>&1 &
wait_for "tailscaled của PC" test -S $HOST_SOCKET
wait_for "tailscaled của khách" test -S /var/run/tailscale/tailscaled.sock
tailscale --socket=$HOST_SOCKET up --login-server=https://headscale.test:8443 --auth-key="$host_key" --hostname=PC-1 --timeout=20s
HOST_IP=$(tailscale --socket=$HOST_SOCKET ip -4)
export HOST_IP

agent_key=$(headscale preauthkeys create --user "$host_user" -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["key"])')
bash agent-switch.sh "$agent_key"

export QT_QPA_PLATFORM=offscreen
if ! timeout 420 ./tst_network "$@"; then
  tail -n 40 logs/*.log
  exit 1
fi
