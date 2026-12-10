package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
)

// Reserve before writing to the socket. A retry can only observe the recorded outcome.
func reserveAttempt(ctx context.Context, client, host, attempt string) (bool, int, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return false, 503, err
	}
	defer tx.Rollback()
	var previous, owner, agent string
	err = tx.QueryRowContext(ctx, "SELECT client_id,agent_id,status FROM pair_attempts WHERE attempt_id=?", attempt).Scan(&owner, &agent, &previous)
	if err == nil {
		if owner != client || agent != host {
			return false, 409, nil
		}
		switch previous {
		case "accepted":
			return false, 204, nil
		case "relaying":
			return false, 202, nil
		default:
			return false, 409, nil
		}
	}
	if err != sql.ErrNoRows {
		return false, 503, err
	}
	var busy, limited bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM pair_attempts WHERE agent_id=? AND created_at>=unixepoch()-60 AND status IN ('relaying','unknown','accepted') AND moonlight_result IS NULL),
 (SELECT count(*) FROM pair_attempts WHERE client_id=? AND created_at>=unixepoch()-60)>=5`, host, client).Scan(&busy, &limited)
	if err != nil {
		return false, 503, err
	}
	if busy {
		log.Printf("[%s] pair attempt: client=%s bị chặn — host đang có attempt khác chưa có kết quả trong 60s qua", host, client)
		return false, 409, nil
	}
	if limited {
		log.Printf("[%s] pair attempt: client=%s bị giới hạn tốc độ (>=5 attempt/60s)", host, client)
		return false, 429, nil
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO pair_attempts(attempt_id,client_id,agent_id,created_at,updated_at,status)
 SELECT ?,c.client_id,a.agent_id,unixepoch(),unixepoch(),'relaying'`+grantedHostRows+` AND a.agent_id=?`,
		attempt, client, autoGrantHosts(), host)
	if err != nil {
		return false, 503, err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return false, 503, err
	}
	if n != 1 {
		return false, 403, nil
	}
	return true, 200, tx.Commit()
}

func moonlightResult(w http.ResponseWriter, r *http.Request) {
	client := authenticatedDevice(w, r)
	if client == "" {
		return
	}
	var result struct{ Result string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 256)).Decode(&result) != nil || (result.Result != "paired" && result.Result != "failed") {
		http.Error(w, "invalid result", 400)
		return
	}
	row, err := db.ExecContext(r.Context(), `UPDATE pair_attempts SET moonlight_result=?,updated_at=unixepoch() WHERE client_id=? AND attempt_id=? AND (moonlight_result IS NULL OR moonlight_result=?)`, result.Result, client, r.PathValue("attempt"), result.Result)
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	n, err := row.RowsAffected()
	if err != nil || n == 0 {
		log.Printf("pair attempt: client=%s báo kết quả '%s' cho attempt=%s không khớp attempt nào", client, result.Result, r.PathValue("attempt"))
		http.Error(w, "attempt unavailable", 404)
		return
	}
	log.Printf("pair attempt: client=%s báo kết quả Moonlight pairing = '%s' (attempt=%s)", client, result.Result, r.PathValue("attempt"))
	w.WriteHeader(204)
}
