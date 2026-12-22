#!/bin/bash
# deploy.sh <image>: thay container pc-server-nest bằng <image>; lỗi thì khôi phục DB
# và chạy lại image cũ. Dùng được tay (vd quay về 1 bản cụ thể) hoặc qua autodeploy.sh.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [ $# -ne 1 ] || [ -z "$1" ]; then
  echo "Cách dùng: $0 <image>  (vd $IMAGE_REPO@sha256:... hoặc $IMAGE_REPO:sha-abc1234)" >&2
  exit 2
fi
new_image=$1

# Chạy tay mà đang có lần deploy khác thì báo lỗi, không thoát 0 im lặng.
take_lock 1

old_id=$(running_image_id)
if [ -z "$old_id" ]; then
  # Không có bản cũ thì không quay lại được — lần đầu phải chạy container bằng tay.
  log "Không thấy container $CONTAINER, không deploy (không có bản để quay lại)."
  exit 1
fi
# Kéo image trước khi dừng bản cũ: kéo lỗi thì production chưa bị đụng tới.
docker image inspect "$new_image" >/dev/null 2>&1 || docker pull -q "$new_image" >/dev/null
target_tag="${ROLLBACK_REF%:*}:target"
if [ "$new_image" = "$ROLLBACK_REF" ]; then
  # Quay về bản trước bằng tay: chuyển tag sang tên khác trước khi gắn ROLLBACK_REF cho bản đang chạy.
  docker tag "$ROLLBACK_REF" "$target_tag"
  new_image=$target_tag
fi
new_id=$(docker image inspect -f '{{.Id}}' "$new_image")
rollback_ref=$ROLLBACK_REF
if [ "$new_id" != "$old_id" ]; then
  docker tag "$old_id" "$ROLLBACK_REF"
elif [ "$new_image" = "$target_tag" ]; then
  log "Bản trước trùng bản đang chạy, không có gì để quay về. Deploy theo tag $IMAGE_REPO:sha-..."
  docker rmi "$target_tag" >/dev/null 2>&1 || true
  exit 1
else
  # Chạy lại đúng bản đang chạy (apply-env.sh): giữ nguyên tag "bản trước", nếu không là mất đường lùi.
  rollback_ref=$old_id
fi
compose "$new_image" config -q

mkdir -p "$BACKUP_DIR"
backup="$BACKUP_DIR/before-deploy-$(date -u +%Y%m%dT%H%M%SZ).db"
old_removed=0
armed=0

smoke() {
  docker exec -i "$CONTAINER" node - <"$DEPLOY_DIR/smoke.cjs"
}

check_tls() {
  local actual
  actual=$(curl --noproxy '*' --max-time 6 -s --resolve "$TLS_HOST:$TLS_PORT:127.0.0.1" \
    -o /dev/null -w '%{http_code}' "https://$TLS_HOST:$TLS_PORT$1" || true)
  log "$1 HTTP $actual (cần $2)"
  [ "$actual" = "$2" ]
}

healthy() {
  smoke || return 1
  [ -n "$TLS_HOST" ] || return 0
  check_tls /api/agents 401 &&
    check_tls /api/public/updates/client 200 &&
    check_tls /app/login 200 &&
    check_tls /api/web/me 401
}

# .env của lần chạy tốt gần nhất. Bản cũ dùng chung .env, nên .env sai thì quay lại bản cũ cũng không đủ.
good_env="$STATE_DIR/env.good"
# Bản sao đúng .env mà lần deploy này dùng: ai sửa .env trong lúc đang deploy thì bản đó chưa được thử.
used_env="$STATE_DIR/env.used"

# shellcheck disable=SC2329 # gọi qua trap EXIT
rollback() {
  local code=$?
  [ "$armed" = 1 ] || exit "$code"
  set +e
  log "Deploy $new_image lỗi, quay lại $old_id."
  # Ghi trước: autodeploy.sh đếm số lần một image lỗi để thôi thử lại.
  printf '%s\n' "$new_id" >>"$STATE_DIR/failed-image"
  if [ "$old_removed" = 0 ]; then
    # Container cũ còn nguyên (dừng ở bước stop/backup), DB chưa bị bản mới đụng: bật lại.
    # Không dùng compose: container có thể thuộc compose project khác.
    docker start "$CONTAINER" >/dev/null
  else
    compose "$new_image" down --timeout 10 >/dev/null 2>&1
    docker rm -f "$CONTAINER" >/dev/null 2>&1
    # Bản mới có thể đã migrate DB mà bản cũ không đọc được.
    sudo -n python3 "$DEPLOY_DIR/backup.py" restore "$backup" "$DB_PATH" || log "Khôi phục DB lỗi!"
    compose "$rollback_ref" up -d --no-build
  fi
  local recovered=0
  healthy && recovered=1
  if [ "$recovered" = 0 ] && [ "$old_removed" = 1 ] && [ -f "$good_env" ] && ! cmp -s "$good_env" "$DEPLOY_DIR/.env"; then
    log "Bản cũ cũng lỗi với .env hiện tại: dùng lại .env của lần chạy tốt gần nhất, bản vừa sửa lưu ở .env.failed."
    install -m 0600 "$DEPLOY_DIR/.env" "$DEPLOY_DIR/.env.failed"
    install -m 0600 "$good_env" "$DEPLOY_DIR/.env"
    compose "$rollback_ref" down --timeout 10 >/dev/null 2>&1
    compose "$rollback_ref" up -d --no-build
    if healthy; then
      recovered=1
    else
      # .env tốt cũng không cứu được: lỗi ở chỗ khác (vd Caddy), không được âm thầm bỏ bản vừa sửa.
      mv "$DEPLOY_DIR/.env.failed" "$DEPLOY_DIR/.env"
      log "Lỗi không do .env: đã trả lại .env vừa sửa. Sửa xong lỗi thì chạy apply-env.sh để áp dụng."
    fi
  fi
  if [ "$recovered" = 1 ]; then
    log "Đã quay lại bản cũ $old_id."
  else
    log "PRODUCTION DOWN: bản cũ $old_id cũng không qua kiểm tra — cần sửa tay."
  fi
  exit "$code"
}
trap rollback EXIT
# systemd stop/timeout gửi SIGTERM: thoát qua trap EXIT để vẫn quay lại bản cũ.
trap 'exit 143' TERM INT

armed=1
log "Dừng $CONTAINER ($old_id)."
docker stop --time 15 "$CONTAINER" >/dev/null
sudo -n python3 "$DEPLOY_DIR/backup.py" backup "$DB_PATH" "$backup"
docker rm "$CONTAINER" >/dev/null
old_removed=1
[ ! -f "$DEPLOY_DIR/.env" ] || install -m 0600 "$DEPLOY_DIR/.env" "$used_env"
compose "$new_image" up -d --no-build
healthy
armed=0
trap - EXIT TERM INT

# target_tag bị xóa ngay dưới đây: ghi image ID để file luôn trỏ tới bản có thật.
[ "$new_image" != "$target_tag" ] || new_image=$new_id
printf '%s\n' "$new_image" >"$STATE_DIR/current-image"
rm -f "$STATE_DIR/failed-image"
[ ! -f "$used_env" ] || mv "$used_env" "$good_env"
log "Deploy xong: $new_image (backup DB: $backup)."

# Dọn để không đầy đĩa (EC2 chỉ có ~7.6G): giữ image đang chạy + bản trước, giữ
# BACKUP_KEEP backup DB mới nhất. Lỗi dọn không làm hỏng lần deploy đã xong.
set +e +o pipefail
docker rmi "$target_tag" >/dev/null 2>&1
previous_id=$(docker image inspect -f '{{.Id}}' "$ROLLBACK_REF" 2>/dev/null)
docker image ls --no-trunc --format '{{.ID}}' "$IMAGE_REPO" | sort -u | while read -r id; do
  [ "$id" = "$new_id" ] || [ "$id" = "$old_id" ] || [ "$id" = "$previous_id" ] || docker rmi "$id" >/dev/null 2>&1
done
docker image prune -f >/dev/null 2>&1
find "$BACKUP_DIR" -maxdepth 1 -name 'before-*.db' -printf '%T@ %p\n' | sort -rn |
  tail -n +"$((BACKUP_KEEP + 1))" | cut -d' ' -f2- | while read -r f; do
  rm -f "$f"
done
exit 0
