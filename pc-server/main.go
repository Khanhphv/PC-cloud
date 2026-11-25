// pc-server v0: nhận số liệu từ agent, lưu SQLite, có API xem/phân tích.
package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"flag"
	"log"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	_ "modernc.org/sqlite"

	"pc-server/internal/proto"
)

var (
	db         *sql.DB
	agentToken string
	apiToken   string
	tzOffset   string // dùng cho báo cáo theo giờ, mặc định +7 (VN)
	tsAuthKey  string // auth key Tailscale/Headscale cấp cho agent khi UPnP không dùng được
	tsLogin    string

	pairMu      sync.Mutex
	pairWaiters = map[string]chan proto.PairResult{}

	connsMu sync.Mutex
	conns   = map[string]*agentConn{}
)

type agentConn struct {
	mu     sync.Mutex
	ws     *websocket.Conn
	addr   string
	at     time.Time
	tsSent bool // đã gửi lệnh cài Tailscale trong phiên kết nối này chưa
}

func (c *agentConn) send(v any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return c.ws.WriteJSON(v)
}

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

// ---------- WebSocket cho agent ----------

var upgrader = websocket.Upgrader{ReadBufferSize: 4096, WriteBufferSize: 4096}

func handleWS(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer "+agentToken {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	agentID := r.Header.Get("X-Agent-ID")
	if agentID == "" {
		http.Error(w, "missing X-Agent-ID", http.StatusBadRequest)
		return
	}
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	ws.SetReadLimit(1 << 20)
	remote := r.Header.Get("X-Forwarded-For")
	if remote == "" {
		remote = r.RemoteAddr
	}
	c := &agentConn{ws: ws, addr: remote, at: time.Now()}

	connsMu.Lock()
	if old := conns[agentID]; old != nil {
		old.ws.Close()
	}
	conns[agentID] = c
	connsMu.Unlock()
	log.Printf("[%s] kết nối từ %s", agentID, remote)

	// Trả pong qua cùng mutex ghi để tránh ghi đồng thời
	ws.SetPingHandler(func(data string) error {
		c.mu.Lock()
		defer c.mu.Unlock()
		return ws.WriteControl(websocket.PongMessage, []byte(data), time.Now().Add(5*time.Second))
	})

	defer func() {
		connsMu.Lock()
		if conns[agentID] == c {
			delete(conns, agentID)
		}
		connsMu.Unlock()
		ws.Close()
		log.Printf("[%s] ngắt kết nối", agentID)
	}()

	for {
		_ = ws.SetReadDeadline(time.Now().Add(2 * time.Minute))
		_, msg, err := ws.ReadMessage()
		if err != nil {
			return
		}
		var env proto.Envelope
		if err := json.Unmarshal(msg, &env); err != nil {
			log.Printf("[%s] message lỗi: %v", agentID, err)
			continue
		}
		env.AgentID = agentID // tin header đã xác thực, không tin body
		if err := store(env, remote); err != nil {
			log.Printf("[%s] lưu %s lỗi: %v", agentID, env.Type, err)
		}
	}
}

func store(env proto.Envelope, remote string) error {
	now := time.Now().Unix()
	switch env.Type {
	case proto.TypeHello:
		var h proto.Hello
		if err := json.Unmarshal(env.Data, &h); err != nil {
			return err
		}
		var gName, gVendor, gEnc string
		for _, g := range h.GPUs { // ưu tiên GPU rời
			if g.Vendor == "NVIDIA" || g.Vendor == "AMD" || gName == "" {
				gName, gVendor, gEnc = g.Name, g.Vendor, g.Encoder
				if g.Vendor == "NVIDIA" {
					break
				}
			}
		}
		_, err := db.Exec(`INSERT INTO agents(agent_id,hostname,version,cpu_model,ram_mb,gpu_name,gpu_vendor,gpu_encoder,hello_json,remote_addr,first_seen,last_seen)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(agent_id) DO UPDATE SET hostname=excluded.hostname, version=excluded.version,
			  cpu_model=excluded.cpu_model, ram_mb=excluded.ram_mb, gpu_name=excluded.gpu_name,
			  gpu_vendor=excluded.gpu_vendor, gpu_encoder=excluded.gpu_encoder, hello_json=excluded.hello_json,
			  remote_addr=excluded.remote_addr, last_seen=excluded.last_seen`,
			env.AgentID, h.Machine.Hostname, h.AgentVersion, h.Machine.CPUModel, h.Machine.RAMTotalMB,
			gName, gVendor, gEnc, string(env.Data), remote, now, now)
		log.Printf("[%s] hello: %s | %s | %s", env.AgentID, h.Machine.Hostname, h.Machine.CPUModel, gName)
		return err

	case proto.TypeMetrics:
		var m proto.Metrics
		if err := json.Unmarshal(env.Data, &m); err != nil {
			return err
		}
		var gu, gt float64
		var vram uint64
		var enc int
		if len(m.GPUs) > 0 {
			gu, gt, vram, enc = m.GPUs[0].UtilPct, m.GPUs[0].TempC, m.GPUs[0].VRAMUsedMB, m.GPUs[0].EncSessions
		}
		_, err := db.Exec(`INSERT INTO metrics(agent_id,ts,recv_at,cpu_pct,ram_pct,gpu_util,gpu_temp,vram_used_mb,enc_sessions,
			idle_sec,net_rx_kbps,net_tx_kbps,rtt_avg_ms,rtt_max_ms,jitter_ms,ping_loss_pct,raw)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			env.AgentID, env.TS, now, m.CPUPct, m.RAMPct, gu, gt, vram, enc,
			m.IdleSec, m.NetRxKbps, m.NetTxKbps, m.RTTAvgMs, m.RTTMaxMs, m.JitterMs, m.PingLoss, string(env.Data))
		touch(env.AgentID, now)
		return err

	case proto.TypeHostStatus:
		var h proto.HostStatus
		if err := json.Unmarshal(env.Data, &h); err != nil {
			return err
		}
		_, err := db.Exec(`UPDATE agents SET host_json=?, last_seen=? WHERE agent_id=?`, string(env.Data), now, env.AgentID)
		log.Printf("[%s] host: stage=%s sunshine=%v/%v ver=%s upnp=%v tailscale=%s %s", env.AgentID, h.Stage,
			h.Sunshine.Installed, h.Sunshine.Running, h.Sunshine.Version, h.Sunshine.UPnP, h.Tailscale.IP, h.Error)
		go checkConnect(env.AgentID, remote, h)
		return err

	case proto.TypePairResult:
		var r proto.PairResult
		if err := json.Unmarshal(env.Data, &r); err != nil {
			return err
		}
		pairMu.Lock()
		if ch := pairWaiters[r.ReqID]; ch != nil {
			ch <- r
		}
		pairMu.Unlock()
		return nil

	case proto.TypeNetwork:
		var n proto.NetworkTest
		if err := json.Unmarshal(env.Data, &n); err != nil {
			return err
		}
		_, err := db.Exec(`INSERT INTO network_tests(agent_id,ts,trigger,public_ip,isp,nat_mapping,port_preserved,
			down_mbps,up_mbps,ping_ms,jitter_ms,stun_error,speedtest_error,raw)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			env.AgentID, env.TS, n.Trigger, n.PublicIP, n.ISP, n.NATMapping, n.PortKept,
			n.DownMbps, n.UpMbps, n.PingMs, n.JitterMs, n.STUNError, n.SpeedtestError, string(env.Data))
		if now-env.TS < 600 { // không log dữ liệu cũ (gửi bù / backfill)
			log.Printf("[%s] network: %s %s nat=%s down=%.1f up=%.1f", env.AgentID, n.PublicIP, n.ISP, n.NATMapping, n.DownMbps, n.UpMbps)
		}
		touch(env.AgentID, now)
		return err
	}
	return nil
}

func touch(agentID string, now int64) {
	_, _ = db.Exec(`UPDATE agents SET last_seen=? WHERE agent_id=?`, now, agentID)
}

// ---------- API ----------

func api(h func(w http.ResponseWriter, r *http.Request) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if apiToken != "" && r.Header.Get("Authorization") != "Bearer "+apiToken && r.URL.Query().Get("token") != apiToken {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		v, err := h(w, r)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			v = map[string]string{"error": err.Error()}
		}
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		_ = enc.Encode(v)
	}
}

func listAgents(w http.ResponseWriter, r *http.Request) (any, error) {
	rows, err := db.Query(`SELECT a.agent_id,a.hostname,a.version,a.cpu_model,a.ram_mb,a.gpu_name,a.gpu_vendor,a.gpu_encoder,
		a.remote_addr,a.first_seen,a.last_seen,
		(SELECT public_ip||' | '||isp||' | nat='||nat_mapping||' | up='||up_mbps||'Mbps'
		   FROM network_tests n WHERE n.agent_id=a.agent_id ORDER BY ts DESC LIMIT 1),
		COALESCE(json_extract(a.host_json,'$.stage'),''), COALESCE(a.connect_mode,''), COALESCE(a.connect_addr,'')
		FROM agents a ORDER BY a.last_seen DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	connsMu.Lock()
	online := map[string]bool{}
	for id := range conns {
		online[id] = true
	}
	connsMu.Unlock()

	var out []map[string]any
	for rows.Next() {
		var id, host, ver, cpu, gName, gVendor, gEnc, remote string
		var lastNet sql.NullString
		var stage, cMode, cAddr string
		var ram, first, last int64
		if err := rows.Scan(&id, &host, &ver, &cpu, &ram, &gName, &gVendor, &gEnc, &remote, &first, &last, &lastNet,
			&stage, &cMode, &cAddr); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{
			"agent_id": id, "online": online[id], "hostname": host, "version": ver,
			"cpu": cpu, "ram_mb": ram, "gpu": gName, "gpu_vendor": gVendor, "encoder": gEnc,
			"remote_addr": remote, "first_seen": fmtTS(first), "last_seen": fmtTS(last),
			"last_network": lastNet.String,
			"host_stage":   stage, "connect_mode": cMode, "connect_addr": cAddr,
		})
	}
	return out, rows.Err()
}

func getAgent(w http.ResponseWriter, r *http.Request) (any, error) {
	var hello string
	err := db.QueryRow(`SELECT hello_json FROM agents WHERE agent_id=?`, r.PathValue("id")).Scan(&hello)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(hello), nil
}

func getMetrics(w http.ResponseWriter, r *http.Request) (any, error) {
	since := time.Now().Add(-time.Duration(qInt(r, "hours", 24)) * time.Hour).Unix()
	return queryMaps(`SELECT datetime(ts,'unixepoch',?) AS time, cpu_pct, ram_pct, gpu_util, gpu_temp, vram_used_mb,
		enc_sessions, idle_sec, net_rx_kbps, net_tx_kbps, rtt_avg_ms, rtt_max_ms, jitter_ms, ping_loss_pct
		FROM metrics WHERE agent_id=? AND ts>=? ORDER BY ts`, tzOffset, r.PathValue("id"), since)
}

func getNetwork(w http.ResponseWriter, r *http.Request) (any, error) {
	return queryMaps(`SELECT datetime(ts,'unixepoch',?) AS time, trigger, public_ip, isp, nat_mapping, port_preserved,
		down_mbps, up_mbps, ping_ms, jitter_ms, stun_error, speedtest_error
		FROM network_tests WHERE agent_id=? ORDER BY ts DESC LIMIT ?`, tzOffset, r.PathValue("id"), qInt(r, "limit", 50))
}

func triggerNetTest(w http.ResponseWriter, r *http.Request) (any, error) {
	id := r.PathValue("id")
	connsMu.Lock()
	c := conns[id]
	connsMu.Unlock()
	if c == nil {
		w.WriteHeader(http.StatusNotFound)
		return map[string]string{"error": "agent không online"}, nil
	}
	if err := c.send(proto.Command{Type: proto.CmdNetworkTest}); err != nil {
		return nil, err
	}
	return map[string]string{"status": "đã gửi lệnh test mạng"}, nil
}

// ---------- kết nối Moonlight ----------

// checkConnect xác định khách ngoài Internet vào Sunshine bằng đường nào:
//   - public: vào thẳng IP public (UPnP hoặc port forward đã mở port)
//   - tailscale: qua IP Tailscale của host
//   - none: chưa có đường nào
//
// Lưu ý: chỉ chính xác khi server chạy ngoài mạng nhà của host (VPS). Nếu server
// cùng mạng LAN, phép thử IP public phụ thuộc router có hỗ trợ NAT loopback hay không.
func checkConnect(agentID, remote string, h proto.HostStatus) {
	mode, addr := "none", ""
	detail := map[string]any{}
	port := h.Sunshine.Port
	if port == 0 {
		port = 47989
	}

	if h.Sunshine.Running {
		pub := publicIPFor(agentID, remote)
		detail["public_ip"] = pub
		if pub != "" {
			ok, why := tcpOpen(pub, port)
			detail["public_tcp_"+strconv.Itoa(port)] = why
			if ok {
				mode, addr = "public", pub
			}
		}
		if mode == "none" && h.Tailscale.IP != "" {
			mode, addr = "tailscale", h.Tailscale.IP
		}
	} else {
		detail["reason"] = "Sunshine chưa chạy"
	}

	dj, _ := json.Marshal(detail)
	_, _ = db.Exec(`UPDATE agents SET connect_mode=?, connect_addr=?, connect_checked=?, connect_detail=? WHERE agent_id=?`,
		mode, addr, time.Now().Unix(), string(dj), agentID)
	log.Printf("[%s] kết nối Moonlight: mode=%s addr=%s %s", agentID, mode, addr, dj)

	// Không vào trực tiếp được và chưa có Tailscale -> yêu cầu agent cài Tailscale (1 lần mỗi phiên kết nối)
	if mode == "none" && h.Sunshine.Running && h.Tailscale.IP == "" && tsAuthKey != "" {
		connsMu.Lock()
		c := conns[agentID]
		connsMu.Unlock()
		if c != nil && !c.tsSent {
			c.tsSent = true
			data, _ := json.Marshal(proto.TailscaleSetup{AuthKey: tsAuthKey, LoginServer: tsLogin})
			if err := c.send(proto.Command{Type: proto.CmdTailscaleSetup, Data: data}); err == nil {
				log.Printf("[%s] UPnP không dùng được -> gửi lệnh cài Tailscale", agentID)
			}
		}
	}
}

// publicIPFor: ưu tiên IP mà server nhìn thấy (khi server ở Internet), nếu là IP nội bộ thì dùng IP từ STUN.
func publicIPFor(agentID, remote string) string {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	if ip := net.ParseIP(host); ip != nil && !ip.IsPrivate() && !ip.IsLoopback() && !isCGNAT(ip) {
		return ip.String()
	}
	var pub string
	_ = db.QueryRow(`SELECT public_ip FROM network_tests WHERE agent_id=? AND public_ip<>'' ORDER BY ts DESC LIMIT 1`, agentID).Scan(&pub)
	return pub
}

func isCGNAT(ip net.IP) bool {
	ip4 := ip.To4()
	return ip4 != nil && ip4[0] == 100 && ip4[1]&0xC0 == 64
}

func tcpOpen(ip string, port int) (bool, string) {
	c, err := net.DialTimeout("tcp", net.JoinHostPort(ip, strconv.Itoa(port)), 4*time.Second)
	if err != nil {
		return false, err.Error()
	}
	c.Close()
	return true, "open"
}

func getConnect(w http.ResponseWriter, r *http.Request) (any, error) {
	var hostJSON, mode, addr, detail sql.NullString
	var checked sql.NullInt64
	err := db.QueryRow(`SELECT host_json, connect_mode, connect_addr, connect_checked, connect_detail FROM agents WHERE agent_id=?`,
		r.PathValue("id")).Scan(&hostJSON, &mode, &addr, &checked, &detail)
	if err != nil {
		return nil, err
	}
	var h proto.HostStatus
	_ = json.Unmarshal([]byte(hostJSON.String), &h)
	hint := map[string]string{
		"public":    "Trong Moonlight: Add PC -> nhập địa chỉ ở trường address",
		"tailscale": "Thiết bị của khách cần cài Tailscale và vào cùng tailnet, rồi Add PC bằng địa chỉ ở trường address",
		"none":      "Chưa có đường vào từ Internet: bật UPnP trên router, port forward TCP 47984,47989,48010 + UDP 47998-48000, hoặc chạy server với -ts-authkey",
	}[mode.String]
	return map[string]any{
		"mode":          mode.String,
		"address":       addr.String,
		"lan_addresses": h.LanIPs,
		"tailscale_ip":  h.Tailscale.IP,
		"stage":         h.Stage,
		"error":         h.Error,
		"sunshine":      h.Sunshine,
		"checked_at":    fmtTS(checked.Int64),
		"detail":        json.RawMessage(nz(detail.String, "{}")),
		"hint":          hint,
	}, nil
}

// pairAgent: khách mở Moonlight -> Add PC -> Moonlight hiện PIN 4 số -> gọi API này với PIN đó.
func pairAgent(w http.ResponseWriter, r *http.Request) (any, error) {
	var req proto.PairRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.PIN) != 4 {
		w.WriteHeader(http.StatusBadRequest)
		return map[string]string{"error": `body cần dạng {"pin":"1234","name":"ten-thiet-bi"}`}, nil
	}
	c := onlineConn(r.PathValue("id"))
	if c == nil {
		w.WriteHeader(http.StatusNotFound)
		return map[string]string{"error": "agent không online"}, nil
	}
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	req.ReqID = hex.EncodeToString(b)
	ch := make(chan proto.PairResult, 1)
	pairMu.Lock()
	pairWaiters[req.ReqID] = ch
	pairMu.Unlock()
	defer func() { pairMu.Lock(); delete(pairWaiters, req.ReqID); pairMu.Unlock() }()

	data, _ := json.Marshal(req)
	if err := c.send(proto.Command{Type: proto.CmdSunshinePair, Data: data}); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	select {
	case res := <-ch:
		if !res.OK {
			w.WriteHeader(http.StatusBadGateway)
		}
		return res, nil
	case <-ctx.Done():
		w.WriteHeader(http.StatusGatewayTimeout)
		return map[string]string{"error": "agent không phản hồi"}, nil
	}
}

func refreshAgent(w http.ResponseWriter, r *http.Request) (any, error) {
	c := onlineConn(r.PathValue("id"))
	if c == nil {
		w.WriteHeader(http.StatusNotFound)
		return map[string]string{"error": "agent không online"}, nil
	}
	if err := c.send(proto.Command{Type: proto.CmdHostRefresh}); err != nil {
		return nil, err
	}
	return map[string]string{"status": "đã yêu cầu agent kiểm tra lại Sunshine"}, nil
}

func onlineConn(id string) *agentConn {
	connsMu.Lock()
	defer connsMu.Unlock()
	return conns[id]
}

func nz(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

// reportIdle: % thời gian máy rảnh (không ai thao tác >= idle_min phút) theo từng khung giờ trong ngày.
func reportIdle(w http.ResponseWriter, r *http.Request) (any, error) {
	idleSec := qInt(r, "idle_min", 5) * 60
	days := qInt(r, "days", 14)
	since := time.Now().Add(-time.Duration(days) * 24 * time.Hour).Unix()
	q := `SELECT agent_id, CAST(strftime('%H', ts, 'unixepoch', ?) AS INTEGER) AS hour,
		ROUND(AVG(CASE WHEN idle_sec >= ? THEN 100.0 ELSE 0 END),1) AS idle_pct,
		ROUND(AVG(cpu_pct),1) AS avg_cpu, ROUND(AVG(gpu_util),1) AS avg_gpu,
		ROUND(AVG(net_tx_kbps)/1000,2) AS avg_up_mbps_used,
		COUNT(*) AS samples
		FROM metrics WHERE ts >= ? AND idle_sec >= 0`
	args := []any{tzOffset, idleSec, since}
	if a := r.URL.Query().Get("agent"); a != "" {
		q += ` AND agent_id = ?`
		args = append(args, a)
	}
	q += ` GROUP BY agent_id, hour ORDER BY agent_id, hour`
	return queryMaps(q, args...)
}

// reportNetwork: tổng hợp mạng theo từng IP public (thường = 1 tiệm).
func reportNetwork(w http.ResponseWriter, r *http.Request) (any, error) {
	return queryMaps(`SELECT public_ip, isp, COUNT(DISTINCT agent_id) AS machines,
		GROUP_CONCAT(DISTINCT nat_mapping) AS nat_types,
		ROUND(AVG(NULLIF(down_mbps,0)),1) AS avg_down, ROUND(MIN(NULLIF(up_mbps,0)),1) AS min_up,
		ROUND(AVG(NULLIF(up_mbps,0)),1) AS avg_up, ROUND(AVG(NULLIF(ping_ms,0)),1) AS avg_ping,
		COUNT(*) AS tests
		FROM network_tests WHERE public_ip <> '' GROUP BY public_ip, isp ORDER BY machines DESC`)
}

// ---------- tiện ích ----------

func queryMaps(q string, args ...any) ([]map[string]any, error) {
	rows, err := db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	out := []map[string]any{}
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		m := make(map[string]any, len(cols))
		for i, c := range cols {
			if b, ok := vals[i].([]byte); ok {
				m[c] = string(b)
			} else {
				m[c] = vals[i]
			}
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func qInt(r *http.Request, key string, def int) int {
	if v, err := strconv.Atoi(r.URL.Query().Get(key)); err == nil && v > 0 {
		return v
	}
	return def
}

func fmtTS(ts int64) string {
	if ts == 0 {
		return ""
	}
	return time.Unix(ts, 0).Format("2006-01-02 15:04:05")
}
