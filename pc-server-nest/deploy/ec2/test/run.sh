#!/bin/bash
# Test autodeploy.sh / deploy.sh / sync-caddyfile.sh / backup.sh / backup.py, không cần Docker hay EC2 thật:
# docker/curl/sudo/python3 được thay bằng stub ghi lại lệnh và giả lập trạng thái.
# Chạy: bash pc-server-nest/deploy/ec2/test/run.sh   (Linux, cần bash + flock; python3 cho test backup.py)
# Biểu thức kiểm tra viết trong nháy đơn có chủ đích (expect eval lúc chạy).
# shellcheck disable=SC2016,SC2034
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
src=$(cd "$here/.." && pwd)
real_python=$(command -v python3 || true)
fails=0
passes=0

ok() { passes=$((passes + 1)); echo "  ok  $1"; }
bad() { fails=$((fails + 1)); echo "  FAIL $1"; }
expect() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

REPO=ghcr.io/test/pc-server-nest
OLD=sha256:old
NEW=sha256:new
DIGEST=$REPO@sha256:feed

write_stubs() {
  mkdir -p "$1"
  # Mô phỏng 1 container pc-server-nest: running = image ID (có file là container tồn tại),
  # stopped = đã dừng, owner = "compose" nếu do compose project mới tạo (down chỉ xoá loại này;
  # container cũ thuộc project khác thì compose up báo trùng tên như Docker thật).
  # Container headscale-caddy: caddyfile_path = đường dẫn Caddyfile trên máy (bind mount; không có file là
  # không có container), caddy_stopped = container đang dừng. Bind mount theo inode như Docker thật:
  # mount_inode/mount_snapshot ghi lúc "container start"; file trên máy đổi inode (mv/git checkout) thì
  # container vẫn thấy snapshot cũ. validated = nội dung lần `caddy validate` cuối (lỗi khi chứa INVALID
  # hoặc có caddy_invalid), caddy_running_config = bản Caddy đang chạy (reload chép bản container thấy; reload_fail).
  cat >"$1/docker" <<'EOF'
#!/bin/bash
S=$STUB_DIR
echo "docker $*" >>"$S/calls"
# Tag cục bộ lưu ở file tag_<tên>; ref khác coi như image của kênh.
resolve() {
  local f="$S/tag_${1//[:\/@]/_}"
  case $1 in sha256:*) echo "$1" ;; *) if [ -f "$f" ]; then cat "$f"; else cat "$S/channel_id"; fi ;; esac
}
remove_container() { rm -f "$S/running" "$S/stopped" "$S/owner"; }
case $1 in
  pull) [ ! -f "$S/pull_fail" ] ;;
  image)
    case $2 in
      inspect)
        case "$4" in
          *RepoDigests*) cat "$S/channel_digest"; echo ;;
          *.Id*) resolve "$5" ;;
        esac ;;
      ls) cat "$S/images" ;;
    esac ;;
  inspect)
    if [ "${*: -1}" = headscale-caddy ]; then
      [ -f "$S/caddyfile_path" ] || exit 1
      case "$3" in
        *State.Running*) [ -f "$S/caddy_stopped" ] && echo false || echo true ;;
        *) cat "$S/caddyfile_path" ;;
      esac
      exit 0
    fi
    [ -f "$S/running" ] && cat "$S/running" ;;
  tag) id=$(resolve "$2"); echo "$id" >"$S/tag_${3//[:\/@]/_}" ;;
  stop) touch "$S/stopped" ;;
  start) [ -f "$S/running" ] && rm -f "$S/stopped" ;;
  rm) [ -f "$S/running" ] || [ "$2" = -f ] || exit 1; remove_container ;;
  rmi) echo "$2" >>"$S/removed" ;;
  exec)
    container_view() {
      local f; f=$(cat "$S/caddyfile_path")
      if [ "$(stat -c %i "$f")" = "$(cat "$S/mount_inode")" ]; then cat "$f"; else cat "$S/mount_snapshot"; fi
    }
    case "$*" in
      *headscale-caddy*)
        [ -f "$S/caddy_stopped" ] && exit 1
        case "$*" in
          *validate*)
            cat >"$S/validated"
            [ -f "$S/caddy_exec_fail" ] && exit 124 # timeout/docker exec lỗi: không có dòng lỗi của Caddy
            if [ -f "$S/caddy_invalid" ] || grep -q INVALID "$S/validated"; then
              echo '{"level":"error","msg":"adapting config using caddyfile: syntax error"}' >&2; exit 1
            fi
            exit 0 ;;
          *reload*)
            echo reload >>"$S/caddy_reloads"
            [ -f "$S/reload_fail" ] && exit 1
            [ "$(cat "$S/reload_fail_nth" 2>/dev/null)" = "$(wc -l <"$S/caddy_reloads")" ] && exit 1
            container_view >"$S/caddy_running_config"; exit ;;
          *"cat /etc/caddy/Caddyfile") container_view; exit ;;
          *HEADSCALE_DOMAIN*) if [ -f "$S/caddy_no_env" ]; then printf '\n\n\n'; else printf '%s\n' headscale.test derp.test landing.test; fi; exit ;;
        esac
        exit 1 ;;
    esac
    cat >/dev/null
    [ -f "$S/edit_env" ] && cp "$S/edit_env" "$PC_DEPLOY_DIR/.env"
    [ -f "$S/running" ] && [ ! -f "$S/stopped" ] || exit 1
    [ -f "$S/smoke_fail_all" ] && exit 1
    [ "$(cat "$S/running")" != "$(cat "$S/smoke_fail_id" 2>/dev/null)" ] ;;
  compose)
    for a in "$@"; do
      case $a in
        up)
          if [ -f "$S/running" ]; then echo 'Conflict. The container name "/pc-server-nest" is already in use' >&2; exit 1; fi
          echo "$PC_SERVER_IMAGE" >>"$S/ups"
          resolve "$PC_SERVER_IMAGE" >"$S/running"
          echo compose >"$S/owner" ;;
        run) [ ! -f "$S/bad_env" ]; exit ;;
        down) [ "$(cat "$S/owner" 2>/dev/null)" = compose ] && remove_container ;;
      esac
    done
    exit 0 ;;
esac
EOF
  cat >"$1/curl" <<'EOF'
#!/bin/bash
url=${*: -1}
echo "curl $url" >>"$STUB_DIR/calls"
if [[ $url == *Caddyfile* ]]; then
  # Tải Caddyfile từ GitHub: -o <file>, in mã HTTP; remote_caddyfile là bản trên nhánh, caddy_fetch_fail giả
  # lập lỗi mạng, caddy_fetch_code đổi mã trả về (vd 302).
  [ -f "$STUB_DIR/caddy_fetch_fail" ] && exit 22
  out=; while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
  # Đứt giữa chừng: curl vẫn in 200 nhưng thoát 18 và file cụt.
  [ -f "$STUB_DIR/caddy_fetch_truncated" ] && { head -c 3 "$STUB_DIR/remote_caddyfile" >"$out"; printf 200; exit 18; }
  cat "$STUB_DIR/remote_caddyfile" >"$out"
  cat "$STUB_DIR/caddy_fetch_code" 2>/dev/null || printf 200
  exit 0
fi
# HTTPS qua Caddy hỏng khi: tls_fail, tls_fail_once (một lần sau reload đầu tiên), .env làm Nest hỏng, hoặc Caddyfile
# đang nạp chứa BREAK-HTTPS (mọi hostname) / BREAK-HEADSCALE (chỉ hostname headscale).
[ -f "$STUB_DIR/tls_fail_once" ] && [ -f "$STUB_DIR/caddy_reloads" ] && { rm "$STUB_DIR/tls_fail_once"; printf 502; exit 0; }
{ [ -f "$STUB_DIR/tls_fail" ] || grep -qs hong-https "$PC_DEPLOY_DIR/.env" || grep -qs BREAK-HTTPS "$STUB_DIR/caddy_running_config"; } && { printf 502; exit 0; }
[[ $url == *headscale.test* ]] && grep -qs BREAK-HEADSCALE "$STUB_DIR/caddy_running_config" && { printf 502; exit 0; }
case ${*: -1} in
  */api/agents|*/api/web/me) printf 401 ;;
  *) printf 200 ;;
esac
EOF
  cat >"$1/sudo" <<'EOF'
#!/bin/bash
[ "$1" = -n ] && shift
exec "$@"
EOF
  cat >"$1/python3" <<'EOF'
#!/bin/bash
echo "python3 ${*:2}" >>"$STUB_DIR/calls"
if [ "$2" = backup ]; then
  [ -f "$STUB_DIR/backup_fail" ] && exit 1
  touch "$4"
fi
exit 0
EOF
  chmod +x "$1"/*
}

# Mỗi ca chạy trong thư mục tạm riêng.
setup() {
  T=$(mktemp -d)
  export STUB_DIR="$T/stub" PC_DEPLOY_DIR="$T/deploy"
  export PC_SERVER_IMAGE_REPO=$REPO PC_DEPLOY_ROLLBACK_REF=pc-server-nest-local:previous
  export PC_SERVER_DATA_DIR="$T/data" PC_DEPLOY_BACKUP_DIR="$T/backups" PC_DEPLOY_STATE_DIR="$T/state"
  export PC_DEPLOY_TLS_HOST=server.test PC_DEPLOY_BACKUP_KEEP=3
  export PC_DEPLOY_CADDYFILE_URL=https://api.test/Caddyfile PC_DEPLOY_RETRY_SLEEP=0
  unset PC_DEPLOY_LOCK_HELD
  mkdir -p "$STUB_DIR" "$PC_DEPLOY_DIR" "$PC_SERVER_DATA_DIR" "$PC_DEPLOY_BACKUP_DIR" "$T/headscale"
  cp "$src"/{common.sh,autodeploy.sh,deploy.sh,apply-env.sh,sync-caddyfile.sh,smoke.cjs,compose.yaml} "$PC_DEPLOY_DIR/"
  # Stack Caddy: bản trên máy = bản Caddy đang chạy = bản trên nhánh (mặc định không có gì để nạp).
  CADDYFILE="$T/headscale/Caddyfile"
  echo 'site { }' >"$CADDYFILE"
  echo "$CADDYFILE" >"$STUB_DIR/caddyfile_path"
  stat -c %i "$CADDYFILE" >"$STUB_DIR/mount_inode"
  cp "$CADDYFILE" "$STUB_DIR/mount_snapshot"
  cp "$CADDYFILE" "$STUB_DIR/caddy_running_config"
  cp "$CADDYFILE" "$STUB_DIR/remote_caddyfile"
  write_stubs "$T/bin"
  export PATH="$T/bin:$ORIG_PATH"
  echo "$OLD" >"$STUB_DIR/running"
  echo "$NEW" >"$STUB_DIR/channel_id"
  printf '%s' "$DIGEST" >"$STUB_DIR/channel_digest"
  printf '%s\n' "$OLD" "$NEW" sha256:stale >"$STUB_DIR/images"
  : >"$STUB_DIR/calls"
}
calls() { cat "$STUB_DIR/calls"; }
run_auto() { OUT=$(bash "$PC_DEPLOY_DIR/autodeploy.sh" 2>&1); RC=$?; }
ORIG_PATH=$PATH

echo "autodeploy: không có bản mới"
setup
echo "$NEW" >"$STUB_DIR/running"
run_auto
expect "thoát 0" '[ $RC = 0 ]'
expect "báo không đổi" '[[ $OUT == *"Không có bản mới"* ]]'
expect "không dừng container" '! calls | grep -q "docker stop"'

echo "autodeploy: bản mới, smoke + HTTPS OK"
setup
for i in 1 2 3 4; do touch -d "2026-01-0$i" "$PC_DEPLOY_BACKUP_DIR/before-old-$i.db"; done
run_auto
expect "thoát 0" '[ $RC = 0 ] || { echo "$OUT"; false; }'
expect "deploy theo digest" '[ "$(cat "$STUB_DIR/ups")" = "$DIGEST" ]'
expect "đánh tag bản cũ để quay lại" '[ "$(cat "$STUB_DIR/tag_pc-server-nest-local_previous")" = "$OLD" ]'
expect "dừng trước khi backup" 'calls | grep -n "" | grep -E "docker stop|python3 backup" | head -1 | grep -q "docker stop"'
expect "backup DB đúng file" 'calls | grep -q "python3 backup $PC_SERVER_DATA_DIR/pcdata.db $PC_DEPLOY_BACKUP_DIR/before-deploy-"'
expect "chạy smoke" 'calls | grep -q "docker exec -i pc-server-nest node -"'
expect "kiểm tra 4 URL HTTPS qua cổng 443" '[ "$(calls | grep -c "^curl https://server.test:443/")" = 4 ]'
expect "ghi current-image" '[ "$(cat "$PC_DEPLOY_STATE_DIR/current-image")" = "$DIGEST" ]'
expect "chỉ xoá image không dùng" '[ "$(grep sha256 "$STUB_DIR/removed")" = sha256:stale ]'
expect "giữ 3 backup mới nhất" '[ "$(ls "$PC_DEPLOY_BACKUP_DIR" | wc -l)" = 3 ] && [ -z "$(ls "$PC_DEPLOY_BACKUP_DIR" | grep -E "old-(1|2)")" ] && ls "$PC_DEPLOY_BACKUP_DIR" | grep -q before-deploy-'

echo "autodeploy: smoke lỗi → khôi phục DB + quay lại"
setup
echo "$NEW" >"$STUB_DIR/smoke_fail_id"
run_auto
expect "thoát khác 0" '[ $RC != 0 ]'
expect "khôi phục DB từ backup vừa tạo" 'calls | grep -q "python3 restore $PC_DEPLOY_BACKUP_DIR/before-deploy-.* $PC_SERVER_DATA_DIR/pcdata.db"'
expect "chạy lại bản cũ" '[ "$(tail -1 "$STUB_DIR/ups")" = pc-server-nest-local:previous ] && [ "$(cat "$STUB_DIR/running")" = "$OLD" ]'
expect "smoke lại bản cũ" '[[ $OUT == *"Đã quay lại bản cũ"* ]]'
expect "ghi failed-image theo image ID" '[ "$(cat "$PC_DEPLOY_STATE_DIR/failed-image")" = "$NEW" ]'
expect "không ghi current-image" '[ ! -f "$PC_DEPLOY_STATE_DIR/current-image" ]'
expect "không dọn image" '[ ! -f "$STUB_DIR/removed" ]'

echo "autodeploy: thử lại 1 lần, lỗi lần 2 thì thôi"
: >"$STUB_DIR/calls"
run_auto
expect "lần 2 vẫn deploy" 'calls | grep -q "docker stop"'
expect "đếm 2 lần lỗi" '[ "$(grep -c "$NEW" "$PC_DEPLOY_STATE_DIR/failed-image")" = 2 ]'
: >"$STUB_DIR/calls"
run_auto
expect "lần 3 thoát 0" '[ $RC = 0 ]'
expect "báo bỏ qua" '[[ $OUT == *"Bỏ qua $DIGEST"* ]]'
expect "không dừng container" '! calls | grep -q "docker stop"'

echo "autodeploy: bản mới hơn sau bản lỗi thì deploy và xoá failed-image"
echo sha256:newer >"$STUB_DIR/channel_id"
printf '%s' "$REPO@sha256:beef" >"$STUB_DIR/channel_digest"
run_auto
expect "thoát 0" '[ $RC = 0 ] || { echo "$OUT"; false; }'
expect "chạy bản mới hơn" '[ "$(cat "$STUB_DIR/running")" = sha256:newer ]'
expect "xoá failed-image" '[ ! -f "$PC_DEPLOY_STATE_DIR/failed-image" ]'

echo "deploy: backup lỗi khi container cũ thuộc compose project khác → bật lại container cũ"
setup
touch "$STUB_DIR/backup_fail"
run_auto
expect "thoát khác 0" '[ $RC != 0 ]'
expect "bật lại container cũ bằng docker start" 'calls | grep -q "docker start pc-server-nest"'
expect "không compose up" '[ ! -f "$STUB_DIR/ups" ]'
expect "không khôi phục DB" '! calls | grep -q "python3 restore"'
expect "bản cũ đang chạy" '[ "$(cat "$STUB_DIR/running")" = "$OLD" ] && [ ! -f "$STUB_DIR/stopped" ]'
expect "ghi failed-image" '[ "$(cat "$PC_DEPLOY_STATE_DIR/failed-image")" = "$NEW" ]'

echo "deploy: bản cũ cũng không qua smoke → báo PRODUCTION DOWN"
setup
touch "$STUB_DIR/smoke_fail_all"
run_auto
expect "thoát khác 0" '[ $RC != 0 ]'
expect "báo PRODUCTION DOWN" '[[ $OUT == *"PRODUCTION DOWN"* ]]'

echo "deploy: HTTPS sai mã → quay lại"
setup
touch "$STUB_DIR/tls_fail"
run_auto
expect "thoát khác 0" '[ $RC != 0 ]'
expect "chạy lại bản cũ" '[ "$(cat "$STUB_DIR/running")" = "$OLD" ]'

echo "deploy: không có container đang chạy → không làm gì"
setup
rm "$STUB_DIR/running"
OUT=$(bash "$PC_DEPLOY_DIR/deploy.sh" "$DIGEST" 2>&1); RC=$?
expect "thoát khác 0" '[ $RC != 0 ]'
expect "không compose up" '[ ! -f "$STUB_DIR/ups" ]'

echo "deploy tay: quay về pc-server-nest-local:previous"
setup
echo sha256:older >"$STUB_DIR/tag_pc-server-nest-local_previous"
OUT=$(bash "$PC_DEPLOY_DIR/deploy.sh" pc-server-nest-local:previous 2>&1); RC=$?
expect "thoát 0" '[ $RC = 0 ] || { echo "$OUT"; false; }'
expect "chạy bản trước, không phải bản đang chạy" '[ "$(cat "$STUB_DIR/running")" = sha256:older ]'
expect "previous giờ là bản vừa thay" '[ "$(cat "$STUB_DIR/tag_pc-server-nest-local_previous")" = "$OLD" ]'

expect "current-image trỏ tới image còn tồn tại" '[ "$(cat "$PC_DEPLOY_STATE_DIR/current-image")" = sha256:older ]'

echo "apply-env: kiểm tra .env bằng compose, đúng bản đang chạy"
setup
bash "$PC_DEPLOY_DIR/apply-env.sh" check >/dev/null 2>&1; RC=$?
expect "check hợp lệ thì không đụng server" '[ $RC = 0 ] && calls | grep -q "compose.* run .*check-config.js" && ! calls | grep -q "docker stop"'
touch "$STUB_DIR/bad_env"
bash "$PC_DEPLOY_DIR/apply-env.sh" >/dev/null 2>&1; RC=$?
expect ".env sai thì không đụng server" '[ $RC != 0 ] && ! calls | grep -q "docker stop"'
rm "$STUB_DIR/bad_env"
OUT=$(bash "$PC_DEPLOY_DIR/apply-env.sh" 2>&1); RC=$?
expect ".env đúng thì chạy lại đúng bản cũ" '[ $RC = 0 ] && [ "$(cat "$STUB_DIR/ups")" = "$OLD" ] || { echo "$OUT"; false; }'
setup
echo sha256:older >"$STUB_DIR/tag_pc-server-nest-local_previous"
printf '%s\n' "$OLD" sha256:older >"$STUB_DIR/images"
bash "$PC_DEPLOY_DIR/apply-env.sh" >/dev/null 2>&1
expect "chạy lại bản cũ thì vẫn còn bản trước để quay về" '[ "$(cat "$STUB_DIR/tag_pc-server-nest-local_previous")" = sha256:older ] && ! grep -q sha256:older "$STUB_DIR/removed"'
bash "$PC_DEPLOY_DIR/deploy.sh" pc-server-nest-local:previous >/dev/null 2>&1
expect "và quay về được thật" '[ "$(cat "$STUB_DIR/running")" = sha256:older ]'
setup
echo "$OLD" >"$STUB_DIR/tag_pc-server-nest-local_previous"
OUT=$(bash "$PC_DEPLOY_DIR/deploy.sh" pc-server-nest-local:previous 2>&1); RC=$?
expect "bản trước trùng bản đang chạy thì báo lỗi, không dừng server" '[ $RC != 0 ] && ! calls | grep -q "docker stop"'
setup
echo tot >"$PC_DEPLOY_DIR/.env"
bash "$PC_DEPLOY_DIR/apply-env.sh" >/dev/null 2>&1
echo hong-https >"$PC_DEPLOY_DIR/.env"
OUT=$(bash "$PC_DEPLOY_DIR/apply-env.sh" 2>&1); RC=$?
expect ".env mới làm hỏng HTTPS: tự dùng lại .env tốt" '[ $RC != 0 ] && [ "$(cat "$PC_DEPLOY_DIR/.env")" = tot ] && [[ $OUT == *"Đã quay lại bản cũ"* ]] || { echo "$OUT"; false; }'
expect "giữ bản vừa sửa để xem lại, chỉ chủ đọc được" '[ "$(cat "$PC_DEPLOY_DIR/.env.failed")" = hong-https ] && [ "$(stat -c %a "$PC_DEPLOY_DIR/.env.failed" "$PC_DEPLOY_STATE_DIR/env.good" | sort -u)" = 600 ]'
setup
echo tot >"$PC_DEPLOY_DIR/.env"
bash "$PC_DEPLOY_DIR/apply-env.sh" >/dev/null 2>&1
echo moi-va-dung >"$PC_DEPLOY_DIR/.env"
touch "$STUB_DIR/tls_fail"
OUT=$(bash "$PC_DEPLOY_DIR/apply-env.sh" 2>&1); RC=$?
expect "lỗi không do .env (Caddy hỏng): trả lại .env vừa sửa" '[ $RC != 0 ] && [ "$(cat "$PC_DEPLOY_DIR/.env")" = moi-va-dung ] && [ ! -f "$PC_DEPLOY_DIR/.env.failed" ] && [[ $OUT == *"PRODUCTION DOWN"* ]] || { echo "$OUT"; false; }'
setup
echo tot >"$PC_DEPLOY_DIR/.env"
echo sua-luc-dang-deploy >"$STUB_DIR/edit_env"
bash "$PC_DEPLOY_DIR/apply-env.sh" >/dev/null 2>&1
expect ".env sửa trong lúc đang deploy chưa được coi là tốt" '[ "$(cat "$PC_DEPLOY_STATE_DIR/env.good")" = tot ] && [ "$(cat "$PC_DEPLOY_DIR/.env")" = sua-luc-dang-deploy ]'
bash "$PC_DEPLOY_DIR/apply-env.sh" sai >/dev/null 2>&1; RC=$?
expect "tham số lạ thoát 2" '[ $RC = 2 ]'

echo "install.sh: chép đủ file, điền đường dẫn vào unit, chỉ bật timer được yêu cầu"
T=$(mktemp -d); mkdir -p "$T/bin" "$T/units"
cat >"$T/bin/sudo" <<'EOS'
#!/bin/bash
[ "$1" = -n ] && shift
if [ "$1" = tee ]; then exec tee "$FAKE_UNITS/$(basename "$2")"; fi
exec "$@"
EOS
printf '#!/bin/bash\necho "$*" >>"$FAKE_UNITS/systemctl"\n' >"$T/bin/systemctl"
printf '#!/bin/bash\n[ "$1" = inspect ] && cat "$FAKE_UNITS/created" 2>/dev/null\nexit 0\n' >"$T/bin/docker"
chmod +x "$T/bin"/*
echo A=1 >"$T/env"; touch -d '2026-01-01T00:00:00Z' "$T/env"
echo 2026-01-02T00:00:00.123456789Z >"$T/units/created"
install_run() { OUT=$(PATH="$T/bin:$ORIG_PATH" FAKE_UNITS="$T/units" bash "$1" --dir "$T/dir" "${@:2}" 2>&1); RC=$?; }
install_run "$src/install.sh" --env "$T/env"
expect "cài xong" '[ $RC = 0 ] || { echo "$OUT"; false; }'
expect "chép mọi file của bộ deploy" '[ -z "$(cd "$src" && find . -maxdepth 1 -type f ! -name ".*" | while read -r f; do [ -f "$T/dir/$f" ] || echo "$f"; done)" ]'
expect "script nào cũng chạy được" '[ -x "$T/dir/apply-env.sh" ] && [ -x "$T/dir/backup.sh" ] && [ -x "$T/dir/deploy.sh" ] && [ -x "$T/dir/sync-caddyfile.sh" ]'
expect ".env chỉ chủ đọc được" '[ "$(stat -c %a "$T/dir/.env")" = 600 ]'
expect "nhớ .env mà container đang chạy dùng" 'cmp -s "$T/dir/.env" "$T/dir/state/env.good"'
rm "$T/dir/state/env.good"; echo A=chua-thu >"$T/dir/.env"
install_run "$src/install.sh"
expect ".env sửa sau khi container chạy thì không coi là tốt" '[ $RC = 0 ] && [ ! -f "$T/dir/state/env.good" ] && [[ $OUT == *"apply-env.sh"* ]] || { echo "$OUT"; false; }'
expect "unit không còn chỗ trống" '[ "$(ls "$T/units"/pc-server-* | wc -l)" = 4 ] && ! grep -q "@[A-Z_]*@" "$T/units"/pc-server-*'
expect "chưa bật timer nào" '! grep -q enable "$T/units/systemctl"'
install_run "$T/dir/install.sh" --enable-backup
expect "bật riêng timer backup" '[ $RC = 0 ] && grep -q "enable --now pc-server-backup.timer" "$T/units/systemctl" && ! grep -q "enable --now pc-server-autodeploy" "$T/units/systemctl" || { echo "$OUT"; false; }'

echo "deploy: thiếu tham số"
setup
OUT=$(bash "$PC_DEPLOY_DIR/deploy.sh" 2>&1); RC=$?
expect "thoát 2" '[ $RC = 2 ]'

echo "autodeploy: lần khác đang giữ khoá"
setup
mkdir -p "$PC_DEPLOY_STATE_DIR"
flock "$PC_DEPLOY_STATE_DIR/lock" sleep 5 &
holder=$!
sleep 0.5
run_auto
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
expect "thoát 0" '[ $RC = 0 ]'
expect "không kéo image" '! calls | grep -q "docker pull"'
flock "$PC_DEPLOY_STATE_DIR/lock" sleep 5 &
holder=$!
sleep 0.5
OUT=$(bash "$PC_DEPLOY_DIR/deploy.sh" "$DIGEST" 2>&1); RC=$?
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
expect "deploy tay khi bận thì thoát khác 0" '[ $RC != 0 ] && ! calls | grep -q "docker stop"'

echo "autodeploy: kéo image lỗi → production không bị đụng"
setup
touch "$STUB_DIR/pull_fail"
run_auto
expect "thoát khác 0" '[ $RC != 0 ]'
expect "không dừng container" '! calls | grep -q "docker stop"'

echo "caddyfile: giống bản đang chạy → chỉ tải về so sánh"
setup
echo "$NEW" >"$STUB_DIR/running"
run_auto
expect "thoát 0" '[ $RC = 0 ] || { echo "$OUT"; false; }'
expect "tải Caddyfile từ nhánh, so với bản container đang thấy" 'calls | grep -q "^curl https://api.test/Caddyfile" && calls | grep -q "^docker exec headscale-caddy cat /etc/caddy/Caddyfile$"'
expect "không validate, không reload, không kiểm HTTPS" '! calls | grep -qE "caddy (validate|reload)" && ! calls | grep -q "^curl https://server.test"'
expect "không để file tạm" '[ -z "$(ls "$PC_DEPLOY_STATE_DIR" | grep "Caddyfile\.\(new\|running\)")" ]'

echo "caddyfile: khác → validate trong container, kiểm HTTPS, sao lưu, ghi đè tại chỗ, reload, kiểm lại"
setup
echo "$NEW" >"$STUB_DIR/running"
for i in 1 2 3 4; do touch -d "2026-01-0$i" "$PC_DEPLOY_BACKUP_DIR/Caddyfile.before-old-$i"; done
inode=$(stat -c %i "$CADDYFILE")
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "thoát 0" '[ $RC = 0 ] || { echo "$OUT"; false; }'
expect "validate đúng nội dung mới qua stdin trong container caddy" 'cmp -s "$STUB_DIR/validated" "$STUB_DIR/remote_caddyfile" && calls | grep -q "^docker exec -i headscale-caddy caddy validate --config - --adapter caddyfile$"'
expect "validate trước khi kiểm HTTPS" 'calls | grep -n "" | grep -E "caddy validate|curl https://server" | head -1 | grep -q validate'
expect "ghi đè đúng file bind mount, giữ inode" 'cmp -s "$CADDYFILE" "$STUB_DIR/remote_caddyfile" && [ "$(stat -c %i "$CADDYFILE")" = "$inode" ]'
expect "reload đúng file trong container, sau khi ghi" 'calls | grep -q "^docker exec headscale-caddy caddy reload --config /etc/caddy/Caddyfile$" && cmp -s "$STUB_DIR/caddy_running_config" "$STUB_DIR/remote_caddyfile"'
expect "kiểm 4 URL Nest trước và sau reload" '[ "$(calls | grep -c "^curl https://server.test:443/")" = 8 ]'
expect "kiểm cả Headscale, DERP, landing (domain từ env container)" '[ "$(calls | grep -c "^curl https://headscale.test:443/health")" = 2 ] && [ "$(calls | grep -c "^curl https://derp.test:443/derp/probe")" = 2 ] && [ "$(calls | grep -c "^curl https://landing.test:443/")" = 2 ]'
expect "xoá marker pending khi xong" '[ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.pending" ]'
expect "sao lưu bản cũ, giữ 3 bản mới nhất" '[ "$(cat "$(ls -t "$PC_DEPLOY_BACKUP_DIR"/Caddyfile.before-* | head -1)")" = "site { }" ] && [ "$(ls "$PC_DEPLOY_BACKUP_DIR" | grep -c Caddyfile.before-)" = 3 ] && [ ! -e "$PC_DEPLOY_BACKUP_DIR/Caddyfile.before-old-1" ]'
expect "báo đã nạp" '[[ $OUT == *"Đã nạp Caddyfile mới"* ]]'
expect "vẫn kiểm image Nest" '[[ $OUT == *"Không có bản mới"* ]]'
: >"$STUB_DIR/calls"
run_auto
expect "lần sau không nạp lại" '[ $RC = 0 ] && ! calls | grep -qE "caddy (validate|reload)"'

echo "caddyfile: không hợp lệ → giữ bản cũ, không reload, Nest vẫn deploy"
setup
printf 'INVALID {\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "thoát 0" '[ $RC = 0 ] || { echo "$OUT"; false; }'
expect "file trên máy giữ nguyên" '[ "$(cat "$CADDYFILE")" = "site { }" ]'
expect "không reload, không kiểm HTTPS trước khi Nest deploy" '! calls | grep -q "caddy reload" && [ "$(calls | grep -c "^curl https://server.test:443/")" = 4 ]'
expect "báo rõ và lưu bản lỗi" '[[ $OUT == *"không hợp lệ"* ]] && cmp -s "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected" "$STUB_DIR/remote_caddyfile"'
expect "Nest vẫn deploy bản mới" '[ "$(cat "$STUB_DIR/running")" = "$NEW" ]'
: >"$STUB_DIR/calls"
run_auto
expect "lần sau không validate lại bản lỗi đã biết" '[ $RC = 0 ] && ! calls | grep -q "caddy validate" && [[ $OUT == *"vẫn là bản lỗi đã báo"* ]]'
rm "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected"
run_auto
expect "xoá Caddyfile.rejected thì thử lại" 'calls | grep -q "caddy validate" && [ -f "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected" ]'
printf 'sua-roi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "nhánh có bản khác thì thử lại và nạp" '[ $RC = 0 ] && cmp -s "$CADDYFILE" "$STUB_DIR/remote_caddyfile" && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected" ]'

echo "caddyfile: validate không chạy được (timeout/docker exec) → không đánh dấu bản lỗi"
setup
touch "$STUB_DIR/caddy_exec_fail"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "báo để lượt sau, không có Caddyfile.rejected, không reload" '[ $RC = 0 ] && [[ $OUT == *"Không chạy được caddy validate"* ]] && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected" ] && ! calls | grep -q "caddy reload"'

echo "caddyfile: không đọc được domain từ env container → không đổi"
setup
touch "$STUB_DIR/caddy_no_env"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "báo thiếu domain, không ghi, không reload" '[ $RC = 0 ] && [[ $OUT == *"HEADSCALE_DOMAIN/DERP_DOMAIN"* ]] && [ "$(cat "$CADDYFILE")" = "site { }" ] && ! calls | grep -q "caddy reload"'

echo "caddyfile: tải lỗi hoặc rỗng → giữ bản cũ, Nest vẫn deploy"
setup
touch "$STUB_DIR/caddy_fetch_fail"
run_auto
expect "tải lỗi: thoát 0, báo lỗi, Nest deploy" '[ $RC = 0 ] && [[ $OUT == *"Không tải được Caddyfile"* ]] && [ "$(cat "$STUB_DIR/running")" = "$NEW" ]'
setup
printf 302 >"$STUB_DIR/caddy_fetch_code"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "mã khác 200 (redirect): không nhận" '[ $RC = 0 ] && [[ $OUT == *"HTTP 302"* ]] && ! calls | grep -qE "caddy (validate|reload)"'
setup
touch "$STUB_DIR/caddy_fetch_truncated"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "curl đứt giữa chừng (200 nhưng thoát 18): không nhận file cụt" '[ $RC = 0 ] && [[ $OUT == *"Không tải được Caddyfile"* ]] && ! calls | grep -qE "caddy (validate|reload)"'
setup
: >"$STUB_DIR/remote_caddyfile"
run_auto
expect "rỗng: không ghi, không reload" '[ $RC = 0 ] && [ "$(cat "$CADDYFILE")" = "site { }" ] && ! calls | grep -qE "caddy (validate|reload)"'

echo "caddyfile: HTTPS hỏng sau reload → trả bản cũ và nạp lại"
setup
echo "$NEW" >"$STUB_DIR/running"
printf 'BREAK-HTTPS {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "thoát 0" '[ $RC = 0 ] || { echo "$OUT"; false; }'
expect "file và Caddy trở về bản cũ" '[ "$(cat "$CADDYFILE")" = "site { }" ] && [ "$(cat "$STUB_DIR/caddy_running_config")" = "site { }" ] && [ "$(wc -l <"$STUB_DIR/caddy_reloads")" = 2 ]'
expect "báo quay lại, đánh dấu bản lỗi, xoá pending" '[[ $OUT == *"Đã quay lại Caddyfile cũ"* ]] && cmp -s "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected" "$STUB_DIR/remote_caddyfile" && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.pending" ]'
expect "thử lại HTTPS 3 lần trước khi kết luận" '[ "$(calls | grep -c "^curl https://server.test:443/api/agents")" -ge 5 ]'

echo "caddyfile: quay lại mà reload bản cũ lỗi → giữ marker pending, lượt sau nạp lại bản cũ"
setup
echo "$NEW" >"$STUB_DIR/running"
printf 'BREAK-HTTPS {\n}\n' >"$STUB_DIR/remote_caddyfile"
echo 2 >"$STUB_DIR/reload_fail_nth" # reload thứ 2 (nạp lại bản cũ) lỗi
run_auto
expect "báo PRODUCTION DOWN và giữ pending" '[ $RC = 0 ] && [[ $OUT == *"PRODUCTION DOWN"* ]] && [ -f "$PC_DEPLOY_STATE_DIR/Caddyfile.pending" ] || { echo "$OUT"; false; }'
expect "Caddy vẫn đang chạy bản hỏng (file trên máy đã là bản cũ)" 'grep -q BREAK-HTTPS "$STUB_DIR/caddy_running_config" && [ "$(cat "$CADDYFILE")" = "site { }" ]'
rm "$STUB_DIR/reload_fail_nth"
run_auto
expect "lượt sau: nạp lại bản cũ, xoá pending, rồi bỏ qua bản lỗi đã biết" '[ $RC = 0 ] && [ "$(cat "$STUB_DIR/caddy_running_config")" = "site { }" ] && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.pending" ] && [[ $OUT == *"vẫn là bản lỗi đã báo"* ]] || { echo "$OUT"; false; }'

echo "caddyfile: Headscale hỏng sau reload còn Nest tốt → vẫn quay lại"
setup
echo "$NEW" >"$STUB_DIR/running"
printf 'BREAK-HEADSCALE {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "quay lại bản cũ" '[ $RC = 0 ] && [ "$(cat "$STUB_DIR/caddy_running_config")" = "site { }" ] && [[ $OUT == *"Đã quay lại Caddyfile cũ"* ]] || { echo "$OUT"; false; }'

echo "caddyfile: HTTPS lỗi thoáng qua một lần sau reload → thử lại, nạp thành công"
setup
echo "$NEW" >"$STUB_DIR/running"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
touch "$STUB_DIR/tls_fail_once" # stub chỉ áp dụng sau khi đã có reload
run_auto
expect "thoát 0, đã nạp, chỉ reload 1 lần" '[ $RC = 0 ] && [[ $OUT == *"Đã nạp Caddyfile mới"* ]] && [ "$(wc -l <"$STUB_DIR/caddy_reloads")" = 1 ] || { echo "$OUT"; false; }'
expect "có một lần 502 rồi mới qua" '[[ $OUT == *"HTTP 502"* ]]'

echo "caddyfile: reload lỗi → trả file cũ, không đánh dấu bản lỗi (thử lại lần sau)"
setup
echo "$NEW" >"$STUB_DIR/running"
touch "$STUB_DIR/reload_fail"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "thoát 0, file về bản cũ" '[ $RC = 0 ] && [ "$(cat "$CADDYFILE")" = "site { }" ] && [[ $OUT == *"reload lỗi"* ]]'
expect "chưa đánh dấu bản lỗi" '[ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected" ]'

echo "caddyfile: bind mount lệch inode (git checkout/mv) → báo cần recreate, trả bản cũ, không reload"
setup
echo "$NEW" >"$STUB_DIR/running"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
cp "$STUB_DIR/remote_caddyfile" "$T/headscale/Caddyfile.tmp" && mv "$T/headscale/Caddyfile.tmp" "$CADDYFILE" # inode mới, như git checkout
run_auto
expect "thoát 0, báo lệch inode" '[ $RC = 0 ] && [[ $OUT == *"lệch inode"* ]] && [[ $OUT == *"force-recreate caddy"* ]] || { echo "$OUT"; false; }'
expect "không reload, không nhận là đã nạp" '! calls | grep -q "caddy reload" && [[ $OUT != *"Đã nạp"* ]]'
expect "file trên máy trả về bản container đang thấy" '[ "$(cat "$CADDYFILE")" = "site { }" ] && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.pending" ]'
OUT=$(bash "$PC_DEPLOY_DIR/sync-caddyfile.sh" check 2>&1); RC=$?
expect "check sau đó chạy được (file máy đã trả về bằng bản container thấy)" '[ $RC = 0 ] || { echo "$OUT"; false; }'

echo "caddyfile: lượt trước bị ngắt giữa cp và reload → lượt sau trả bản cũ rồi làm lại"
setup
echo "$NEW" >"$STUB_DIR/running"
mkdir -p "$PC_DEPLOY_STATE_DIR"
echo 'ban-cu { }' >"$PC_DEPLOY_BACKUP_DIR/Caddyfile.before-x"
echo "$PC_DEPLOY_BACKUP_DIR/Caddyfile.before-x" >"$PC_DEPLOY_STATE_DIR/Caddyfile.pending"
echo 'do-dang { }' >"$CADDYFILE"
run_auto
expect "trả bản cũ và reload trước" '[ $RC = 0 ] && [[ $OUT == *"bị ngắt giữa chừng"* ]] && [ "$(head -1 "$STUB_DIR/caddy_reloads")" = reload ] || { echo "$OUT"; false; }'
expect "rồi nạp bản trên nhánh như thường" '[ "$(cat "$STUB_DIR/caddy_running_config")" = "site { }" ] && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.pending" ]'
setup
mkdir -p "$PC_DEPLOY_STATE_DIR"
echo 'ban-cu { }' >"$PC_DEPLOY_BACKUP_DIR/Caddyfile.before-x"
echo "$PC_DEPLOY_BACKUP_DIR/Caddyfile.before-x" >"$PC_DEPLOY_STATE_DIR/Caddyfile.pending"
echo 'do-dang { }' >"$CADDYFILE"
touch "$STUB_DIR/caddy_fetch_fail"
run_auto
expect "Caddy nạp đúng bản cũ từ backup (GitHub lỗi nên dừng ở đó)" '[ "$(cat "$STUB_DIR/caddy_running_config")" = "ban-cu { }" ] && [ "$(cat "$CADDYFILE")" = "ban-cu { }" ] && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.pending" ]'

echo "caddyfile: container caddy đang dừng → để lượt sau, không đánh dấu bản lỗi"
setup
touch "$STUB_DIR/caddy_stopped"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "báo không chạy, không validate, Nest vẫn deploy" '[ $RC = 0 ] && [[ $OUT == *"không chạy"* ]] && ! calls | grep -q "caddy validate" && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected" ] && [ "$(cat "$STUB_DIR/running")" = "$NEW" ]'

echo "caddyfile: TLS_HOST rỗng → không tự nạp"
setup
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
PC_DEPLOY_TLS_HOST='' run_auto
expect "báo và không đụng Caddy" '[ $RC = 0 ] && [[ $OUT == *"PC_DEPLOY_TLS_HOST rỗng"* ]] && ! calls | grep -qE "caddy (validate|reload)"'

echo "caddyfile: HTTPS đang lỗi sẵn → không đổi"
setup
echo "$NEW" >"$STUB_DIR/running"
touch "$STUB_DIR/tls_fail"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "không ghi, không reload, báo rõ" '[ "$(cat "$CADDYFILE")" = "site { }" ] && ! calls | grep -q "caddy reload" && [[ $OUT == *"đang lỗi sẵn"* ]]'

echo "caddyfile: không có container caddy hoặc tắt bằng URL rỗng → bỏ qua"
setup
rm "$STUB_DIR/caddyfile_path"
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
run_auto
expect "không có container: báo, file giữ nguyên, Nest deploy" '[ $RC = 0 ] && [[ $OUT == *"Không thấy container headscale-caddy"* ]] && [ "$(cat "$CADDYFILE")" = "site { }" ] && [ "$(cat "$STUB_DIR/running")" = "$NEW" ]'
setup
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
PC_DEPLOY_CADDYFILE_URL='' run_auto
expect "URL rỗng: không tải, không đụng Caddy" '[ $RC = 0 ] && ! calls | grep -q Caddyfile && ! calls | grep -qE "caddy (validate|reload)"'

echo "sync-caddyfile.sh check: tải, validate, in khác biệt, không ghi, không nạp"
setup
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
OUT=$(bash "$PC_DEPLOY_DIR/sync-caddyfile.sh" check 2>&1); RC=$?
expect "thoát 0, có validate, có diff" '[ $RC = 0 ] && calls | grep -q "caddy validate" && [[ $OUT == *"+moi {"* ]] || { echo "$OUT"; false; }'
expect "không ghi, không reload, không kiểm HTTPS" '[ "$(cat "$CADDYFILE")" = "site { }" ] && ! calls | grep -q "caddy reload" && ! calls | grep -q "^curl https://server"'
printf 'INVALID {\n' >"$STUB_DIR/remote_caddyfile"
OUT=$(bash "$PC_DEPLOY_DIR/sync-caddyfile.sh" check 2>&1); RC=$?
expect "check với bản không hợp lệ: báo lỗi, không ghi state" '[ $RC != 0 ] && [[ $OUT == *"không hợp lệ"* ]] && [ ! -f "$PC_DEPLOY_STATE_DIR/Caddyfile.rejected" ]'
: >"$STUB_DIR/calls"
flock "$PC_DEPLOY_STATE_DIR/lock" sleep 5 &
holder=$!
sleep 0.5
printf 'moi {\n}\n' >"$STUB_DIR/remote_caddyfile"
OUT=$(bash "$PC_DEPLOY_DIR/sync-caddyfile.sh" 2>&1); RC=$?
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
expect "chạy tay khi deploy khác đang chạy: thoát 1, không đụng gì" '[ $RC = 1 ] && ! calls | grep -qE "caddy (validate|reload)"'
OUT=$(bash "$PC_DEPLOY_DIR/sync-caddyfile.sh" sai 2>&1); RC=$?
expect "tham số lạ thoát 2" '[ $RC = 2 ]'

echo "backup.py: sao lưu rồi khôi phục SQLite WAL"
if [ -z "$real_python" ]; then
  bad "cần python3 để test backup.py"
else
  T=$(mktemp -d)
  db="$T/pcdata.db"
  "$real_python" - "$db" <<'EOF'
import sqlite3, sys
c = sqlite3.connect(sys.argv[1]); c.execute('PRAGMA journal_mode=WAL')
for t in ('agents', 'clients', 'client_host_access', 'pair_attempts'):
    c.execute(f'CREATE TABLE {t} (id INTEGER)')
c.execute("INSERT INTO agents VALUES (1)"); c.commit()
EOF
  "$real_python" "$src/backup.py" backup "$db" "$T/b.db" >/dev/null
  expect "tạo file backup" '[ -s "$T/b.db" ]'
  "$real_python" -c "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('INSERT INTO agents VALUES (2)'); c.commit()" "$db"
  "$real_python" "$src/backup.py" restore "$T/b.db" "$db" >/dev/null
  n=$("$real_python" -c "import sqlite3,sys; print(sqlite3.connect(sys.argv[1]).execute('SELECT count(*) FROM agents').fetchone()[0])" "$db")
  expect "khôi phục về đúng nội dung backup" '[ "$n" = 1 ]'
  "$real_python" "$src/backup.py" backup "$db" "$T/b.db" >/dev/null 2>&1; RC=$?
  expect "không ghi đè backup đã có" '[ $RC != 0 ]'
  rows() { "$real_python" -c "import sqlite3,sys; print(sqlite3.connect(sys.argv[1]).execute('SELECT count(*) FROM agents').fetchone()[0])" "$1" 2>&1; }
  # Chỉ root mới chown sang uid khác được; CI chạy user thường thì chủ sở hữu phải giữ là chính mình.
  if [ "$(id -u)" = 0 ]; then owner=10001; else owner=$(id -u); fi
  own() { if [ "$owner" = 10001 ]; then chown "$owner:$owner" "$@"; fi; }
  for broken in zero garbage truncated empty missing stale-wal; do
    cp "$T/b.db" "$db"; own "$db"; chmod 640 "$db"; rm -f "$db"-wal "$db"-shm
    case $broken in
      zero) dd if=/dev/zero of="$db" bs=4096 count=1 conv=notrunc 2>/dev/null ;;
      garbage) head -c 5000 /dev/urandom >"$db" ;;
      truncated) truncate -s 5000 "$db" ;;
      empty) : >"$db" ;;
      missing) rm "$db" ;;
      stale-wal) head -c 5000 /dev/urandom >"$db-wal"; head -c 32768 /dev/urandom >"$db-shm" ;;
    esac
    own "$T"
    OUT=$("$real_python" "$src/backup.py" restore "$T/b.db" "$db" 2>&1); RC=$?
    expect "khôi phục khi DB đích: $broken" '[ $RC = 0 ] && [ "$(rows "$db")" = 1 ] || { echo "$OUT"; false; }'
    expect "  giữ chủ sở hữu, không sót file tạm" '[ "$(stat -c %u "$db")" = "$owner" ] && [ -z "$(ls "$T" | grep restoring)" ]'
  done
  head -c 5000 /dev/urandom >"$T/bad.db"
  "$real_python" "$src/backup.py" restore "$T/bad.db" "$db" >/dev/null 2>&1; RC=$?
  expect "file backup hỏng thì DB đang có còn nguyên" '[ $RC != 0 ] && [ "$(rows "$db")" = 1 ] && [ -z "$(ls "$T" | grep restoring)" ]'
fi

echo "backup.sh: sao lưu hằng ngày + chép ra ngoài (rclone giả = một thư mục)"
if [ -z "$real_python" ]; then
  bad "cần python3 để test backup.sh"
else
  T=$(mktemp -d)
  mkdir -p "$T/bin" "$T/deploy" "$T/data" "$T/remote" "$T/backups"
  cp "$src"/{common.sh,backup.sh,backup.py} "$T/deploy/"
  cat >"$T/bin/sudo" <<'EOS'
#!/bin/bash
[ "$1" = -n ] && shift
exec "$@"
EOS
  cat >"$T/bin/rclone" <<'EOS'
#!/bin/bash
[ -f "$FAKE_REMOTE/.fail" ] && exit 1
path() { echo "${1/#fake:/$FAKE_REMOTE/}"; }
case $1 in
  copy) [ -f "$FAKE_REMOTE/.drop" ] || cp -n "$2"/daily-*.db.gz "$(path "$3")/" ;;
  copyto) cp "$(path "$2")" "$3" ;;
  lsf) cd "$(path "$2")" && ls ;;
esac
EOS
  chmod +x "$T/bin"/*
  make_db() {
    "$real_python" - "$1" <<'EOS'
import sqlite3, sys
c = sqlite3.connect(sys.argv[1]); c.execute('PRAGMA journal_mode=WAL')
for t in ('agents', 'ledger'):
    c.execute(f'CREATE TABLE {t} (id INTEGER)')
c.execute('INSERT INTO ledger VALUES (1)'); c.commit()
EOS
  }
  make_db "$T/data/pcdata.db"
  daily() {
    OUT=$(env -u PC_DEPLOY_LOCK_HELD PATH="$T/bin:$(dirname "$real_python"):$PATH" FAKE_REMOTE="$T/remote" \
      PC_DEPLOY_DIR="$T/deploy" PC_SERVER_DATA_DIR="$T/data" PC_DEPLOY_BACKUP_DIR="$T/backups" \
      PC_BACKUP_MIN_FREE="${MIN_FREE:-0}" bash "$T/deploy/backup.sh" "$@" 2>&1); RC=$?
  }
  count() { find "$1" -maxdepth 1 -name 'daily-*.db.gz' | wc -l; }

  daily
  expect "chưa đặt chỗ chứa ngoài: vẫn sao lưu trên máy" '[ $RC = 0 ] && [ "$(count "$T/backups")" = 1 ] || { echo "$OUT"; false; }'
  expect "và cảnh báo" '[[ $OUT == *"CẢNH BÁO"* ]]'
  expect "file chỉ chủ đọc được" '[ "$(stat -c %a "$T"/backups/daily-*.db.gz)" = 600 ]'
  expect "không để sót thư mục tạm" '[ -z "$(find "$T/backups" -name ".work-*")" ]'
  daily verify
  expect "verify khi chưa đặt chỗ chứa ngoài thì báo lỗi" '[ $RC != 0 ]'

  echo 'PC_BACKUP_REMOTE=fake:' >"$T/deploy/backup.env"
  echo 'PC_BACKUP_DAILY_KEEP=3' >>"$T/deploy/backup.env"
  touch "$T/remote/.fail"
  sleep 1
  daily
  expect "chép ra ngoài lỗi thì thoát khác 0 để systemd báo đỏ" '[ $RC != 0 ] && [[ $OUT == *"BACKUP LỖI"* ]]'
  expect "bản trên máy vẫn còn" '[ "$(count "$T/backups")" = 2 ]'
  rm "$T/remote/.fail"
  for day in 01 02 03; do cp "$(find "$T/backups" -name 'daily-*' | head -n 1)" "$T/backups/daily-200001${day}T000000Z.db.gz"; done
  touch "$T/backups/before-deploy-x.db"
  sleep 1
  daily
  expect "lần sau chép bù bản đã lỗi" '[ $RC = 0 ] && [ "$(count "$T/remote")" = 3 ] || { echo "$OUT"; ls "$T/remote"; false; }'
  expect "giữ đúng số bản mới nhất" '[ "$(count "$T/backups")" = 3 ] && [ ! -f "$T/backups/daily-20000103T000000Z.db.gz" ]'
  expect "không xóa backup của deploy" '[ -f "$T/backups/before-deploy-x.db" ]'

  daily verify
  expect "verify đọc được bản ngoài, có bảng tiền" '[ $RC = 0 ] && [[ $OUT == *"ledger: 1"* ]] || { echo "$OUT"; false; }'
  mkdir "$T/fresh"
  mv "$T/data/pcdata.db" "$T/fresh/"
  daily verify
  expect "máy mới chưa có DB vẫn verify được" '[ $RC = 0 ] || { echo "$OUT"; false; }'
  mv "$T/fresh/pcdata.db" "$T/data/"
  mkdir "$T/keep"; dailies=("$T/remote"/daily-*); newest=$(basename "${dailies[-1]}"); mv "$T/remote"/daily-* "$T/keep/"
  cp "$T/keep/$newest" "$T/remote/daily-20250101T193000Z.db.gz"
  daily verify
  expect "bản mới nhất quá 36 giờ thì báo lỗi" '[ $RC != 0 ] && [[ $OUT == *"quá 36 giờ"* ]] || { echo "$OUT"; false; }'
  rm "$T/remote"/daily-*; mv "$T/keep"/* "$T/remote/"
  head -c 300 /dev/urandom | gzip >"$T/remote/daily-99990101T000000Z.db.gz"
  daily verify
  expect "verify phát hiện bản hỏng" '[ $RC != 0 ]'

  before=$(count "$T/backups")
  MIN_FREE=9000000000000000 daily
  expect "ổ sắp đầy thì không sao lưu" '[ $RC != 0 ] && [ "$(count "$T/backups")" = "$before" ] && [[ $OUT == *"ổ đĩa"* ]]'
  MIN_FREE=9000000000000000 daily verify
  expect "ổ sắp đầy thì cũng không tải bản kiểm tra về" '[ $RC != 0 ] && [[ $OUT == *"ổ đĩa"* ]]'
  for keep in 0 abc -1; do
    printf 'PC_BACKUP_REMOTE=fake:\nPC_BACKUP_DAILY_KEEP=%s\n' "$keep" >"$T/deploy/backup.env"
    daily
    expect "PC_BACKUP_DAILY_KEEP=$keep bị từ chối, không xóa gì" '[ $RC != 0 ] && [ "$(count "$T/backups")" = "$before" ]'
  done
  echo 'PC_BACKUP_REMOTE=fake:' >"$T/deploy/backup.env"
  touch "$T/remote/.drop"
  sleep 1
  daily
  expect "nơi chứa ngoài không có bản vừa chép thì báo lỗi" '[ $RC != 0 ] && [[ $OUT == *"không thấy daily-"* ]] || { echo "$OUT"; false; }'
  rm "$T/remote/.drop"
  daily sai
  expect "tham số lạ thoát 2" '[ $RC = 2 ]'
fi

echo
echo "$passes pass, $fails fail"
[ "$fails" = 0 ]
