// API JSON: danh sách agent, số liệu, báo cáo, điều khiển agent (pair/refresh/network-test).
package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"time"

	"pc-server/internal/proto"
)

func api(h func(w http.ResponseWriter, r *http.Request) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if apiToken != "" && r.Header.Get("Authorization") != "Bearer "+apiToken && r.URL.Query().Get("token") != apiToken {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		v, err := h(w, r)
		writeAPI(w, v, err)
	}
}

// publicAPI: giống api() nhưng không yêu cầu API_TOKEN — dùng cho route app client gọi trực tiếp
// (MVP giai đoạn 1: list host + tự pair, không đăng nhập). Handler đứng sau phải tự giới hạn dữ liệu
// trả về ở mức an toàn cho public (không lộ số liệu máy, địa chỉ nội bộ...).
func publicAPI(h func(w http.ResponseWriter, r *http.Request) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		v, err := h(w, r)
		writeAPI(w, v, err)
	}
}

func writeAPI(w http.ResponseWriter, v any, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		v = map[string]string{"error": err.Error()}
	}
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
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
		"none":      "Chưa có đường vào từ Internet: bật UPnP trên router, port forward TCP 47984,47989,48010 + UDP 47998-48000,48002,48010, hoặc chạy server với -ts-authkey",
	}[mode.String]
	if h.Firewall.Checked && !h.Firewall.Open {
		hint = "Windows Firewall trên máy host đang chặn Sunshine: chạy agent bằng quyền Administrator để agent tự mở, hoặc xem firewall.blocking. " + hint
	}
	return map[string]any{
		"mode":          mode.String,
		"address":       addr.String,
		"lan_addresses": h.LanIPs,
		"tailscale_ip":  h.Tailscale.IP,
		"stage":         h.Stage,
		"error":         h.Error,
		"sunshine":      h.Sunshine,
		"firewall":      h.Firewall,
		"checked_at":    fmtTS(checked.Int64),
		"detail":        json.RawMessage(nz(detail.String, "{}")),
		"hint":          hint,
	}, nil
}

// pairAgent: khách mở Moonlight -> Add PC -> Moonlight hiện PIN 4 số -> gọi API này với PIN đó.
func pairAgent(w http.ResponseWriter, r *http.Request) (any, error) {
	var req proto.PairRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return map[string]string{"error": `body cần dạng {"pin":"1234","name":"ten-thiet-bi"}`}, nil
	}
	v, status, err := doPair(r.Context(), r.PathValue("id"), req.PIN, req.Name)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		w.WriteHeader(status)
	}
	return v, nil
}

// pairPublic: giống pairAgent nhưng không cần token, dùng cho app client (MVP giai đoạn 1 — xem
// memory-bank/decisions-log.md 2026-12-04). App client tự sinh PIN (không hiện cho người dùng), tự
// làm phần pairing phía Moonlight protocol bằng PIN đó, rồi gọi API này để relay PIN xuống agent.
func pairPublic(w http.ResponseWriter, r *http.Request) (any, error) {
	var req proto.PairRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return map[string]string{"error": `body cần dạng {"pin":"1234","name":"ten-thiet-bi"}`}, nil
	}
	v, status, err := doPair(r.Context(), r.PathValue("id"), req.PIN, req.Name)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		w.WriteHeader(status)
	}
	return v, nil
}

// doPair: gửi PIN cho agent qua WebSocket và chờ kết quả — dùng chung cho pairAgent (có token) và
// pairPublic (không token).
func doPair(ctx context.Context, agentID, pin, name string) (any, int, error) {
	// agentID tới từ URL path, pairPublic không yêu cầu token -> dùng %q để không bị chèn dòng log giả
	// qua ký tự xuống dòng, và cố tình không log 2 lỗi dưới đây (PIN sai/agent không online): route
	// public này ai cũng gọi được, log mỗi lần sẽ dễ bị xả trôi ring buffer /admin/logs.
	if !validPairPIN(pin) {
		return map[string]string{"error": `body cần dạng {"pin":"1234","name":"ten-thiet-bi"}`}, http.StatusBadRequest, nil
	}
	c := onlineConn(agentID)
	if c == nil {
		return map[string]string{"error": "agent không online"}, http.StatusNotFound, nil
	}
	return sendPair(ctx, agentID, c, proto.PairRequest{PIN: pin, Name: name})
}

func validPairPIN(pin string) bool {
	if len(pin) != 4 {
		return false
	}
	for _, digit := range pin {
		if digit < '0' || digit > '9' {
			return false
		}
	}
	return true
}

func sendPair(ctx context.Context, agentID string, c *agentConn, req proto.PairRequest) (any, int, error) {
	if ctx.Value(pilotPairContext{}) != true {
		var enrolled bool
		if err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM pilot_pcs WHERE agent=? AND owner IS NOT NULL)", agentID).Scan(&enrolled); err != nil {
			return nil, 503, err
		}
		if enrolled {
			return nil, 403, nil
		}
	}
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	req.ReqID = hex.EncodeToString(b)
	ch := make(chan proto.PairResult, 1)
	pairMu.Lock()
	pairWaiters[req.ReqID] = pairWaiter{c, ch}
	pairMu.Unlock()
	defer func() { pairMu.Lock(); delete(pairWaiters, req.ReqID); pairMu.Unlock() }()

	data, _ := json.Marshal(req)
	if err := c.send(proto.Command{Type: proto.CmdSunshinePair, Data: data}); err != nil {
		return nil, 0, err
	}
	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	select {
	case res := <-ch:
		if !res.OK {
			log.Printf("[%s] pair: agent báo thất bại: %s", agentID, res.Error)
			return res, http.StatusBadGateway, nil
		}
		log.Printf("[%s] pair: thành công", agentID)
		return res, http.StatusOK, nil
	case <-cctx.Done():
		log.Printf("[%s] pair: hết 20s chờ agent phản hồi (req_id=%s) — agent có thể đã mất kết nối WebSocket hoặc Sunshine không trả lời", agentID, req.ReqID)
		return map[string]string{"error": "agent không phản hồi"}, http.StatusGatewayTimeout, nil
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

// listPublicHosts: danh sách host đang online cho app client (MVP giai đoạn 1 — không đăng nhập).
// Chỉ trả tối thiểu, khác listAgents (không lộ cpu/ram/gpu/remote_addr).
func listPublicHosts(w http.ResponseWriter, r *http.Request) (any, error) {
	rows, err := db.Query(`SELECT agent_id, hostname FROM agents`)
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

	out := []map[string]any{}
	for rows.Next() {
		var id, host string
		if err := rows.Scan(&id, &host); err != nil {
			return nil, err
		}
		if !online[id] {
			continue
		}
		out = append(out, map[string]any{"agent_id": id, "hostname": host, "online": true})
	}
	return out, rows.Err()
}

// getConnectPublic: rút gọn getConnect cho app client — chỉ mode/address/port, không lộ thông tin
// debug nội bộ (lan_addresses/detail/hint).
func getConnectPublic(w http.ResponseWriter, r *http.Request) (any, error) {
	var hostJSON, mode, addr sql.NullString
	err := db.QueryRow(`SELECT host_json, connect_mode, connect_addr FROM agents WHERE agent_id=?`,
		r.PathValue("id")).Scan(&hostJSON, &mode, &addr)
	if err == sql.ErrNoRows {
		w.WriteHeader(http.StatusNotFound)
		return map[string]string{"error": "không có host này"}, nil
	}
	if err != nil {
		return nil, err
	}
	if mode.String == "" || mode.String == "none" {
		w.WriteHeader(http.StatusNotFound)
		return map[string]string{"error": "host chưa có đường kết nối"}, nil
	}
	var h proto.HostStatus
	_ = json.Unmarshal([]byte(hostJSON.String), &h)
	port := h.Sunshine.Port
	if port == 0 {
		port = 47989
	}
	return map[string]any{"mode": mode.String, "address": addr.String, "port": port}, nil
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
