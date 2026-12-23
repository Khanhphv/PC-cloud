#!/bin/bash
# sync-caddyfile.sh: đưa Caddyfile của nhánh main (pc-server/headscale/Caddyfile) vào Caddy đang chạy.
#   sync-caddyfile.sh          tải Caddyfile từ GitHub; khác bản Caddy đang thấy thì kiểm tra, ghi đè, nạp lại
#   sync-caddyfile.sh check    chỉ tải, so sánh và kiểm tra cú pháp; không ghi, không nạp lại, không ghi state
# autodeploy.sh gọi mỗi 5 phút (trước bước kiểm tra image Nest). Chạy tay khi cần nạp ngay.
#
# Lấy file qua API GitHub (contents, Accept raw) thay vì đóng vào image Nest, vì:
# - image Nest chỉ build từ pc-server-nest/ và chỉ khi thư mục đó đổi — merge chỉ sửa Caddyfile sẽ không ra
#   image mới; còn nếu ép build thì mỗi lần sửa route lại phải dừng Nest + backup DB chỉ để đổi Caddy.
# - git chưa chắc có trên EC2, curl thì deploy.sh đã dùng. Repo public nên không cần token (như image GHCR).
# - Không dùng raw.githubusercontent.com vì CDN của nó cache ~5 phút theo edge: hai lượt liền nhau có thể thấy
#   bản mới rồi bản cũ, Caddy sẽ lật qua lật lại (mỗi lần reload là cắt kết nối, xem dưới). API chỉ cache 60s
#   (s-maxage), ngắn hơn chu kỳ 5 phút. Giới hạn 60 request/giờ/IP không token: lượt này 12/giờ, Nest cũng gọi
#   api.github.com (release-catalog) 6–30/giờ — chạm trần thì chỉ hoãn, lượt sau thử lại.
# - Caddyfile và image của cùng một merge có thể lệch nhau vài phút (image build lâu hơn): route mới trỏ tới
#   Nest cũ trả 404 trong lúc chờ — chấp nhận được, và không tệ hơn cách chép tay.
# An toàn:
# - So với nội dung container ĐANG THẤY (docker exec cat), không so với file trên máy: bind mount một file trỏ
#   theo inode, `git checkout`/`mv` thay file bằng inode mới là container vẫn thấy bản cũ dù file trên máy đã
#   đổi. Ghi xong phải kiểm container thấy đúng bản mới rồi mới reload; lệch là báo cần recreate container.
# - `caddy validate` NGAY TRONG container đang chạy (đúng HEADSCALE_DOMAIN/DERP_DOMAIN... mà reload sẽ dùng;
#   thiếu biến là Caddy báo lỗi sai chỗ). Validate chỉ bắt lỗi cú pháp, nên còn kiểm HTTPS qua đủ 4 hostname
#   (Nest, Headscale, DERP, landing) trước khi đổi và sau khi nạp; hỏng thì trả bản cũ và nạp lại.
# - Ghi marker state/Caddyfile.pending trước khi ghi đè: bị ngắt giữa chừng (reboot, systemd stop) thì lượt sau
#   trả bản cũ trước rồi mới làm lại từ đầu.
# - `caddy reload` lỗi thì Caddy vẫn giữ config cũ. Nhưng reload KHÔNG phải không ảnh hưởng: Caddy đóng ngay các
#   kết nối đã HTTP Upgrade (WebSocket agent, DERP đang relay — `stream_close_delay` mặc định 0), client tự nối
#   lại sau vài giây; khách đang stream qua relay bị khựng. Vì vậy chỉ merge đổi Caddyfile lúc ít phiên thuê.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

mode=${1:-apply}
case $mode in
  check|apply) ;;
  *) echo "Cách dùng: $0 [check]" >&2; exit 2 ;;
esac
[ -n "$CADDYFILE_URL" ] || exit 0 # tắt bằng PC_DEPLOY_CADDYFILE_URL= (vd stack Caddy không chạy ở máy này)
if [ -z "$TLS_HOST" ]; then
  # Không có kiểm tra HTTPS thì một Caddyfile chỉ còn comment vẫn "hợp lệ" và xoá sạch route: không tự nạp.
  log "PC_DEPLOY_TLS_HOST rỗng nên không kiểm được HTTPS, không tự đồng bộ Caddyfile."
  exit 1
fi
[ "$mode" = check ] || take_lock 1

# docker exec có thể treo khi Docker kẹt; không để kéo theo cả lượt deploy Nest.
cexec() { timeout 60 docker exec "$@"; }
reload() { cexec "$CADDY_CONTAINER" caddy reload --config "$CADDYFILE_IN_CONTAINER"; }
container_view() { cexec "$CADDY_CONTAINER" cat "$CADDYFILE_IN_CONTAINER"; }

# Đường dẫn Caddyfile trên máy lấy từ bind mount của container, không đoán thư mục stack.
host_file=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "'"$CADDYFILE_IN_CONTAINER"'"}}{{.Source}}{{end}}{{end}}' \
  "$CADDY_CONTAINER" 2>/dev/null || true)
if [ -z "$host_file" ] || [ ! -f "$host_file" ]; then
  log "Không thấy container $CADDY_CONTAINER hoặc bind mount $CADDYFILE_IN_CONTAINER, bỏ qua Caddyfile."
  exit 1
fi
if [ "$(docker inspect -f '{{.State.Running}}' "$CADDY_CONTAINER" 2>/dev/null)" != true ]; then
  # Container đang dừng/restart thì exec lỗi; không được coi đó là Caddyfile lỗi.
  log "Container $CADDY_CONTAINER không chạy, để lượt sau."
  exit 1
fi

mkdir -p "$STATE_DIR"
pending="$STATE_DIR/Caddyfile.pending" # chứa đường dẫn bản cũ khi đang ghi đè/nạp dở
rejected="$STATE_DIR/Caddyfile.rejected"
if [ -f "$pending" ]; then
  previous=$(cat "$pending")
  if [ "$mode" = check ]; then
    log "CẢNH BÁO: lượt trước bị ngắt giữa chừng (bản cũ: $previous); lượt apply kế tiếp sẽ trả lại bản cũ."
  else
    log "Lượt trước bị ngắt giữa chừng: trả lại bản cũ $previous và nạp lại trước khi làm tiếp."
    if [ -f "$previous" ]; then
      # Chỉ bỏ marker khi đã trả và nạp xong; lỗi thì giữ để lượt sau thử lại (reload cùng config không cắt gì).
      if ! cp "$previous" "$host_file" || ! reload >/dev/null 2>&1; then
        log "Trả lại/nạp bản cũ lỗi, giữ marker $pending để lượt sau thử lại — cần kiểm tra tay."
        exit 1
      fi
    else
      # Không biết Caddy đang chạy bản nào: nạp lại để khớp với file hiện tại rồi làm tiếp như thường.
      log "Không còn bản cũ $previous: giữ file hiện tại và nạp lại cho khớp."
      reload >/dev/null 2>&1 || { log "Nạp lại lỗi, giữ marker để lượt sau."; exit 1; }
    fi
    rm -f "$pending"
  fi
fi

tmp=$(mktemp "$STATE_DIR/Caddyfile.new.XXXXXX")
running=$(mktemp "$STATE_DIR/Caddyfile.running.XXXXXX")
trap 'rm -f "$tmp" "$running"' EXIT
# -w vẫn in 200 khi kết nối đứt giữa chừng (curl thoát 18), nên phải xét cả mã thoát của curl.
if ! code=$(curl -fsS --max-time 20 -H 'Accept: application/vnd.github.raw' -o "$tmp" -w '%{http_code}' "$CADDYFILE_URL") ||
  [ "$code" != 200 ] || [ ! -s "$tmp" ]; then
  log "Không tải được Caddyfile từ $CADDYFILE_URL (HTTP ${code:-lỗi}, curl có thể đứt giữa chừng), giữ bản đang chạy."
  exit 1
fi
if ! container_view >"$running"; then
  log "Không đọc được $CADDYFILE_IN_CONTAINER trong container $CADDY_CONTAINER, để lượt sau."
  exit 1
fi
if cmp -s "$tmp" "$running"; then
  # Chỉ biết container đang thấy đúng file; ai chép tay vào mà quên reload thì ở đây không phát hiện được.
  [ "$mode" = apply ] || log "Container đang thấy đúng bản trên nhánh $CADDY_BRANCH (không kiểm Caddy đã nạp chưa)."
  exit 0
fi

# Bản không hợp lệ (hoặc làm hỏng HTTPS) đã báo một lần thì chỉ nhắc ngắn mỗi 5 phút, tới khi nhánh đổi.
if [ -f "$rejected" ] && cmp -s "$tmp" "$rejected"; then
  if [ "$mode" = apply ]; then
    log "Caddyfile trên nhánh $CADDY_BRANCH vẫn là bản lỗi đã báo ($rejected), giữ bản đang chạy. Muốn thử lại: xoá file đó."
    exit 0
  fi
  log "CẢNH BÁO: bản này từng bị từ chối (xem journal), lượt apply sẽ bỏ qua tới khi xoá $rejected."
fi

if ! out=$(cexec -i "$CADDY_CONTAINER" caddy validate --config - --adapter caddyfile <"$tmp" 2>&1); then
  if ! grep -q '"level":"error"\|^Error:' <<<"$out"; then
    # Không phải Caddy từ chối mà docker exec/timeout lỗi (mã 124+): không đánh dấu bản lỗi, để lượt sau.
    log "Không chạy được caddy validate trong $CADDY_CONTAINER (docker exec/timeout lỗi), để lượt sau. Output: $(tail -n 2 <<<"$out")"
    exit 1
  fi
  [ "$mode" = check ] || cp "$tmp" "$rejected" || true
  log "Caddyfile mới trên nhánh $CADDY_BRANCH không hợp lệ, giữ bản đang chạy. Caddy báo:"
  grep '"level":"error"\|^Error:' <<<"$out"
  [ "$mode" = check ] || log "Bản lỗi lưu ở $rejected."
  exit 1
fi
if [ "$mode" = check ]; then
  cmp -s "$host_file" "$running" ||
    log "CẢNH BÁO: file $host_file khác bản container đang thấy (bind mount lệch inode, do git checkout/mv?): phải recreate container caddy."
  log "Caddyfile trên nhánh $CADDY_BRANCH khác bản đang chạy và hợp lệ về cú pháp; chạy không có 'check' để nạp. Khác biệt:"
  diff -u "$running" "$tmp" || true
  exit 0
fi

# HTTPS qua đủ các hostname Caddy phục vụ (Nest, Headscale, DERP, landing). Domain lấy từ env của container,
# đọc một lần trước khi đổi gì: thiếu là không kiểm được Headscale/DERP → không đổi (compose bắt buộc 2 biến này).
# shellcheck disable=SC2016 # nháy đơn cố ý: các biến nở bên trong container, không phải trên host
{ read -r hs_domain || true; read -r derp_domain || true; read -r landing_domain || true; } \
  < <(cexec "$CADDY_CONTAINER" sh -c 'printf "%s\n" "$HEADSCALE_DOMAIN" "$DERP_DOMAIN" "$PC_LANDING_DOMAIN"' 2>/dev/null || true)
if [ -z "$hs_domain" ] || [ -z "$derp_domain" ]; then
  log "Không đọc được HEADSCALE_DOMAIN/DERP_DOMAIN từ container $CADDY_CONTAINER, không kiểm được HTTPS đủ hostname, để lượt sau."
  exit 1
fi
caddy_healthy() {
  tls_healthy &&
    check_https "$hs_domain" /health 200 &&
    check_https "$derp_domain" /derp/probe 200 &&
    { [ -z "$landing_domain" ] || check_https "$landing_domain" / 200; }
}
# Ngay sau reload có thể lỗi thoáng qua (handshake lại, upstream bận): thử vài lần trước khi kết luận.
caddy_healthy_retry() {
  local i
  for i in 1 2 3; do
    caddy_healthy && return 0
    [ "$i" = 3 ] || sleep "$RETRY_SLEEP"
  done
  return 1
}

if ! caddy_healthy; then
  log "HTTPS đang lỗi sẵn, chưa đổi Caddyfile (không phân biệt được lỗi do bản mới hay có sẵn)."
  exit 1
fi

# Sao lưu đúng bản container đang thấy (không phải file trên máy, có thể đã lệch), giữ BACKUP_KEEP bản.
mkdir -p "$BACKUP_DIR"
backup="$BACKUP_DIR/Caddyfile.before-$(date -u +%Y%m%dT%H%M%SZ)"
cp "$running" "$backup" || { log "Không sao lưu được vào $backup (ổ đầy?), chưa đổi gì."; exit 1; }
keep=$BACKUP_KEEP
[ "$keep" -ge 1 ] 2>/dev/null || keep=1 # không bao giờ xoá bản vừa tạo
find "$BACKUP_DIR" -maxdepth 1 -name 'Caddyfile.before-*' -printf '%T@ %p\n' | sort -rn |
  tail -n +"$((keep + 1))" | cut -d' ' -f2- | while read -r f; do
  rm -f "$f"
done

restore() {
  # Trả bản cũ về file trên máy; lỗi (ổ đầy, quyền) thì nói to và giữ marker pending, vì Caddy restart là mất config.
  cp "$backup" "$host_file" || { log "KHÔNG trả lại được $host_file từ $backup — giữ marker $pending, cần sửa tay NGAY."; return 1; }
}
printf '%s\n' "$backup" >"$pending" || { log "Không ghi được $pending, chưa đổi gì."; exit 1; }
# Ghi đè TẠI CHỖ (cp giữ inode): bind mount một file trỏ theo inode, mv/install tạo inode mới thì container
# vẫn thấy file cũ. cp cắt file về 0 rồi ghi, nên lỗi giữa chừng (ổ đầy) phải trả bản cũ.
if ! cp "$tmp" "$host_file"; then
  log "Không ghi được $host_file (quyền? ổ đầy?), trả lại bản cũ."
  restore && rm -f "$pending"
  exit 1
fi
if ! container_view | cmp -s - "$tmp"; then
  log "Container $CADDY_CONTAINER không thấy nội dung mới dù đã ghi $host_file: bind mount lệch inode (file bị thay bằng git checkout/mv?)."
  log "Trả lại bản cũ. Cần 'docker compose up -d --force-recreate caddy' trong thư mục stack lúc không có phiên thuê, lượt sau sẽ tự nạp."
  restore && rm -f "$pending"
  exit 1
fi
if ! out=$(reload 2>&1); then
  # Reload lỗi thì Caddy vẫn chạy config cũ; trả file về cho khớp. Không đánh dấu bản lỗi: có thể lỗi tạm.
  restore && rm -f "$pending"
  log "Caddy reload lỗi dù validate qua, Caddy vẫn chạy config cũ; đã trả lại file cũ. Caddy báo:"
  grep '"level":"error"' <<<"$out" || tail -n 3 <<<"$out"
  exit 1
fi
if ! caddy_healthy_retry; then
  log "HTTPS hỏng sau khi nạp Caddyfile mới: trả lại bản cũ ($backup) và nạp lại."
  cp "$tmp" "$rejected" || true
  # Trả file xong mà reload lỗi thì Caddy vẫn chạy bản hỏng: giữ marker để lượt sau nạp lại bản cũ.
  if restore && reload >/dev/null 2>&1; then
    rm -f "$pending"
    if caddy_healthy_retry; then
      log "Đã quay lại Caddyfile cũ. Bản lỗi lưu ở $rejected."
    else
      log "PRODUCTION DOWN: Caddy với Caddyfile cũ cũng không qua kiểm tra HTTPS — cần sửa tay."
    fi
  else
    log "PRODUCTION DOWN: trả lại/nạp bản cũ lỗi, Caddy có thể vẫn chạy bản hỏng; giữ marker $pending để lượt sau thử lại — cần sửa tay."
  fi
  exit 1
fi
rm -f "$pending" "$rejected"
log "Đã nạp Caddyfile mới từ nhánh $CADDY_BRANCH (bản cũ: $backup)."
exit 0
