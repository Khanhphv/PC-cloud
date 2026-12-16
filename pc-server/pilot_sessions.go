package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"time"
)

// Discord identities bind to existing renter keys so grants and deadlines survive migration.
const pilotSchema = `
CREATE TABLE IF NOT EXISTS pilot_discord_accounts(discord_id TEXT PRIMARY KEY NOT NULL,renter TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS pilot_logins(token_hash BLOB PRIMARY KEY NOT NULL,discord_id TEXT NOT NULL,renter TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_grants(renter TEXT NOT NULL,agent TEXT NOT NULL,minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),PRIMARY KEY(renter,agent));
CREATE TABLE IF NOT EXISTS pilot_sessions(renter TEXT NOT NULL,agent TEXT NOT NULL,attempt TEXT NOT NULL UNIQUE,minutes INTEGER NOT NULL,wait_until INTEGER NOT NULL,deadline INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(renter,agent));
CREATE TABLE IF NOT EXISTS pilot_owners(discord TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS pilot_pcs(agent TEXT PRIMARY KEY,install_hash BLOB NOT NULL,claim BLOB UNIQUE NOT NULL,owner TEXT,name TEXT NOT NULL DEFAULT '',price REAL NOT NULL DEFAULT 0,minutes INTEGER NOT NULL DEFAULT 10,enabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS pilot_tray_login(claim BLOB PRIMARY KEY NOT NULL,status TEXT NOT NULL,updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_web_flow(state TEXT PRIMARY KEY,verifier TEXT NOT NULL,claim BLOB,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_web_sessions(hash BLOB PRIMARY KEY,discord TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_leases(agent TEXT PRIMARY KEY NOT NULL,attempt TEXT UNIQUE NOT NULL,phase TEXT NOT NULL,until_ms INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pilot_grant_requests(request_id TEXT PRIMARY KEY NOT NULL);
`

type pilotState struct {
	Agent    string `json:"agent"`
	Attempt  string `json:"attempt"`
	Deadline int64  `json:"deadline"`
	Status   string `json:"status"`
}

type pilotOffer struct {
	Agent   string  `json:"agent"`
	Minutes int     `json:"minutes"`
	Name    string  `json:"name"`
	Price   float64 `json:"price"`
}

func availablePilotOffers(tx *sql.Tx, renter string, now int64) ([]pilotOffer, error) {
	rows, err := tx.Query(`SELECT a.agent_id,CASE WHEN EXISTS(SELECT 1 FROM pilot_sessions used WHERE used.renter=g.renter AND used.agent=g.agent AND used.deadline>0) THEN 0 ELSE coalesce(g.minutes,0) END,coalesce(a.connect_addr,''),coalesce(a.connect_mode,''),coalesce(a.host_json,''),coalesce(nullif(p.name,''),a.hostname,a.agent_id),p.price
        FROM agents a JOIN pilot_pcs p ON p.agent=a.agent_id LEFT JOIN pilot_grants g ON g.renter=? AND g.agent=a.agent_id
        WHERE p.enabled=1 AND p.owner IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM pilot_leases l WHERE l.agent=a.agent_id)
        AND NOT EXISTS(SELECT 1 FROM pilot_sessions s WHERE s.agent=a.agent_id AND
            (s.deadline>? OR (s.deadline=0 AND s.wait_until>?)))
        ORDER BY a.agent_id`, renter, now, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	offers := []pilotOffer{}
	for rows.Next() {
		var offer pilotOffer
		var h clientHost
		var raw string
		if err := rows.Scan(&h.ID, &offer.Minutes, &h.Address, &h.Mode, &raw, &offer.Name, &offer.Price); err != nil {
			return nil, err
		}
		h.updatePilotReadiness(raw)
		if h.Ready {
			offer.Agent = h.ID
			offers = append(offers, offer)
		}
	}
	return offers, rows.Err()
}

func registerPilotRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/pilot/pair", requireTLS(pilotPair))
	mux.HandleFunc("GET /api/v1/pilot/session", requireTLS(pilotSession))
	mux.HandleFunc("POST /api/v1/pilot/session/{action}", requireTLS(pilotSession))
}

func pilotSession(w http.ResponseWriter, r *http.Request) {
	hash, ok := deviceHash(r)
	if !ok {
		http.Error(w, "unauthorized", 401)
		return
	}
	tx, err := db.BeginTx(r.Context(), nil)
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	defer tx.Rollback()
	var owner string
	err = tx.QueryRow("SELECT a.renter FROM pilot_logins l JOIN pilot_discord_accounts a USING(discord_id,renter) WHERE l.token_hash=? AND l.expires>unixepoch()", hash).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		http.Error(w, "unauthorized", 401)
		return
	}
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	var grant string
	var minutes int
	// Prefer the current session, then unused grants. Old clients can keep
	// using a single catalog entry. A PC-specific reserve selects that grant.
	now := time.Now().UnixMilli()
	target := r.URL.Query().Get("agent")
	action := r.PathValue("action")
	err = tx.QueryRow(`SELECT g.agent,g.minutes FROM pilot_grants g
        LEFT JOIN pilot_sessions s ON s.renter=g.renter AND s.agent=g.agent
        LEFT JOIN pilot_leases l ON l.attempt=s.attempt
        WHERE g.renter=? AND (?='' OR g.agent=? OR l.phase='committing' OR s.deadline>? OR (s.deadline=0 AND s.wait_until>?))
        ORDER BY CASE WHEN l.phase='committing' OR s.deadline>? OR (s.deadline=0 AND s.wait_until>?) THEN 0
                      WHEN s.deadline IS NULL OR s.deadline=0 THEN 1 ELSE 2 END,
                 CASE WHEN s.attempt=? THEN 0 ELSE 1 END,g.rowid LIMIT 1`, owner, target, target, now, now, now, now, r.URL.Query().Get("attempt")).Scan(&grant, &minutes)
	withCatalog := r.Method == "GET" && r.URL.Query().Get("catalog") == "1"
	if withCatalog && errors.Is(err, sql.ErrNoRows) {
		offers, e := availablePilotOffers(tx, owner, now)
		if e != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"status": "empty", "offers": offers})
		return
	}
	if errors.Is(err, sql.ErrNoRows) {
		http.Error(w, "no grant", 403)
		return
	}
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}

	var s pilotState
	var wait int64
	var duration int
	err = tx.QueryRow("SELECT agent,attempt,minutes,wait_until,deadline FROM pilot_sessions WHERE renter=? AND agent=?", owner, grant).Scan(&s.Agent, &s.Attempt, &duration, &wait, &s.Deadline)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		err = nil
		s = pilotState{Agent: grant, Status: "available"}
	case err != nil:
		http.Error(w, "database unavailable", 503)
		return
	case s.Agent != grant:
		http.Error(w, "grant changed", 403)
		return
	case s.Deadline > now:
		s.Status = "active"
	case s.Deadline > 0:
		s.Status = "expired"
	case wait > now:
		s.Status = "pending"
	default:
		s.Status = "available"
	}
	var lease pilotLease
	leaseErr := tx.QueryRow("SELECT attempt,phase,until_ms FROM pilot_leases WHERE agent=?", grant).Scan(&lease.Attempt, &lease.Phase, &lease.Until)
	if leaseErr != nil && !errors.Is(leaseErr, sql.ErrNoRows) {
		http.Error(w, "database unavailable", 503)
		return
	}
	if lease.Attempt != "" {
		if action != "" && (lease.Attempt != s.Attempt || lease.Phase == "cleanup" || lease.Phase == "dirty") {
			http.Error(w, "host awaiting cleanup", 409)
			return
		}
		if lease.Attempt == s.Attempt {
			if (lease.Phase == "arming" || lease.Phase == "armed") && now >= lease.Until {
				if action != "" {
					http.Error(w, "waiting deadline expired", 410)
					return
				}
				s.Status = "cleanup"
			} else {
				switch lease.Phase {
				case "arming":
					s.Status = "arming"
				case "committing":
					s.Status = "committing"
				case "cleanup", "dirty":
					if s.Status != "expired" {
						s.Status = "cleanup"
					}
				}
			}
		}
	}
	if target != "" && target != grant {
		http.Error(w, "another PC is reserved", 409)
		return
	}
	leaseChanged := false // phase lease vừa đổi → đẩy xuống agent sau khi commit
	switch action {
	case "":
	case "reserve":
		if s.Status == "expired" {
			http.Error(w, "trial expired", 410)
			return
		}
		if s.Status == "available" {
			h := clientHost{ID: grant}
			var raw string
			err = tx.QueryRow("SELECT coalesce(connect_addr,''),coalesce(connect_mode,''),coalesce(host_json,'') FROM agents WHERE agent_id=?", grant).Scan(&h.Address, &h.Mode, &raw)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				http.Error(w, "database unavailable", 503)
				return
			}
			h.updatePilotReadiness(raw)
			if !h.Ready {
				http.Error(w, "host no longer ready", 409)
				return
			}
			var enabled bool
			if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pilot_pcs WHERE agent=? AND owner IS NOT NULL AND enabled=1)", grant).Scan(&enabled); err != nil {
				http.Error(w, "database unavailable", 503)
				return
			}
			if !enabled {
				http.Error(w, "PC closed for rental", 409)
				return
			}
			var busy bool
			err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pilot_sessions WHERE agent=? AND renter<>? AND (deadline>? OR (deadline=0 AND wait_until>?)))", grant, owner, now, now).Scan(&busy)
			if err == nil && busy {
				http.Error(w, "host busy", 409)
				return
			}
			if err == nil {
				var id [16]byte
				if _, err = rand.Read(id[:]); err == nil {
					s.Attempt = hex.EncodeToString(id[:])
					s.Status = "arming"
					_, err = tx.Exec("INSERT OR REPLACE INTO pilot_sessions(renter,agent,attempt,minutes,wait_until) VALUES(?,?,?,?,?)", owner, grant, s.Attempt, minutes, now+120000)
					if err == nil {
						_, err = tx.Exec("INSERT INTO pilot_leases VALUES(?,?,?,?)", grant, s.Attempt, "arming", now+120000)
					}
					leaseChanged = true
				}
			}
		}
	case "cancel":
		if lease.Attempt == "" || lease.Attempt != r.URL.Query().Get("attempt") || lease.Attempt != s.Attempt || (lease.Phase != "armed" && lease.Phase != "arming") {
			http.Error(w, "stale attempt", 409)
			return
		}
		_, err = tx.Exec("UPDATE pilot_leases SET phase='cleanup' WHERE attempt=?", s.Attempt)
		s.Status = "cleanup"
	case "frame", "resume":
		if s.Status == "expired" {
			http.Error(w, "trial expired", 410)
			return
		}
		if s.Attempt == "" || s.Attempt != r.URL.Query().Get("attempt") {
			http.Error(w, "stale attempt", 409)
			return
		}
		if action == "resume" && s.Status == "arming" {
			break
		}
		if action == "frame" {
			if s.Status == "pending" && lease.Phase == "armed" {
				_, err = tx.Exec("UPDATE pilot_leases SET phase='committing',until_ms=? WHERE attempt=?", now+int64(duration)*60000, s.Attempt)
				s.Status = "committing"
				leaseChanged = true
			} else if s.Status != "committing" && s.Status != "active" {
				http.Error(w, "host has not armed the wait limit", 409)
				return
			}
		}

	default:
		http.NotFound(w, r)
		return
	}
	var response any = s
	if (action == "resume" || action == "reserve") && (s.Status == "active" || s.Status == "pending") {
		h := clientHost{ID: grant}
		var raw string
		if err = tx.QueryRow("SELECT coalesce(hostname,''),coalesce(connect_addr,''),coalesce(connect_mode,''),coalesce(host_json,'') FROM agents WHERE agent_id=?", grant).Scan(&h.Name, &h.Address, &h.Mode, &raw); err != nil {
			http.Error(w, "host unavailable", 503)
			return
		}
		h.updatePilotReadiness(raw)
		if !h.Ready {
			http.Error(w, "host offline", 409)
			return
		}
		response = struct {
			pilotState
			Host clientHost `json:"host"`
		}{s, h}
	}
	if withCatalog && err == nil {
		var offers []pilotOffer
		offers, err = availablePilotOffers(tx, owner, now)
		response = struct {
			pilotState
			Offers []pilotOffer `json:"offers"`
		}{s, offers}
	}
	if err != nil || tx.Commit() != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	// Chỉ đẩy sau khi commit: db chỉ có 1 connection, syncPilotLease đọc lại DB.
	if leaseChanged {
		notifyPilotLease(grant)
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}
