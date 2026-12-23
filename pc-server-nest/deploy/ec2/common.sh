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

# Caddyfile của stack pc-server/headscale/ (Caddy là điểm vào HTTPS duy nhất) cũng tự deploy từ nhánh
# CADDY_BRANCH: autodeploy.sh gọi sync-caddyfile.sh. Repo public nên lấy qua API GitHub không cần token
# (Accept raw; không dùng raw.githubusercontent.com vì CDN cache ~5 phút theo edge, xem sync-caddyfile.sh);
# để CADDYFILE_URL rỗng thì bỏ qua bước này. Đường dẫn Caddyfile trên máy lấy từ bind mount của container
# (không đoán thư mục stack).
CADDY_CONTAINER=${PC_DEPLOY_CADDY_CONTAINER:-headscale-caddy}
CADDY_BRANCH=${PC_DEPLOY_CADDY_BRANCH:-main}
CADDY_REPO=${PC_DEPLOY_CADDY_REPO:-Khanhphv/PC-cloud}
CADDYFILE_URL=${PC_DEPLOY_CADDYFILE_URL-https://api.github.com/repos/$CADDY_REPO/contents/pc-server/headscale/Caddyfile?ref=$CADDY_BRANCH}
CADDYFILE_IN_CONTAINER=/etc/caddy/Caddyfile
# Giây chờ giữa các lần kiểm HTTPS lại sau khi nạp Caddyfile (test đặt 0).
RETRY_SLEEP=${PC_DEPLOY_RETRY_SLEEP:-3}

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

# check_https <hostname> <đường dẫn> <mã HTTP mong đợi>: gọi qua Caddy ở 127.0.0.1:TLS_PORT với SNI/Host <hostname>.
check_https() {
  local actual
  actual=$(curl --noproxy '*' --max-time 6 -s --resolve "$1:$TLS_PORT:127.0.0.1" \
    -o /dev/null -w '%{http_code}' "https://$1:$TLS_PORT$2" || true)
  log "$1$2 HTTP $actual (cần $3)"
  [ "$actual" = "$3" ]
}
check_tls() { check_https "$TLS_HOST" "$1" "$2"; }

# 4 URL đi qua Caddy tới Nest: dùng sau khi deploy Nest và trước/sau khi nạp lại Caddyfile.
# Mã mong đợi phải đúng ở mọi bản server (kể cả bản cũ khi quay lại), nên chỉ chọn route lâu đời.
tls_healthy() {
  [ -n "$TLS_HOST" ] || return 0
  check_tls /api/agents 401 &&
    check_tls /api/public/updates/client 200 &&
    check_tls /app/login 200 &&
    check_tls /api/web/me 401
}
