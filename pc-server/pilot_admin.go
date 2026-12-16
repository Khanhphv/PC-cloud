package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	_ "embed"
	"errors"
	"html/template"
	"net/http"
	"strconv"
	"strings"
)

// The original pilot allowed one grant per renter. Preserve all existing
// attempts and deadlines while widening the key to include the PC.
func migratePilotGrants(database *sql.DB) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var pk int
	if err = tx.QueryRow("SELECT pk FROM pragma_table_info('pilot_grants') WHERE name='agent'").Scan(&pk); err != nil {
		return err
	}
	if pk == 0 {
		_, err = tx.Exec(`ALTER TABLE pilot_grants RENAME TO pilot_grants_old;
 ALTER TABLE pilot_sessions RENAME TO pilot_sessions_old;` + pilotSchema + `
 INSERT INTO pilot_grants SELECT * FROM pilot_grants_old;
 INSERT INTO pilot_sessions SELECT * FROM pilot_sessions_old;
 DROP TABLE pilot_grants_old;DROP TABLE pilot_sessions_old;`)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

//go:embed pilot_admin.html
var pilotAdminHTML string
var pilotAdminView = template.Must(template.New("pilot").Parse(pilotAdminHTML))

func registerPilotAdmin(mux *http.ServeMux) {
	handler := requireTLS(http.NewCrossOriginProtection().Handler(http.HandlerFunc(pilotAdmin)).ServeHTTP)
	mux.HandleFunc("GET /admin/pilot", handler)
	mux.HandleFunc("POST /admin/pilot", handler)
}

type pilotOption struct{ ID, Label string }

func pilotOptions(ctx context.Context, query string) ([]pilotOption, error) {
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var options []pilotOption
	for rows.Next() {
		var o pilotOption
		if err := rows.Scan(&o.ID, &o.Label); err != nil {
			return nil, err
		}
		options = append(options, o)
	}
	return options, rows.Err()
}

func pilotAdmin(w http.ResponseWriter, r *http.Request) {
	if !adminDiscord(webIdentity(r)) && !dashboardLogin(w, r) {
		return
	}
	if r.Method == "POST" {
		pilotAdminSave(w, r)
		return
	}
	ctx := r.Context()
	accounts, err := pilotOptions(ctx, "SELECT discord_id,discord_id FROM pilot_discord_accounts ORDER BY discord_id")
	var hosts, grants, legacy []pilotOption
	if err == nil {
		hosts, err = pilotOptions(ctx, "SELECT agent_id,coalesce(nullif(hostname,''),agent_id) FROM agents ORDER BY hostname,agent_id")
	}
	if err == nil {
		grants, err = pilotOptions(ctx, `SELECT a.discord_id,g.agent || ' · ' || g.minutes || ' phút' FROM pilot_grants g JOIN pilot_discord_accounts a USING(renter) ORDER BY a.discord_id,g.agent`)
	}
	if err == nil {
		legacy, err = pilotOptions(ctx, `SELECT DISTINCT g.renter,g.renter FROM pilot_grants g LEFT JOIN pilot_discord_accounts a USING(renter) WHERE a.renter IS NULL`)
	}
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	var out bytes.Buffer
	err = pilotAdminView.Execute(&out, map[string]any{"Accounts": accounts, "Hosts": hosts, "Grants": grants, "Legacy": legacy, "Request": rand.Text()})
	if err != nil {
		http.Error(w, "template unavailable", 500)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
	out.WriteTo(w)
}

func pilotAdminSave(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "Biểu mẫu không hợp lệ", 400)
		return
	}
	id := strings.TrimSpace(r.PostForm.Get("discord"))
	n, err := strconv.ParseUint(id, 10, 64)
	if err != nil || n == 0 || strconv.FormatUint(n, 10) != id {
		http.Error(w, "Discord user ID không hợp lệ", 400)
		return
	}
	tx, err := db.BeginTx(r.Context(), nil)
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	defer tx.Rollback()
	action := r.PostForm.Get("action")
	if action == "invite" && r.PostForm.Get("role") == "owner" {
		action = "owner"
	}
	switch action {
	case "owner":
		_, err = tx.Exec("INSERT INTO pilot_owners VALUES(?) ON CONFLICT DO NOTHING", id)
	case "revoke":
		_, err = tx.Exec("UPDATE pilot_leases SET phase='cleanup' WHERE phase!='dirty' AND attempt IN (SELECT s.attempt FROM pilot_sessions s JOIN pilot_discord_accounts a USING(renter) WHERE a.discord_id=?)", id)
		if err == nil {
			_, err = tx.Exec("DELETE FROM pilot_logins WHERE discord_id=?", id)
		}
		if err == nil {
			_, err = tx.Exec("DELETE FROM pilot_discord_accounts WHERE discord_id=?", id)
		}
	case "invite":
		renter := r.PostForm.Get("legacy")
		if renter == "" {
			renter = rand.Text()
		} else {
			var exists bool
			err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pilot_grants WHERE renter=?)", renter).Scan(&exists)
			if err == nil && !exists {
				http.Error(w, "Người thuê cũ không tồn tại", 400)
				return
			}
		}
		if err == nil {
			_, err = tx.Exec("INSERT INTO pilot_discord_accounts(discord_id,renter) VALUES(?,?) ON CONFLICT DO NOTHING", id, renter)
			if err == nil && r.PostForm.Get("legacy") != "" {
				var linked string
				err = tx.QueryRow("SELECT renter FROM pilot_discord_accounts WHERE discord_id=?", id).Scan(&linked)
				if errors.Is(err, sql.ErrNoRows) || err == nil && linked != renter {
					http.Error(w, "Tài khoản đã liên kết khác", 409)
					return
				}
			}
		}
	case "grant":
		agent := r.PostForm.Get("agent")
		req := r.PostForm.Get("request")
		var minutes int
		var e error
		if r.PostForm.Get("minutes") == "" {
			e = tx.QueryRow("SELECT minutes FROM pilot_pcs WHERE agent=?", agent).Scan(&minutes)
		} else {
			minutes, e = strconv.Atoi(r.PostForm.Get("minutes"))
		}
		if e != nil || minutes < 1 || minutes > 1440 || agent == "" || len(req) < 16 || len(req) > 80 {
			http.Error(w, "PC hoặc thời lượng không hợp lệ", 400)
			return
		}
		var renter string
		err = tx.QueryRow("SELECT renter FROM pilot_discord_accounts,agents WHERE discord_id=? AND agent_id=?", id, agent).Scan(&renter)
		if errors.Is(err, sql.ErrNoRows) {
			http.Error(w, "Cần người thuê đã mời và PC đã đăng ký", 400)
			return
		}
		if err == nil {
			err = issuePilotGrant(tx, req, renter, agent, minutes)
			if errors.Is(err, errExistingTrial) {
				http.Error(w, "PC đã có lượt chưa dùng hoặc phiên đang chạy cho người thuê này", 409)
				return
			}
		}
	default:
		http.Error(w, "Thao tác không hợp lệ", 400)
		return
	}
	if err != nil || tx.Commit() != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	http.Redirect(w, r, "/admin/pilot", http.StatusSeeOther)
}

var errExistingTrial = errors.New("existing trial")

func issuePilotGrant(tx *sql.Tx, request, renter, agent string, minutes int) error {
	result, err := tx.Exec("INSERT INTO pilot_grant_requests VALUES(?) ON CONFLICT DO NOTHING", request)
	if err != nil {
		return err
	}
	added, err := result.RowsAffected()
	if err != nil || added == 0 {
		return err
	}

	// Replace only a consumed, expired trial. Its attempt can no longer resume.
	var existing bool
	err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pilot_grants g LEFT JOIN pilot_sessions s USING(renter,agent)
        WHERE g.renter=? AND g.agent=? AND (s.deadline IS NULL OR s.deadline=0 OR s.deadline>unixepoch('subsec')*1000))`, renter, agent).Scan(&existing)
	if err != nil {
		return err
	}
	if existing {
		return errExistingTrial
	}
	if _, err = tx.Exec("DELETE FROM pilot_sessions WHERE renter=? AND agent=?", renter, agent); err != nil {
		return err
	}
	_, err = tx.Exec("INSERT INTO pilot_grants VALUES(?,?,?) ON CONFLICT(renter,agent) DO UPDATE SET minutes=excluded.minutes", renter, agent, minutes)
	return err
}
