#!/bin/bash
# Cài bộ tự deploy lên EC2. Chạy từ thư mục chứa file này (đã scp lên EC2):
#   ./install.sh --env ~/pc-cloud-deploy/nest-main/.env            # chép file + cài unit, CHƯA bật timer
#   ./install.sh --enable                                          # bật timer (sau khi chạy autodeploy.sh tay OK)
#   ./install.sh --enable-backup                                   # bật riêng timer backup hằng ngày
# Thư mục đích mặc định ~/pc-cloud-deploy/current (đổi bằng --dir). Không tự deploy.
set -euo pipefail

src=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
dir="$HOME/pc-cloud-deploy/current"
env_file=""
enable=0
enable_backup=0
while [ $# -gt 0 ]; do
  case $1 in
    --dir) dir=$2; shift 2 ;;
    --env) env_file=$2; shift 2 ;;
    --enable) enable=1; shift ;;
    --enable-backup) enable_backup=1; shift ;;
    *) echo "Tham số lạ: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$dir/state"
if [ "$src" != "$(cd "$dir" && pwd)" ]; then
  for f in common.sh autodeploy.sh deploy.sh apply-env.sh sync-caddyfile.sh install.sh backup.py backup.sh backup.env.example smoke.cjs \
    compose.yaml README.md pc-server-autodeploy.service pc-server-autodeploy.timer \
    pc-server-backup.service pc-server-backup.timer; do
    install -m 0644 "$src/$f" "$dir/$f"
  done
fi
chmod 0755 "$dir/autodeploy.sh" "$dir/deploy.sh" "$dir/apply-env.sh" "$dir/sync-caddyfile.sh" "$dir/install.sh" "$dir/backup.sh"

if [ ! -f "$dir/.env" ]; then
  if [ -z "$env_file" ]; then
    echo "Thiếu $dir/.env — chạy lại với --env <file .env đang dùng>." >&2
    exit 1
  fi
  install -p -m 0600 "$env_file" "$dir/.env"
fi
# deploy.sh dùng lại env.good khi .env sửa sau này bị sai. Chỉ lấy .env hiện tại nếu container đang chạy đã
# dùng nó, tức .env không bị sửa sau khi tạo container.
if [ ! -f "$dir/state/env.good" ]; then
  created=$(docker inspect -f '{{.Created}}' pc-server-nest 2>/dev/null || true)
  if [ -n "$created" ] && [ "$(stat -c %Y "$dir/.env")" -lt "$(date -d "$created" +%s)" ]; then
    install -m 0600 "$dir/.env" "$dir/state/env.good"
  else
    echo "CẢNH BÁO: .env đã đổi sau khi server chạy nên chưa có bản tốt để tự quay lại. Giữ sẵn một bản .env cũ trước khi chạy apply-env.sh."
  fi
fi
PC_SERVER_IMAGE=check docker compose -f "$dir/compose.yaml" config -q

for unit in pc-server-autodeploy.service pc-server-autodeploy.timer pc-server-backup.service pc-server-backup.timer; do
  sed -e "s|@DEPLOY_DIR@|$dir|g" -e "s|@USER@|$(id -un)|g" -e "s|@HOME@|$HOME|g" "$src/$unit" |
    sudo tee "/etc/systemd/system/$unit" >/dev/null
done
sudo systemctl daemon-reload

if [ "$enable_backup" = 1 ]; then
  sudo systemctl enable --now pc-server-backup.timer
  systemctl list-timers --no-pager pc-server-backup.timer
fi
if [ "$enable" = 1 ]; then
  sudo systemctl enable --now pc-server-autodeploy.timer
  systemctl list-timers --no-pager pc-server-autodeploy.timer
elif [ "$enable_backup" = 0 ]; then
  echo "Đã cài vào $dir. Thử: $dir/autodeploy.sh ; rồi bật: $0 --dir $dir --enable"
  echo "Backup hằng ngày: điền $dir/backup.env, thử $dir/backup.sh, rồi bật: $0 --dir $dir --enable-backup"
fi
