# shellcheck shell=bash disable=SC2034
# Cấu hình + hàm dùng chung cho autodeploy.sh / deploy.sh (source, không chạy trực tiếp).
# Mọi giá trị đều đổi được bằng biến môi trường (test dùng để trỏ sang thư mục tạm).

DEPLOY_DIR=${PC_DEPLOY_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}
IMAGE_REPO=${PC_SERVER_IMAGE_REPO:-ghcr.io/khanhphv/pc-server-nest}
CHANNEL_TAG=${PC_SERVER_CHANNEL:-main}
CONTAINER=pc-server-nest
# Tag cục bộ trỏ vào image đang chạy trước khi deploy, để quay lại kể cả khi tag kênh đã dời.
ROLLBACK_REF=${PC_DEPLOY_ROLLBACK_REF:-pc-server-nest-local:previous}
DATA_DIR=${PC_SERVER_DATA_DIR:-/home/ubuntu/PC-cloud/pc-server/data}
DB_PATH="$DATA_DIR/pcdata.db"
BACKUP_DIR=${PC_DEPLOY_BACKUP_DIR:-$HOME/pc-cloud-deploy/backups}
BACKUP_KEEP=${PC_DEPLOY_BACKUP_KEEP:-10}
STATE_DIR=${PC_DEPLOY_STATE_DIR:-$DEPLOY_DIR/state}
# Tên miền Caddy để kiểm tra HTTPS qua 127.0.0.1:TLS_PORT; để rỗng thì bỏ qua bước này.
TLS_HOST=${PC_DEPLOY_TLS_HOST-server.pc-gaming.cloud}
TLS_PORT=${PC_DEPLOY_TLS_PORT:-443}

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

# Số lần một image được thử deploy (và lỗi) trước khi autodeploy thôi thử lại.
MAX_ATTEMPTS=${PC_DEPLOY_MAX_ATTEMPTS:-2}

# take_lock <mã thoát khi bận>: giữ khoá để timer và deploy tay không chạy chồng.
# Tiến trình con được gọi với PC_DEPLOY_LOCK_HELD=1 dùng chung fd 9 đã khoá của cha.
take_lock() {
  mkdir -p "$STATE_DIR"
  [ "${PC_DEPLOY_LOCK_HELD:-}" = 1 ] && return 0
  exec 9>"$STATE_DIR/lock"
  if ! flock -n 9; then
    log "Một lần deploy khác đang chạy, bỏ qua."
    exit "$1"
  fi
}

# compose <image> <lệnh compose...>
compose() {
  local image=$1
  shift
  # DATA_DIR truyền qua môi trường (đè .env) để volume và backup.py luôn cùng một thư mục.
  PC_SERVER_IMAGE="$image" PC_SERVER_DATA_DIR="$DATA_DIR" docker compose -f "$DEPLOY_DIR/compose.yaml" "$@"
}

running_image_id() {
  docker inspect -f '{{.Image}}' "$CONTAINER" 2>/dev/null || true
}
