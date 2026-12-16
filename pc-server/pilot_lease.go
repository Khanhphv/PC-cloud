package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"pc-server/internal/proto"
	"time"
)

type pilotLease struct {
	Attempt   string `json:"attempt"`
	Phase     string `json:"phase"`
	Until     int64  `json:"until"`
	Committed int64  `json:"committed,omitempty"`
}

// Send the durable command again on every authenticated health report until
// acknowledged. A disconnected host stays reserved through cleanup.
func syncPilotLease(agent string, c *agentConn) error {
	if !c.secure {
		return nil
	}
	_, err := db.Exec("UPDATE pilot_leases SET phase='cleanup' WHERE agent=? AND phase IN ('arming','armed','committing','running') AND until_ms<=?", agent, time.Now().UnixMilli())
	if err != nil {
		return err
	}
	var l pilotLease
	err = db.QueryRow("SELECT attempt,phase,until_ms FROM pilot_leases WHERE agent=? AND phase IN ('arming','committing','cleanup')", agent).Scan(&l.Attempt, &l.Phase, &l.Until)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return c.send(map[string]any{"type": "pilot.lease", "data": l})
}

// notifyPilotLease đẩy lệnh lease xuống agent ngay sau khi API phiên đổi phase
// (giữ máy → arming, có hình đầu → committing), không chờ lần host.health kế
// tiếp (agent gửi 8s/lần). Nếu chờ, hình đầu đến sát hạn chờ hình có thể bị host
// ngắt trước khi kịp nhận hạn thật, và client hết lượt thử lại frame. Gửi trùng
// với lần sync theo health vô hại: agent bỏ qua lệnh cùng attempt/phase/until.
// Là biến để test thay bằng bộ ghi.
var notifyPilotLease = func(agent string) { go pushPilotLease(agent) }

func pushPilotLease(agent string) {
	c := onlineConn(agent)
	if c == nil || c.ws == nil {
		return // agent offline: lần kết nối lại sẽ sync theo host.health
	}
	if err := syncPilotLease(agent, c); err != nil {
		log.Printf("pilot lease push %s: %v", agent, err)
	}
}

func confirmPilotLease(agent string, l pilotLease) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var next string
	switch l.Phase {
	case "arming":
		next = "armed"
	case "committing":
		next = "running"
	case "cleanup":
		next = "dirty"
	default:
		return nil
	}
	changed, err := tx.Exec("UPDATE pilot_leases SET phase=? WHERE agent=? AND attempt=? AND phase=? AND until_ms=?", next, agent, l.Attempt, l.Phase, l.Until)
	if err != nil {
		return err
	}
	n, err := changed.RowsAffected()
	if err != nil {
		return err
	}
	if n == 1 && (next == "running" || next == "dirty" && l.Committed == l.Until) {
		_, err = tx.Exec("UPDATE pilot_sessions SET deadline=? WHERE agent=? AND attempt=?", l.Until, agent, l.Attempt)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func receivePilotLease(agent string, raw json.RawMessage, c *agentConn) error {
	if !c.secure || onlineConn(agent) != c {
		return nil
	}
	var ack pilotLease
	if err := json.Unmarshal(raw, &ack); err != nil {
		return err
	}
	return confirmPilotLease(agent, ack)
}

type pilotPairContext struct{}

func pilotPair(w http.ResponseWriter, r *http.Request) {
	hash, ok := deviceHash(r)
	if !ok {
		http.Error(w, "unauthorized", 401)
		return
	}
	var req struct {
		PIN, Attempt string
		PairID       string `json:"attempt_id"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&req) != nil || (!validPairPIN(req.PIN) || !deviceIDPattern.MatchString(req.PairID)) {
		http.Error(w, "invalid PIN", 400)
		return
	}
	var agent string
	err := db.QueryRowContext(r.Context(), `SELECT l.agent FROM pilot_leases l JOIN pilot_sessions s USING(agent,attempt)
 JOIN pilot_logins t USING(renter) JOIN pilot_discord_accounts a USING(renter,discord_id)
 WHERE t.token_hash=? AND t.expires>unixepoch() AND l.attempt=? AND l.phase IN ('armed','running') AND l.until_ms>?`, hash, req.Attempt, time.Now().UnixMilli()).Scan(&agent)
	if err != nil {
		http.Error(w, "pair denied", 403)
		return
	}
	c := onlineConn(agent)
	if c == nil || !c.secure {
		http.Error(w, "offline", 409)
		return
	}
	_, status, err := sendPair(context.WithValue(r.Context(), pilotPairContext{}, true), agent, c, proto.PairRequest{AttemptID: req.PairID, PIN: req.PIN, Name: "pc-cloud-" + req.Attempt})
	if err != nil {
		http.Error(w, "pair failed", 502)
		return
	}
	w.WriteHeader(status)
}
