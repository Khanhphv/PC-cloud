#!/bin/bash
# Áp dụng .env vừa sửa mà không đổi bản đang chạy.
#   apply-env.sh check   chỉ kiểm tra .env, không đụng server đang chạy
#   apply-env.sh         kiểm tra, đúng thì sao lưu DB và chạy lại container (qua deploy.sh)
# .env sai thì cả bản đang chạy lẫn bản cũ đều không khởi động được, deploy.sh không tự cứu được.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

case ${1:-apply} in
  check|apply) ;;
  *) echo "Cách dùng: $0 [check]" >&2; exit 2 ;;
esac
image=$(running_image_id)
if [ -z "$image" ]; then
  log "Không thấy container $CONTAINER."
  exit 1
fi
# Đọc .env qua compose như lúc chạy thật: docker run --env-file hiểu dấu nháy, $ và # khác compose.
if ! compose "$image" run --rm --no-deps -T server node dist/src/check-config.js; then
  log ".env chưa dùng được, server đang chạy không bị đụng tới."
  exit 1
fi
[ "${1:-apply}" = check ] || exec "$DEPLOY_DIR/deploy.sh" "$image"
