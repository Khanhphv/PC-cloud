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
	UUID     string `json:"uuid"`
	Port     int    `json:"port"`
	APIOK    bool   `json:"api_ok"`
	received time.Time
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
		hosts = append(hosts, h)
	}
	return hosts, rows.Err()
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
	agentID := r.PathValue("id")
	var body struct {
		Attempt                  string `json:"attempt_id"`
		PIN, Name, UUID, Address string
		Port                     int
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body) != nil || !deviceIDPattern.MatchString(body.Attempt) || !validPairPIN(body.PIN) || body.UUID == "" || body.Address == "" || len(body.Name) > 255 {
		log.Printf("[%s] pair relay: body không hợp lệ", agentID)
		http.Error(w, "invalid pair request", 400)
		return
	}
	c := onlineConn(agentID)
	if c == nil || !c.secure {
		log.Printf("[%s] pair relay: agent không online hoặc kết nối chưa secure", agentID)
		http.Error(w, "secure agent unavailable", 503)
		return
	}
	h := c.health.Load()
	if h == nil || !h.APIOK || h.UUID != body.UUID || h.Port != body.Port || time.Since(h.received) >= 25*time.Second {
		log.Printf("[%s] pair relay: health không khớp hoặc quá cũ (có health=%v, khớp uuid=%v, khớp port=%v)",
			agentID, h != nil, h != nil && h.UUID == body.UUID, h != nil && h.Port == body.Port)
		http.Error(w, "host identity or health changed", 409)
		return
	}
	var current bool
	if err := db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM agents WHERE agent_id=? AND connect_addr=? AND connect_mode IN ('public','tailscale'))`, agentID, body.Address).Scan(&current); err != nil {
		log.Printf("[%s] pair relay: lỗi đọc database: %v", agentID, err)
		http.Error(w, "database unavailable", 503)
		return
	}
	if !current {
		log.Printf("[%s] pair relay: địa chỉ kết nối đã đổi, client gửi %s", agentID, body.Address)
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
		log.Printf("[%s] pair relay: client=%s không được relay (status=%d, attempt đã có kết quả hoặc đang bận)", agentID, client, status)
		w.WriteHeader(status)
		return
	}
	_, status, err = sendPair(r.Context(), agentID, c, body.PIN, body.Name)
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
