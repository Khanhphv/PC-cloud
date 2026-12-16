// WebSocket cho agent: nhận kết nối, lưu message vào SQLite, quản lý danh sách agent online.
package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"pc-server/internal/proto"
)

var (
	pairMu      sync.Mutex
	pairWaiters = map[string]pairWaiter{}

	connsMu sync.Mutex
	conns   = map[string]*agentConn{}
)

type pairWaiter struct {
	conn   *agentConn
	result chan proto.PairResult
}

func acceptPairResult(c *agentConn, r proto.PairResult) {
	pairMu.Lock()
	defer pairMu.Unlock()
	waiter, ok := pairWaiters[r.ReqID]
	if ok && waiter.conn == c {
		select {
		case waiter.result <- r:
		default:
		}
	}
}

type agentConn struct {
	secure bool
	health atomic.Pointer[hostHealth]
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
	installation := r.Header.Get("X-PC-Install")
	if installation != "" {
		if r.TLS == nil && !fromTLSProxy(r) {
			http.Error(w, "TLS required", 403)
			return
		}
		ok, err := registerPilotPC(agentID, installation, r.Header.Get("X-PC-Claim"))
		if err != nil || !ok {
			http.Error(w, "host identity denied", 403)
			return
		}
	} else {
		var pinned bool
		if db.QueryRow("SELECT EXISTS(SELECT 1 FROM pilot_pcs WHERE agent=?)", agentID).Scan(&pinned) != nil || pinned {
			http.Error(w, "host identity required", 403)
			return
		}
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
	c := &agentConn{secure: r.TLS != nil || fromTLSProxy(r), ws: ws, addr: remote, at: time.Now()}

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
		if env.Type == "agent.update-status" {
			if err := saveAgentUpdate(agentID, env.Data, c); err != nil {
				log.Printf("[%s] lưu trạng thái cập nhật: %v", agentID, err)
			}
			continue
		}
		if env.Type == proto.TypePairResult {
			var result proto.PairResult
			if json.Unmarshal(env.Data, &result) == nil {
				acceptPairResult(c, result)
			}
			continue
		}
		if env.Type == "pilot.lease-ack" {
			if err := receivePilotLease(agentID, env.Data, c); err != nil {
				log.Printf("pilot ack: %v", err)
			}
			continue
		}
		if env.Type == "host.health" {
			recordHealth(agentID, env.Data, c)
			if installation != "" {
				sendTrayStatus(agentID, c)
			}
			if err := syncPilotLease(agentID, c); err != nil {
				log.Printf("pilot lease: %v", err)
			}
			continue
		}
		if env.Type == proto.TypeAgentLog {
			if err := handleAgentLog(agentID, env.Data); err != nil {
				log.Printf("[%s] lưu agent.log lỗi: %v", agentID, err)
			}
			continue
		}
		if err := store(env, remote); err != nil {
			log.Printf("[%s] lưu %s lỗi: %v", agentID, env.Type, err)
		} else if env.Type == proto.TypeHello {
			var hello proto.Hello
			if json.Unmarshal(env.Data, &hello) == nil && hello.CanUpdate {
				acknowledgeAgentVersion(agentID, hello.AgentVersion, c)
			}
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
		log.Printf("[%s] host: stage=%s sunshine=%v/%v ver=%s upnp=%v tailscale=%s firewall_open=%v %s", env.AgentID, h.Stage,
			h.Sunshine.Installed, h.Sunshine.Running, h.Sunshine.Version, h.Sunshine.UPnP, h.Tailscale.IP, h.Firewall.Open, h.Error)
		go checkConnect(env.AgentID, remote, h)
		return err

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

// recordHealth: host.health không qua store() (chỉ giữ trong bộ nhớ để phục vụ /connect, /pair),
// nhưng vẫn là bằng chứng agent còn sống (gửi mỗi 8s) nên vẫn phải cập nhật last_seen — nếu không,
// dashboard có thể hiện "Online" (do conn còn mở) trong khi "Lần cuối liên lạc" đứng im vì
// metrics/hello/host-status đã ngừng từ lâu, gây hiểu lầm là host vẫn đang hoạt động bình thường.
func recordHealth(agentID string, data json.RawMessage, c *agentConn) {
	var h hostHealth
	if json.Unmarshal(data, &h) != nil {
		return
	}
	h.received = time.Now()
	c.health.Store(&h)
	touch(agentID, h.received.Unix())
}

// handleAgentLog: lô dòng log agent gửi lên (xem proto.TypeAgentLog) — tách riêng khỏi
// handleWS để test được mà không cần dựng WebSocket thật.
func handleAgentLog(agentID string, data json.RawMessage) error {
	var al proto.AgentLog
	if err := json.Unmarshal(data, &al); err != nil {
		return err
	}
	// agent (logship.go) tự chia envelope theo maxLogEnvelopeBytes nên bình thường không bao giờ
	// chạm ngưỡng này — chỉ là lớp chặn phụ, nhất quán với postClientLogs: bỏ cả lô thay vì
	// âm thầm cắt rồi coi như đã lưu hết.
	if len(al.Lines) > maxLinesPerDeviceLogRequest {
		return fmt.Errorf("%d dòng vượt giới hạn %d, bỏ cả lô", len(al.Lines), maxLinesPerDeviceLogRequest)
	}
	return insertDeviceLogs("agent", agentID, al.Lines)
}

func onlineConn(id string) *agentConn {
	connsMu.Lock()
	defer connsMu.Unlock()
	return conns[id]
}
