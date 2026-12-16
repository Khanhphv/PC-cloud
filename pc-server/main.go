// pc-server v0: nhận số liệu từ agent, lưu SQLite, có API xem/phân tích.
//
// Code chia theo file cùng package main (xem CLAUDE.md § Tổ chức code):
//   - main.go:    flag, mở DB, tạo bảng, đăng ký route, khởi động server.
//   - ws.go:      WebSocket cho agent (kết nối, lưu message, danh sách agent online).
//   - connect.go: xác định đường Moonlight của khách tới host (public IP / Tailscale).
//   - api.go:     các handler /api (JSON).
//   - device_logs.go: log chi tiết từng thiết bị (pc-agent/pc-client), lưu SQLite, xem trên admin.
package main

import (
	"crypto/ed25519"
	"database/sql"
	"encoding/base64"
	"flag"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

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
	log.SetOutput(io.MultiWriter(os.Stderr, &serverLogs))
	addr := flag.String("addr", ":8080", "địa chỉ lắng nghe")
	dbPath := flag.String("db", "pcdata.db", "file SQLite")
	flag.StringVar(&agentToken, "token", "", "token agent dùng để kết nối (bắt buộc)")
	flag.StringVar(&apiToken, "api-token", "", "token cho /api (để trống = không cần, chỉ nên dùng nội bộ)")
	tz := flag.Int("tz", 7, "múi giờ (giờ) dùng cho báo cáo theo khung giờ")
	flag.StringVar(&tsAuthKey, "ts-authkey", "", "auth key Tailscale để agent tự join khi không vào được trực tiếp (trống = không dùng)")
	flag.StringVar(&tsLogin, "ts-login-server", "", "URL Headscale (trống = Tailscale chính hãng)")
	flag.StringVar(&releaseCatalog, "release-catalog", "", "file JSON chứa gói phát hành PC Cloud")
	flag.Parse()
	if releaseCatalog != "" {
		key, err := base64.StdEncoding.DecodeString(os.Getenv("PC_CLOUD_UPDATE_KEY"))
		if err != nil || len(key) != ed25519.PublicKeySize {
			log.Fatal("cần PC_CLOUD_UPDATE_KEY (khóa Ed25519 công khai base64)")
		}
		releasePublicKey = ed25519.PublicKey(key)
	}
	headscaleEnrollment := headscaleClientEnrollment{
		server: strings.TrimSuffix(tsLogin, "/"),
		apiKey: os.Getenv("HEADSCALE_CLIENT_API_KEY"),
		httpClient: &http.Client{
			Timeout: 4 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
	if user := os.Getenv("HEADSCALE_CLIENT_USER_ID"); user != "" || headscaleEnrollment.apiKey != "" {
		id, err := strconv.ParseUint(user, 10, 64)
		if err != nil || id == 0 || headscaleEnrollment.apiKey == "" || !validHeadscaleOrigin(headscaleEnrollment.server) {
			log.Fatal("cần HEADSCALE_CLIENT_API_KEY, HEADSCALE_CLIENT_USER_ID và -ts-login-server HTTPS hợp lệ")
		}
		headscaleEnrollment.userID = id
	}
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
	if _, err := db.Exec(schema + updateSchema + pilotSchema); err != nil {
		log.Fatal("tạo bảng: ", err)
	}
	for _, col := range []string{"host_json TEXT", "connect_mode TEXT", "connect_addr TEXT", "connect_checked INTEGER", "connect_detail TEXT"} {
		_, _ = db.Exec("ALTER TABLE agents ADD COLUMN " + col) // bỏ qua lỗi nếu cột đã có
	}

	if err := migratePilotGrants(db); err != nil {
		log.Fatal("migration pilot: ", err)
	}
	if err := migratePairing(db); err != nil {
		log.Fatal("migration SQLite: ", err)
	}

	mux := http.NewServeMux()
	registerPilotWeb(mux, discordFromEnv())
	registerPilotAdmin(mux)
	registerPilotRoutes(mux)
	registerDiscord(mux, discordFromEnv())
	mux.HandleFunc("POST /api/v1/clients/enroll", requireTLS(enrollDevice))
	mux.HandleFunc("POST /api/v1/clients/logs", requireTLS(versionGate(postClientLogs, false)))
	mux.HandleFunc("POST /api/v1/attempts/{attempt}/result", requireTLS(moonlightResult))
	mux.HandleFunc("GET /api/v1/hosts", requireTLS(versionGate(listClientHosts, false)))
	mux.HandleFunc("GET /api/v1/hosts/resolve", requireTLS(versionGate(listClientHosts, false)))
	mux.HandleFunc("GET /api/v1/hosts/events", requireTLS(versionGate(hostEvents, false)))
	mux.HandleFunc("POST /api/v1/pilot/hosts/{id}/headscale-key", headscaleEnrollment.pilotHandler())
	mux.HandleFunc("POST /api/v1/hosts/{id}/headscale-key", headscaleEnrollment.handler())
	mux.HandleFunc("POST /api/v1/hosts/{id}/pair", authorizedHost(versionGate(pairGrantedHost, true)))
	mux.HandleFunc("GET /admin/clients", requireTLS(http.NewCrossOriginProtection().Handler(http.HandlerFunc(clientDashboard)).ServeHTTP))
	mux.HandleFunc("POST /admin/clients", requireTLS(http.NewCrossOriginProtection().Handler(http.HandlerFunc(clientDashboard)).ServeHTTP))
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
	mux.HandleFunc("GET /api/public/hosts", versionGate(publicAPI(listPublicHosts), false))
	mux.HandleFunc("GET /api/public/hosts/{id}/connect", versionGate(publicAPI(getConnectPublic), true))
	mux.HandleFunc("POST /api/public/hosts/{id}/pair", versionGate(publicAPI(pairPublic), true))

	mux.HandleFunc("GET /api/public/updates/{component}", updateStatus)
	mux.HandleFunc("PUT /api/admin/updates/{component}/policy", updateAdmin(setUpdatePolicy))
	mux.HandleFunc("POST /api/admin/agents/{id}/update", updateAdmin(queueAgentUpdate))
	mux.HandleFunc("GET /api/admin/agents/updates", updateAdmin(listAgentUpdates))
	mux.HandleFunc("GET /admin/logs", requireTLS(logDashboard))
	mux.HandleFunc("GET /admin/logs/devices", requireTLS(deviceLogListDashboard))
	mux.HandleFunc("GET /admin/logs/devices/{source}/{id}", requireTLS(deviceLogDashboard))
	mux.HandleFunc("GET /admin/devices", deviceDashboard)
	mux.HandleFunc("GET /admin/updates", updatePage)
	mux.HandleFunc("GET /admin/updates.js", updatePageScript)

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
CREATE TABLE IF NOT EXISTS device_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT,      -- 'agent' (pc-agent, qua WebSocket) | 'client' (pc-client, qua HTTP)
  device_id TEXT,   -- agent_id hoặc client_id
  ts INTEGER, recv_at INTEGER,
  line TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_logs_lookup ON device_logs(source, device_id, id);
`
