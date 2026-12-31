export const schema = `
CREATE TABLE IF NOT EXISTS agents (
  agent_id   TEXT PRIMARY KEY,
  hostname   TEXT,
  version    TEXT,
  cpu_model  TEXT,
  ram_mb     INTEGER,
  gpu_name   TEXT,
  gpu_vendor TEXT,
  gpu_encoder TEXT,
  hello_json TEXT,
  remote_addr TEXT,
  first_seen INTEGER,
  last_seen  INTEGER,
  host_json TEXT,
  connect_mode TEXT,
  connect_addr TEXT,
  connect_checked INTEGER,
  connect_detail TEXT
);
CREATE TABLE IF NOT EXISTS metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT, ts INTEGER, recv_at INTEGER,
  cpu_pct REAL, ram_pct REAL,
  gpu_util REAL, gpu_temp REAL, vram_used_mb INTEGER, enc_sessions INTEGER,
  idle_sec INTEGER,
  net_rx_kbps REAL, net_tx_kbps REAL,
  rtt_avg_ms REAL, rtt_max_ms REAL, jitter_ms REAL, ping_loss_pct REAL,
  raw TEXT
);
CREATE INDEX IF NOT EXISTS idx_metrics_agent_ts ON metrics(agent_id, ts);
CREATE TABLE IF NOT EXISTS network_tests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT, ts INTEGER, trigger TEXT,
  public_ip TEXT, isp TEXT, nat_mapping TEXT, port_preserved INTEGER,
  down_mbps REAL, up_mbps REAL, ping_ms REAL, jitter_ms REAL,
  stun_error TEXT, speedtest_error TEXT,
  raw TEXT
);
CREATE INDEX IF NOT EXISTS idx_net_agent_ts ON network_tests(agent_id, ts);
CREATE TABLE IF NOT EXISTS device_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT,      -- 'agent' (pc-agent, qua WebSocket) | 'client' (pc-client, qua HTTP)
  device_id TEXT,   -- agent_id hoặc client_id
  ts INTEGER, recv_at INTEGER,
  line TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_logs_lookup ON device_logs(source, device_id, id);
-- Danh sách thiết bị (GROUP BY source, device_id + max(recv_at)) của trang Log thiết bị, không quét cả bảng.
CREATE INDEX IF NOT EXISTS idx_device_logs_recent ON device_logs(source, device_id, recv_at);
-- Báo cáo crash của app người thuê và agent (src/operations/crash-reports.ts): giữ 90 ngày, có trần số dòng.
CREATE TABLE IF NOT EXISTS crash_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL, device_id TEXT NOT NULL,
  version TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL,
  at INTEGER NOT NULL, recv_at INTEGER NOT NULL,
  UNIQUE(source, device_id, at, title)
);
CREATE INDEX IF NOT EXISTS idx_crash_group ON crash_reports(source, title, id);
-- Gom nhóm và dọn hạn chỉ đọc index, không phải lật qua detail (tới 16K ký tự mỗi dòng).
CREATE INDEX IF NOT EXISTS idx_crash_list ON crash_reports(source, title, device_id, version, at);
CREATE INDEX IF NOT EXISTS idx_crash_recv ON crash_reports(source, recv_at);
CREATE TABLE IF NOT EXISTS agent_updates (
  agent_id TEXT PRIMARY KEY, id INTEGER NOT NULL, version TEXT NOT NULL,
  artifact TEXT NOT NULL, immediate INTEGER NOT NULL, required INTEGER NOT NULL,
  status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS update_policy (
  component TEXT PRIMARY KEY, minimum TEXT NOT NULL
);
`;

// Bảng pilot giữ nguyên tên và cột như server Go (pc-server/pilot_sessions.go) để
// một bản sao DB của server Go mở thẳng được bằng server Nest (xem migrate-go-db.ts).
// Mọi thời điểm *_ms, wait_until, deadline tính bằng mili giây; expires/updated bằng giây.
export const pilotSchema = `
CREATE TABLE IF NOT EXISTS pilot_discord_accounts(discord_id TEXT PRIMARY KEY NOT NULL,renter TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS pilot_logins(token_hash BLOB PRIMARY KEY NOT NULL,discord_id TEXT NOT NULL,renter TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_grants(renter TEXT NOT NULL,agent TEXT NOT NULL,minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),PRIMARY KEY(renter,agent));
-- Cột device (thiết bị đang giữ phiên, server Go không có) thêm ở database.ts.
CREATE TABLE IF NOT EXISTS pilot_sessions(renter TEXT NOT NULL,agent TEXT NOT NULL,attempt TEXT NOT NULL UNIQUE,minutes INTEGER NOT NULL,wait_until INTEGER NOT NULL,deadline INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(renter,agent));
CREATE TABLE IF NOT EXISTS pilot_owners(discord TEXT PRIMARY KEY);
-- Quản trị web đăng nhập Discord (server Go không có bảng này), thêm/bỏ qua /app/admin.
-- added_by: danh tính người thêm (Discord ID hoặc local:<username>); 'env' là dòng seed từ
-- PC_CLOUD_ADMIN_DISCORD_ID của bản cũ, giờ là quản trị thường.
CREATE TABLE IF NOT EXISTS pilot_admins(discord TEXT PRIMARY KEY NOT NULL,added_by TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL DEFAULT (unixepoch()));
-- Quản trị đăng nhập username/password (src/web/admin-accounts.ts). password_hash dạng scrypt$N$r$p$salt$hash.
CREATE TABLE IF NOT EXISTS web_admin_accounts(username TEXT PRIMARY KEY NOT NULL,password_hash TEXT NOT NULL,must_change INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL DEFAULT (unixepoch()),updated INTEGER NOT NULL DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS pilot_pcs(agent TEXT PRIMARY KEY,install_hash BLOB NOT NULL,claim BLOB UNIQUE NOT NULL,owner TEXT,name TEXT NOT NULL DEFAULT '',price REAL NOT NULL DEFAULT 0,minutes INTEGER NOT NULL DEFAULT 10,enabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS pilot_tray_login(claim BLOB PRIMARY KEY NOT NULL,status TEXT NOT NULL,updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_web_flow(state TEXT PRIMARY KEY,verifier TEXT NOT NULL,claim BLOB,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_web_sessions(hash BLOB PRIMARY KEY,discord TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_leases(agent TEXT PRIMARY KEY NOT NULL,attempt TEXT UNIQUE NOT NULL,phase TEXT NOT NULL,until_ms INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_grant_requests(request_id TEXT PRIMARY KEY NOT NULL);
-- Đăng ký tự do (PC_CLOUD_OPEN_SIGNUP, server Go không có): lượt thử tự động của mỗi tài khoản
-- Discord (khóa theo Discord ID để thu hồi rồi mời lại không sinh lượt mới; renter là mã người
-- thuê lúc nhận lượt, để tìm đúng phiên; agent='' khi quản trị cấp tay đè lên PC đó; used=1 từ
-- lúc lên hình, không suy từ pilot_sessions vì grant() xóa dòng đó) và danh sách bị thu hồi.
CREATE TABLE IF NOT EXISTS pilot_signup_trials(discord TEXT PRIMARY KEY NOT NULL,renter TEXT NOT NULL,agent TEXT NOT NULL,used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS pilot_signup_blocked(discord TEXT PRIMARY KEY NOT NULL);
-- Token riêng của từng agent (thay AGENT_TOKEN dùng chung, 2026-12-18). Cấp qua
-- POST /api/v1/agents/enroll khi PC đã có chủ; lưu sha256, hết hạn theo giây (src/hosts/agent-tokens.ts).
CREATE TABLE IF NOT EXISTS agent_tokens(hash BLOB PRIMARY KEY NOT NULL,agent TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_agent_tokens_agent ON agent_tokens(agent);
-- Chủ máy bị quản trị bỏ vai trò: không tự cấp lại vai trò khi đăng nhập từ tray.
CREATE TABLE IF NOT EXISTS pilot_owner_blocked(discord TEXT PRIMARY KEY NOT NULL);
CREATE TABLE IF NOT EXISTS attempt_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt TEXT NOT NULL, agent TEXT NOT NULL,
  source TEXT NOT NULL,  -- server | host | client | owner | admin
  kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  at_ms INTEGER NOT NULL
);
-- Lời nhắc Discord cho chủ máy (src/pilot/owner-alerts.ts), giây. since: lỗi đang có từ lúc nào, 0 là đã hết.
CREATE TABLE IF NOT EXISTS owner_alerts(agent TEXT NOT NULL,code TEXT NOT NULL,since INTEGER NOT NULL,notified INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(agent,code));
-- Chủ máy mà lần nhắn riêng gần nhất bị Discord từ chối (src/pilot/owner-contact.ts).
CREATE TABLE IF NOT EXISTS owner_unreachable(discord TEXT PRIMARY KEY NOT NULL);
-- Lần duy nhất server bảo agent chuyển Tailscale sang mạng PC Cloud (src/pilot/tailnet-switch.ts). joined: lúc PC vào
-- được mạng, 0 là chưa; told: đã báo chủ máy.
CREATE TABLE IF NOT EXISTS tailnet_switches(agent TEXT PRIMARY KEY NOT NULL,asked INTEGER NOT NULL,joined INTEGER NOT NULL DEFAULT 0,told INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_attempt_events ON attempt_events(attempt, id);
CREATE INDEX IF NOT EXISTS idx_attempt_events_agent ON attempt_events(agent, id);
CREATE INDEX IF NOT EXISTS idx_attempt_events_kind ON attempt_events(kind, at_ms);
`;

// Tiền (src/billing/). Mọi số tiền là số nguyên VND, tài khoản là Discord ID.
export const billingSchema = `
-- Sổ cái chỉ thêm; số dư = tổng amount. UNIQUE chống ghi hai lần cùng một giao dịch.
CREATE TABLE IF NOT EXISTS ledger(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book TEXT NOT NULL CHECK(book IN ('renter','owner')),
  account TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount<>0),
  ref TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  created_ms INTEGER NOT NULL,
  UNIQUE(book,kind,ref)
);
CREATE INDEX IF NOT EXISTS idx_ledger_account ON ledger(book,account,id);
CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
-- REPLACE xóa dòng cũ mà không chạy trigger DELETE: trùng khóa thì bỏ qua dòng mới.
CREATE TRIGGER IF NOT EXISTS ledger_no_replace BEFORE INSERT ON ledger
  WHEN EXISTS(SELECT 1 FROM ledger WHERE id=NEW.id OR (book=NEW.book AND kind=NEW.kind AND ref=NEW.ref))
  BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
-- Mã nạp cố định của mỗi người thuê, ghi trong nội dung chuyển khoản.
CREATE TABLE IF NOT EXISTS wallet_codes(discord TEXT PRIMARY KEY NOT NULL,code TEXT UNIQUE NOT NULL);
-- Tiền vào tài khoản nhận, mỗi giao dịch một dòng dù SePay báo qua webhook, API hay cả hai.
-- credited: đã cộng ví; unmatched: không thấy mã nạp; review: nghi trùng, không tự cộng;
-- ignored: quản trị bỏ qua. paid_at: giờ Việt Nam như SePay gửi.
CREATE TABLE IF NOT EXISTS bank_transactions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account TEXT NOT NULL, reference TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount>0),
  content TEXT NOT NULL, bank TEXT NOT NULL, paid_at TEXT NOT NULL,
  webhook_id TEXT UNIQUE, api_id TEXT UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('credited','unmatched','review','ignored')),
  reason TEXT NOT NULL DEFAULT '', discord TEXT,
  ledger_ref TEXT UNIQUE, -- ref của bút toán topup khi đã cộng ví
  handled_by TEXT NOT NULL DEFAULT '', handled_ms INTEGER NOT NULL DEFAULT 0, -- quản trị gán hoặc bỏ qua
  created_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bank_reference ON bank_transactions(account,reference);
CREATE INDEX IF NOT EXISTS idx_bank_amount ON bank_transactions(account,amount);
CREATE INDEX IF NOT EXISTS idx_bank_status ON bank_transactions(status,id);
-- Mỗi lần thuê trả tiền, khóa theo mã lần kết nối. Giá, tỷ lệ phí và chủ máy chụp lúc giữ máy.
-- held: đang giữ tiền; settled: đã trừ; released: trả lại hết. renter/owner là Discord ID.
CREATE TABLE IF NOT EXISTS rentals(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt TEXT NOT NULL UNIQUE, agent TEXT NOT NULL, renter TEXT NOT NULL, owner TEXT NOT NULL,
  price INTEGER NOT NULL CHECK(typeof(price)='integer' AND price>0), fee_bps INTEGER NOT NULL,
  minutes INTEGER NOT NULL, hold INTEGER NOT NULL CHECK(typeof(hold)='integer' AND hold>0),
  created_ms INTEGER NOT NULL,
  until_ms INTEGER NOT NULL,             -- hạn chờ hình, rồi hạn ngắt khi đã có hình
  started_ms INTEGER NOT NULL DEFAULT 0, -- hình đầu
  confirmed INTEGER NOT NULL DEFAULT 0,  -- host đã nhận hạn ngắt
  ended_ms INTEGER NOT NULL DEFAULT 0, end_reason TEXT NOT NULL DEFAULT '',
  alive_ms INTEGER NOT NULL DEFAULT 0,   -- nhịp cuối của app
  resumed_ms INTEGER NOT NULL DEFAULT 0, -- lần cuối app kết nối lại (chưa chắc đã lên hình)
  used_until INTEGER NOT NULL DEFAULT 0, -- lần cuối có bằng chứng khách đang dùng máy
  holding INTEGER NOT NULL DEFAULT 0,    -- khách chọn Giữ máy
  enc_base INTEGER NOT NULL,             -- số phiên mã hóa của GPU trước khi thuê
  status TEXT NOT NULL CHECK(status IN ('held','settled','released')),
  used_minutes INTEGER NOT NULL DEFAULT 0, charged INTEGER NOT NULL DEFAULT 0,
  fee INTEGER NOT NULL DEFAULT 0, earning INTEGER NOT NULL DEFAULT 0,
  refunded INTEGER NOT NULL DEFAULT 0,   -- tổng đã hoàn cho người thuê, và phần chủ máy chịu
  owner_refunded INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0,    -- quản trị nên xem: host hoặc server mất mạng giữa phiên
  settled_ms INTEGER NOT NULL DEFAULT 0,
  CHECK(charged=fee+earning AND charged BETWEEN 0 AND hold),
  CHECK(refunded BETWEEN 0 AND charged AND owner_refunded BETWEEN 0 AND earning)
);
CREATE INDEX IF NOT EXISTS idx_rentals_renter ON rentals(renter,id);
CREATE INDEX IF NOT EXISTS idx_rentals_owner ON rentals(owner,id);
CREATE INDEX IF NOT EXISTS idx_rentals_held ON rentals(id) WHERE status='held';
CREATE INDEX IF NOT EXISTS idx_rentals_flagged ON rentals(id) WHERE flagged=1;
-- Tỷ lệ phí theo loại (src/billing/fee-rates.ts), đơn vị phần vạn (100 = 1%). Chỉ thêm: dòng mới nhất của
-- mỗi kind là tỷ lệ hiện hành; phiên thuê chụp bps + id dòng lúc giữ máy nên đổi phí không đổi phiên cũ.
-- request: mã web sinh một lần cho mỗi lần đổi, chống ghi hai lần. created_by 'env' là dòng seed từ cấu hình.
CREATE TABLE IF NOT EXISTS fee_rates(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('platform')),
  bps INTEGER NOT NULL CHECK(typeof(bps)='integer' AND bps BETWEEN 0 AND 10000),
  created_by TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  request TEXT UNIQUE,
  created_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fee_rates_kind ON fee_rates(kind,id);
CREATE TRIGGER IF NOT EXISTS fee_rates_no_update BEFORE UPDATE ON fee_rates BEGIN SELECT RAISE(ABORT,'fee_rates is append-only'); END;
CREATE TRIGGER IF NOT EXISTS fee_rates_no_delete BEFORE DELETE ON fee_rates BEGIN SELECT RAISE(ABORT,'fee_rates is append-only'); END;
`;

export const pairingSchemaV1 = `
CREATE TABLE clients (
  client_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  token_hash BLOB UNIQUE NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE client_host_access (
  client_id TEXT NOT NULL REFERENCES clients(client_id),
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  granted_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (client_id, agent_id)
);
CREATE TABLE pair_attempts (
  attempt_id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(client_id),
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  error_code TEXT
);
PRAGMA user_version = 1;
`;
