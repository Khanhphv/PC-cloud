#!/bin/bash
# Timer systemd gọi mỗi 5 phút: đồng bộ Caddyfile từ nhánh main (sync-caddyfile.sh), rồi kéo
# ghcr.io/...:main, nếu khác image đang chạy thì deploy.
# CD kiểu "EC2 tự kéo" — GitHub không cần SSH/IAM vào EC2 (docs/design-decisions.md).
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

take_lock 0

# Caddyfile đi trước và độc lập với image: lỗi ở đây (GitHub không với tới, file mới không hợp lệ, container
# caddy đang dừng) chỉ ghi log, Nest vẫn deploy; Caddyfile mới không hợp lệ thì bản đang chạy được giữ nguyên.
PC_DEPLOY_LOCK_HELD=1 "$DEPLOY_DIR/sync-caddyfile.sh" || log "Đồng bộ Caddyfile lỗi (mã $?), vẫn tiếp tục kiểm tra image."

channel_ref="$IMAGE_REPO:$CHANNEL_TAG"
docker pull -q "$channel_ref" >/dev/null
new_id=$(docker image inspect -f '{{.Id}}' "$channel_ref")
current_id=$(running_image_id)
if [ "$new_id" = "$current_id" ]; then
  log "Không có bản mới ($channel_ref = $new_id)."
  exit 0
fi

# Deploy theo digest, không theo tag: tag kênh có thể dời trong lúc deploy.
digests=$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$channel_ref")
new_ref=$(grep -m1 "^$IMAGE_REPO@" <<<"$digests" || true)
if [ -z "$new_ref" ]; then
  log "Không tìm thấy digest của $channel_ref."
  exit 1
fi

# Image đã lỗi MAX_ATTEMPTS lần thì không thử lại mỗi 5 phút — chờ bản mới hơn trên kênh.
# Thử lại 1 lần vì lỗi có thể tạm thời (Caddy reload, khởi động chậm). So theo image ID.
attempts=$(grep -cxF "$new_id" "$STATE_DIR/failed-image" 2>/dev/null || true)
if [ "${attempts:-0}" -ge "$MAX_ATTEMPTS" ]; then
  log "Bỏ qua $new_ref: đã deploy lỗi $attempts lần và quay lại bản cũ."
  exit 0
fi

log "Có bản mới: $new_ref (đang chạy: ${current_id:-không có})."
PC_DEPLOY_LOCK_HELD=1 "$DEPLOY_DIR/deploy.sh" "$new_ref"
