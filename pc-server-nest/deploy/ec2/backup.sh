#!/bin/bash
# Backup SQLite hằng ngày (pc-server-backup.timer) và chép ra ngoài EC2.
#   backup.sh          sao lưu ngay: BACKUP_DIR/daily-<giờ UTC>.db.gz, rồi chép lên BACKUP_REMOTE
#   backup.sh verify   tải bản mới nhất trên BACKUP_REMOTE về, giải nén và kiểm tra (không đụng DB thật)
# Chỗ chứa ngoài đặt trong backup.env cạnh file này (docs/payments.md § Backup). Chưa đặt thì chỉ có
# bản trên EC2: hỏng ổ đĩa là mất sổ tiền.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
# Đọc ở đây chứ không qua systemd, để chạy tay và chạy theo timer dùng cùng cấu hình.
if [ -f "$DEPLOY_DIR/backup.env" ]; then
  # shellcheck source=/dev/null
  source "$DEPLOY_DIR/backup.env"
fi

BACKUP_REMOTE=${PC_BACKUP_REMOTE:-}
DAILY_KEEP=${PC_BACKUP_DAILY_KEEP:-7}
if ! [[ $DAILY_KEEP =~ ^[1-9][0-9]*$ ]]; then
  log "BACKUP LỖI: PC_BACKUP_DAILY_KEEP phải là số nguyên từ 1, đang là '$DAILY_KEEP'."
  exit 1
fi
umask 077
mkdir -p "$BACKUP_DIR"
# Thư mục tạm sót lại khi máy tắt giữa chừng (mỗi cái chứa nguyên một bản DB).
find "$BACKUP_DIR" -maxdepth 1 -name '.work-*' -mmin +120 -exec rm -rf {} +
work=$(mktemp -d "$BACKUP_DIR/.work-XXXXXX")
trap 'rm -rf "$work"' EXIT

# Bản chép tạm to bằng DB. Ổ đầy thì server không ghi được cả tiền, nên thà bỏ lượt này.
require_space() {
  local size need free
  size=$(sudo -n stat -c %s "$DB_PATH" 2>/dev/null || echo 0) # máy mới chưa có DB vẫn kiểm được bản ngoài
  need=$((size * 2 + ${PC_BACKUP_MIN_FREE:-536870912}))
  free=$(($(df --output=avail -k "$BACKUP_DIR" | tail -n 1) * 1024))
  if [ "$free" -lt "$need" ]; then
    log "BACKUP LỖI: ổ đĩa còn $free byte, cần $need."
    exit 1
  fi
}

verify() {
  if [ -z "$BACKUP_REMOTE" ]; then
    log "Chưa đặt PC_BACKUP_REMOTE trong $DEPLOY_DIR/backup.env, không có gì để kiểm tra."
    exit 1
  fi
  local latest
  require_space
  latest=$(rclone lsf "$BACKUP_REMOTE" --files-only --include 'daily-*.db.gz' | sort | tail -n 1)
  if [ -z "$latest" ]; then
    log "Không có bản nào trên $BACKUP_REMOTE."
    exit 1
  fi
  rclone copyto "$BACKUP_REMOTE/$latest" "$work/remote.db.gz"
  gunzip "$work/remote.db.gz"
  python3 "$DEPLOY_DIR/backup.py" check "$work/remote.db"
  # daily-20261222T193000Z.db.gz -> 2026-12-22 19:30:00Z
  local taken
  taken=$(sed -E 's/^daily-(.{4})(.{2})(.{2})T(.{2})(.{2})(.{2})Z.*/\1-\2-\3 \4:\5:\6Z/' <<<"$latest")
  if [ $(($(date +%s) - $(date -d "$taken" +%s))) -gt $((36 * 3600)) ]; then
    log "BACKUP LỖI: bản mới nhất ở ngoài đọc được nhưng đã quá 36 giờ: $latest"
    exit 1
  fi
  log "Bản ngoài EC2 đọc được: $latest"
}

backup() {
  local name
  require_space
  name="daily-$(date -u +%Y%m%dT%H%M%SZ).db.gz"
  sudo -n python3 "$DEPLOY_DIR/backup.py" backup "$DB_PATH" "$work/pcdata.db"
  sudo -n chown "$(id -u):$(id -g)" "$work/pcdata.db"
  gzip "$work/pcdata.db"
  mv "$work/pcdata.db.gz" "$BACKUP_DIR/$name"
  log "Đã sao lưu $BACKUP_DIR/$name."

  # Dọn trước khi chép ra ngoài: chép lỗi nhiều ngày liền cũng không làm đầy ổ.
  find "$BACKUP_DIR" -maxdepth 1 -name 'daily-*.db.gz' | sort -r | tail -n +"$((DAILY_KEEP + 1))" |
    while read -r old; do rm -f "$old"; done

  if [ -z "$BACKUP_REMOTE" ]; then
    log "CẢNH BÁO: chưa đặt PC_BACKUP_REMOTE, chỉ có bản trên EC2."
    return
  fi
  # copy chứ không copyto một file: bản nào lần trước chép lỗi thì lần này bù. Không xóa gì ở đầu kia.
  if ! rclone copy "$BACKUP_DIR" "$BACKUP_REMOTE" --max-depth 1 --include 'daily-*.db.gz'; then
    log "BACKUP LỖI: không chép được lên $BACKUP_REMOTE, bản trên EC2 vẫn còn."
    exit 1
  fi
  # grep -q đọc qua process substitution, không pipe: với pipefail, grep thoát sớm có thể làm rclone
  # nhận SIGPIPE và pipeline trả khác 0 dù đã thấy file (SC2337).
  if ! grep -qxF "$name" < <(rclone lsf "$BACKUP_REMOTE" --files-only --include "$name"); then
    log "BACKUP LỖI: đã chép nhưng không thấy $name trên $BACKUP_REMOTE."
    exit 1
  fi
  log "Đã chép lên $BACKUP_REMOTE."
}

case ${1:-backup} in
  backup) backup ;;
  verify) verify ;;
  *) echo "Cách dùng: $0 [backup|verify]" >&2; exit 2 ;;
esac
