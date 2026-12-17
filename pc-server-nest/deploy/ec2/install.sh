#!/bin/bash
# Cài bộ tự deploy lên EC2. Chạy từ thư mục chứa file này (đã scp lên EC2):
#   ./install.sh --env ~/pc-cloud-deploy/nest-main/.env            # chép file + cài unit, CHƯA bật timer
#   ./install.sh --enable                                          # bật timer (sau khi chạy autodeploy.sh tay OK)
# Thư mục đích mặc định ~/pc-cloud-deploy/current (đổi bằng --dir). Không tự deploy.
set -euo pipefail

src=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
dir="$HOME/pc-cloud-deploy/current"
env_file=""
enable=0
while [ $# -gt 0 ]; do
  case $1 in
    --dir) dir=$2; shift 2 ;;
    --env) env_file=$2; shift 2 ;;
    --enable) enable=1; shift ;;
    *) echo "Tham số lạ: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$dir/state"
if [ "$src" != "$(cd "$dir" && pwd)" ]; then
  for f in common.sh autodeploy.sh deploy.sh install.sh backup.py smoke.cjs compose.yaml README.md \
    pc-server-autodeploy.service pc-server-autodeploy.timer; do
    install -m 0644 "$src/$f" "$dir/$f"
  done
fi
chmod 0755 "$dir/autodeploy.sh" "$dir/deploy.sh" "$dir/install.sh"

if [ ! -f "$dir/.env" ]; then
  if [ -z "$env_file" ]; then
    echo "Thiếu $dir/.env — chạy lại với --env <file .env đang dùng>." >&2
    exit 1
  fi
  install -m 0600 "$env_file" "$dir/.env"
fi
PC_SERVER_IMAGE=check docker compose -f "$dir/compose.yaml" config -q

for unit in pc-server-autodeploy.service pc-server-autodeploy.timer; do
  sed -e "s|@DEPLOY_DIR@|$dir|g" -e "s|@USER@|$(id -un)|g" -e "s|@HOME@|$HOME|g" "$src/$unit" |
    sudo tee "/etc/systemd/system/$unit" >/dev/null
done
sudo systemctl daemon-reload

if [ "$enable" = 1 ]; then
  sudo systemctl enable --now pc-server-autodeploy.timer
  systemctl list-timers --no-pager pc-server-autodeploy.timer
else
  echo "Đã cài vào $dir. Thử: $dir/autodeploy.sh ; rồi bật: $0 --dir $dir --enable"
fi
