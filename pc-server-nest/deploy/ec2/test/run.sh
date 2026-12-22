#!/bin/bash
# Test autodeploy.sh / deploy.sh / backup.sh / backup.py, không cần Docker hay EC2 thật:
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
  inspect) [ -f "$S/running" ] && cat "$S/running" ;;
  tag) id=$(resolve "$2"); echo "$id" >"$S/tag_${3//[:\/@]/_}" ;;
  stop) touch "$S/stopped" ;;
  start) [ -f "$S/running" ] && rm -f "$S/stopped" ;;
  rm) [ -f "$S/running" ] || [ "$2" = -f ] || exit 1; remove_container ;;
  rmi) echo "$2" >>"$S/removed" ;;
  exec)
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
echo "curl ${*: -1}" >>"$STUB_DIR/calls"
{ [ -f "$STUB_DIR/tls_fail" ] || grep -qs hong-https "$PC_DEPLOY_DIR/.env"; } && { printf 502; exit 0; }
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
  unset PC_DEPLOY_LOCK_HELD
  mkdir -p "$STUB_DIR" "$PC_DEPLOY_DIR" "$PC_SERVER_DATA_DIR" "$PC_DEPLOY_BACKUP_DIR"
  cp "$src"/{common.sh,autodeploy.sh,deploy.sh,apply-env.sh,smoke.cjs,compose.yaml} "$PC_DEPLOY_DIR/"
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
expect "script nào cũng chạy được" '[ -x "$T/dir/apply-env.sh" ] && [ -x "$T/dir/backup.sh" ] && [ -x "$T/dir/deploy.sh" ]'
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
