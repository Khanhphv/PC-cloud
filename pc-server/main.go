// pc-server v0: nhận số liệu từ agent, lưu SQLite, có API xem/phân tích.
//
// Code chia theo file cùng package main (xem CLAUDE.md § Tổ chức code):
//   - main.go:    flag, mở DB, tạo bảng, đăng ký route, khởi động server.
//   - ws.go:      WebSocket cho agent (kết nối, lưu message, danh sách agent online).
//   - connect.go: xác định đường Moonlight của khách tới host (public IP / Tailscale).
//   - api.go:     các handler /api (JSON).
package main

import (
	"database/sql"
	"flag"
	"log"
	"net/http"
	"strconv"

	_ "modernc.org/sqlite"
)

var (
	db         *sql.DB
	agentToken string
	apiToken   string
	tzOffset   string // dùng cho báo cáo theo giờ, mặc định +7 (VN)
	tsAuthKey  string // auth key Tailscale/Headscale cấp cho agent khi UPnP không dùng được
	tsLogin    string
)

func main() {
	addr := flag.String("addr", ":8080", "địa chỉ lắng nghe")
	dbPath := flag.String("db", "pcdata.db", "file SQLite")
	flag.StringVar(&agentToken, "token", "", "token agent dùng để kết nối (bắt buộc)")
	flag.StringVar(&apiToken, "api-token", "", "token cho /api (để trống = không cần, chỉ nên dùng nội bộ)")
	tz := flag.Int("tz", 7, "múi giờ (giờ) dùng cho báo cáo theo khung giờ")
	flag.StringVar(&tsAuthKey, "ts-authkey", "", "auth key Tailscale để agent tự join khi không vào được trực tiếp (trống = không dùng)")
	flag.StringVar(&tsLogin, "ts-login-server", "", "URL Headscale (trống = Tailscale chính hãng)")
	flag.Parse()
	if agentToken == "" {
		log.Fatal("cần -token")
	}
	tzOffset = strconv.Itoa(*tz) + " hours"
	if *tz >= 0 {
		tzOffset = "+" + tzOffset
	}

	var err error
	db, err = sql.Open("sqlite", *dbPath+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		log.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		log.Fatal("tạo bảng: ", err)
	}
	for _, col := range []string{"host_json TEXT", "connect_mode TEXT", "connect_addr TEXT", "connect_checked INTEGER", "connect_detail TEXT"} {
		_, _ = db.Exec("ALTER TABLE agents ADD COLUMN " + col) // bỏ qua lỗi nếu cột đã có
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /ws", handleWS)
	mux.HandleFunc("GET /api/agents", api(listAgents))
	mux.HandleFunc("GET /api/agents/{id}", api(getAgent))
	mux.HandleFunc("GET /api/agents/{id}/metrics", api(getMetrics))
	mux.HandleFunc("GET /api/agents/{id}/network", api(getNetwork))
	mux.HandleFunc("POST /api/agents/{id}/network-test", api(triggerNetTest))
	mux.HandleFunc("GET /api/agents/{id}/connect", api(getConnect))
	mux.HandleFunc("POST /api/agents/{id}/pair", api(pairAgent))
	mux.HandleFunc("POST /api/agents/{id}/refresh", api(refreshAgent))
	mux.HandleFunc("GET /api/report/idle-by-hour", api(reportIdle))
	mux.HandleFunc("GET /api/report/network", api(reportNetwork))

	// Route public, không qua API_TOKEN — dùng cho app client (MVP giai đoạn 1: list host + tự pair,
	// không đăng nhập). Xem memory-bank/decisions-log.md 2026-12-04.
	mux.HandleFunc("GET /api/public/hosts", publicAPI(listPublicHosts))
	mux.HandleFunc("GET /api/public/hosts/{id}/connect", publicAPI(getConnectPublic))
	mux.HandleFunc("POST /api/public/hosts/{id}/pair", publicAPI(pairPublic))

	log.Printf("pc-server lắng nghe %s, db=%s", *addr, *dbPath)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

const schema = `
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
  last_seen  INTEGER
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
`
