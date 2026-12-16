package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"time"

	"pc-server/internal/proto"
)

type hostHealth struct {
	UUID           string `json:"uuid"`
	Port           int    `json:"port"`
	APIOK          bool   `json:"api_ok"`
	Desktop        bool   `json:"desktop"`
	PilotLeaseGate bool   `json:"pilot_lease_gate"`
	received       time.Time
}
type clientHost struct {
	UUID    string `json:"uuid"`
	ID      string `json:"agent_id"`
	Name    string `json:"hostname"`
	Address string `json:"address"`
	Mode    string `json:"connect_mode"`
	Port    int    `json:"port"`
	Online  bool   `json:"online"`
	Ready   bool   `json:"ready"`
}

func autoGrantHosts() bool {
	return os.Getenv("PC_CLOUD_AUTO_GRANT_HOSTS") == "1"
}

const grantedHostRows = `
 FROM clients c CROSS JOIN agents a
 WHERE c.client_id=? AND c.revoked_at IS NULL
 AND (? OR EXISTS (
   SELECT 1 FROM client_host_access g
   WHERE g.client_id=c.client_id AND g.agent_id=a.agent_id AND g.revoked_at IS NULL
 ))`

func grantedHosts(ctx context.Context, id string) ([]clientHost, error) {
	rows, err := db.QueryContext(ctx, `SELECT a.agent_id, coalesce(a.hostname,''),coalesce(a.connect_addr,''),coalesce(a.connect_mode,''),coalesce(a.host_json,'')`+
		grantedHostRows+` ORDER BY a.agent_id`, id, autoGrantHosts())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	hosts := []clientHost{}
	for rows.Next() {
		var h clientHost
		var raw string
		if err := rows.Scan(&h.ID, &h.Name, &h.Address, &h.Mode, &raw); err != nil {
			return nil, err
		}
		h.updateReadiness(raw)
		hosts = append(hosts, h)
	}
	return hosts, rows.Err()
}

func (h *clientHost) updateReadiness(raw string) {
	var st proto.HostStatus
	_ = json.Unmarshal([]byte(raw), &st)
	h.Port = st.Sunshine.Port
	if h.Port == 0 {
		h.Port = 47989
	}
	if c := onlineConn(h.ID); c != nil {
		h.Online = true
		if live := c.health.Load(); live != nil {
			h.UUID = live.UUID
			h.Ready = c.secure && live.APIOK && live.UUID != "" && live.Port == h.Port && time.Since(live.received) < 25*time.Second && h.Address != "" && h.Mode != "" && h.Mode != "none"
		}
	}
}

func (h *clientHost) updatePilotReadiness(raw string) {
	h.updateReadiness(raw)
	if h.Ready {
		conn := onlineConn(h.ID)
		if conn == nil {
			h.Ready = false
			return
		}
		health := conn.health.Load()
		h.Ready = health != nil && health.Desktop && health.PilotLeaseGate
	}
}

func listClientHosts(w http.ResponseWriter, r *http.Request) {
	id := authenticatedDevice(w, r)
	if id == "" {
		return
	}
	hosts, err := grantedHosts(r.Context(), id)
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	if r.URL.Path == "/api/v1/hosts/resolve" {
		ip, err := netip.ParseAddr(r.URL.Query().Get("ip"))
		if err != nil {
			http.Error(w, "invalid IP", 400)
			return
		}
		var port uint64
		if r.URL.Query().Has("port") {
			port, err = strconv.ParseUint(r.URL.Query().Get("port"), 10, 16)
			if err != nil || port == 0 {
				http.Error(w, "invalid port", 400)
				return
			}
		}
		matches := []clientHost{}
		for _, h := range hosts {
			addr, err := netip.ParseAddr(h.Address)
			if err == nil && addr.Unmap() == ip.Unmap() && (port == 0 || int(port) == h.Port) {
				matches = append(matches, h)
			}
		}
		hosts = matches
	}
	updateResponse(w, 200, hosts)
}

func hostEvents(w http.ResponseWriter, r *http.Request) {
	id := authenticatedDevice(w, r)
	if id == "" {
		return
	}
	f, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "stream unavailable", 503)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	var previous []byte
	for {
		hosts, err := grantedHosts(r.Context(), id)
		if err != nil {
			return
		}
		data, err := json.Marshal(hosts)
		if err != nil {
			return
		}
		if !bytes.Equal(previous, data) {
			if _, err := fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
				return
			}
			previous = data
		} else {
			if _, err := fmt.Fprint(w, ": heartbeat\n\n"); err != nil {
				return
			}
		}
		f.Flush()
		select {
		case <-r.Context().Done():
			return
		case <-tick.C:
		}
	}
}

func authorizedHost(next http.HandlerFunc) http.HandlerFunc {
	return requireTLS(func(w http.ResponseWriter, r *http.Request) {
		id := authenticatedDevice(w, r)
		if id == "" {
			return
		}
		var allowed bool
		err := db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1`+grantedHostRows+` AND a.agent_id=?)`,
			id, autoGrantHosts(), r.PathValue("id")).Scan(&allowed)
		if err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		if !allowed {
			http.Error(w, "access denied", 403)
			return
		}
		next(w, r)
	})
}

func pairGrantedHost(w http.ResponseWriter, r *http.Request) {
	relayGrantedPair(w, r, sendPair)
}

func relayGrantedPair(w http.ResponseWriter, r *http.Request, relay func(context.Context, string, *agentConn, proto.PairRequest) (any, int, error)) {
	agentID := r.PathValue("id")
	var body struct {
		Attempt                  string `json:"attempt_id"`
		PIN, Name, UUID, Address string
		Port                     int
	}
	// %q (không %s) cho mọi giá trị do client gửi (agentID, body.Address) để tránh bị chèn dòng log
	// giả qua ký tự xuống dòng — route này chỉ cần device token hợp lệ sau 1 vài bước kiểm tra dưới,
	// các bước trước đó (parse body, tìm agent) chưa cần token.
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body) != nil || !deviceIDPattern.MatchString(body.Attempt) || !validPairPIN(body.PIN) || body.UUID == "" || body.Address == "" || len(body.Name) > 255 {
		log.Printf("[%q] pair relay: body không hợp lệ", agentID)
		http.Error(w, "invalid pair request", 400)
		return
	}
	c := onlineConn(agentID)
	if c == nil || !c.secure {
		log.Printf("[%q] pair relay: agent không online hoặc kết nối chưa secure", agentID)
		http.Error(w, "secure agent unavailable", 503)
		return
	}
	h := c.health.Load()
	if h == nil || !h.APIOK || h.UUID != body.UUID || h.Port != body.Port || time.Since(h.received) >= 25*time.Second {
		var apiOK bool
		var age time.Duration
		if h != nil {
			apiOK = h.APIOK
			age = time.Since(h.received)
		}
		log.Printf("[%q] pair relay: health không khớp hoặc quá cũ (có health=%v, api_ok=%v, khớp uuid=%v, khớp port=%v, age=%s)",
			agentID, h != nil, apiOK, h != nil && h.UUID == body.UUID, h != nil && h.Port == body.Port, age)
		http.Error(w, "host identity or health changed", 409)
		return
	}
	var current bool
	if err := db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM agents WHERE agent_id=? AND connect_addr=? AND connect_mode IN ('public','tailscale'))`, agentID, body.Address).Scan(&current); err != nil {
		log.Printf("[%q] pair relay: lỗi đọc database: %v", agentID, err)
		http.Error(w, "database unavailable", 503)
		return
	}
	if !current {
		log.Printf("[%q] pair relay: địa chỉ kết nối đã đổi, client gửi %q", agentID, body.Address)
		http.Error(w, "address changed", 409)
		return
	}
	client := authenticatedDevice(w, r)
	if client == "" {
		return
	}
	send, status, err := reserveAttempt(r.Context(), client, agentID, body.Attempt)
	if err != nil {
		log.Printf("[%s] pair relay: lỗi đọc database khi đặt attempt: %v", agentID, err)
		http.Error(w, "database unavailable", 503)
		return
	}
	if !send {
		// 204/202: attempt này client đã gọi trước đó rồi (idempotent retry) — không phải thất bại,
		// chỉ 409/429/403 mới là thực sự bị chặn.
		switch status {
		case 204:
			log.Printf("[%s] pair relay: client=%s gọi lại attempt đã accepted trước đó (idempotent)", agentID, client)
		case 202:
			log.Printf("[%s] pair relay: client=%s gọi lại attempt đang relay (idempotent)", agentID, client)
		default:
			log.Printf("[%s] pair relay: client=%s bị chặn (status=%d)", agentID, client, status)
		}
		w.WriteHeader(status)
		return
	}
	_, status, err = relay(r.Context(), agentID, c, proto.PairRequest{AttemptID: body.Attempt, PIN: body.PIN, Name: body.Name})
	if err != nil {
		log.Printf("[%s] pair relay: lỗi gửi lệnh qua WebSocket: %v", agentID, err)
		status = 502
	}
	state := "accepted"
	var code any
	if status != 200 {
		state = "unknown"
		code = "relay_incomplete"
	}
	if _, err := db.Exec("UPDATE pair_attempts SET status=?,error_code=?,updated_at=unixepoch() WHERE attempt_id=?", state, code, body.Attempt); err != nil {
		log.Printf("[%s] pair relay: lỗi ghi database kết quả: %v", agentID, err)
		http.Error(w, "database unavailable", 503)
		return
	}
	if status != 200 {
		log.Printf("[%s] pair relay: client=%s thất bại (status=%d)", agentID, client, status)
		http.Error(w, "relay incomplete", status)
		return
	}
	log.Printf("[%s] pair relay: client=%s đã relay PIN thành công", agentID, client)
	w.WriteHeader(204)
}
