package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

var deviceIDPattern = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

// Caddy overwrites this internal header on its TLS-only virtual host.
func fromTLSProxy(r *http.Request) bool {
	secret := os.Getenv("PC_CLOUD_PROXY_SECRET")
	return secret != "" && subtle.ConstantTimeCompare([]byte(secret), []byte(r.Header.Get("X-PC-Cloud-Proxy"))) == 1
}

func requireTLS(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.TLS == nil && !fromTLSProxy(r) {
			http.Error(w, "HTTPS required", 403)
			return
		}
		next(w, r)
	}
}

type enrollmentLimits struct {
	sync.Mutex
	minute int64
	counts map[string]int
}

func (l *enrollmentLimits) allow(ip string, now time.Time) bool {
	l.Lock()
	defer l.Unlock()
	minute := now.Unix() / 60
	if l.counts == nil || l.minute != minute {
		l.minute = minute
		l.counts = make(map[string]int)
	}
	if l.counts[ip] >= 30 || (l.counts[ip] == 0 && len(l.counts) >= 4096) {
		return false
	}
	l.counts[ip]++
	return true
}

var enrollLimits enrollmentLimits

func deviceHash(r *http.Request) ([]byte, bool) {
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(raw) != 64 {
		return nil, false
	}
	token, err := hex.DecodeString(raw)
	if err != nil {
		return nil, false
	}
	h := sha256.Sum256(token)
	return h[:], true
}

func enrollDevice(w http.ResponseWriter, r *http.Request) {
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if fromTLSProxy(r) {
		ip = r.Header.Get("X-PC-Cloud-Peer")
	}
	if !enrollLimits.allow(ip, time.Now()) {
		log.Printf("enroll: %s bị giới hạn tốc độ (>30 lần/phút)", ip)
		w.Header().Set("Retry-After", "60")
		http.Error(w, "retry later", 429)
		return
	}
	var body struct {
		ID   string `json:"client_id"`
		Name string `json:"name"`
	}
	hash, ok := deviceHash(r)
	if !ok || json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body) != nil || !deviceIDPattern.MatchString(body.ID) || len(body.Name) > 255 {
		log.Printf("enroll: %s gửi request không hợp lệ (token/client_id/name sai định dạng)", ip)
		http.Error(w, "invalid enrollment", 400)
		return
	}
	result, err := db.ExecContext(r.Context(), `INSERT INTO clients(client_id,name,token_hash,created_at,last_seen)
 VALUES(?,?,?,unixepoch(),unixepoch())
 ON CONFLICT(client_id) DO UPDATE SET last_seen=excluded.last_seen
 WHERE clients.token_hash=excluded.token_hash AND clients.revoked_at IS NULL
 ON CONFLICT(token_hash) DO NOTHING`, body.ID, body.Name, hash)
	if err != nil {
		log.Printf("enroll: client_id=%s lỗi database: %v", body.ID, err)
		http.Error(w, "database unavailable", 503)
		return
	}
	n, err := result.RowsAffected()
	if err != nil || n != 1 {
		log.Printf("enroll: client_id=%s bị từ chối (đã tồn tại với token khác, hoặc bị revoke)", body.ID)
		http.Error(w, "enrollment denied", 403)
		return
	}
	log.Printf("enroll: client_id=%s name=%q đăng ký thành công", body.ID, body.Name)
	w.WriteHeader(http.StatusNoContent)
}

func authenticatedDevice(w http.ResponseWriter, r *http.Request) string {
	hash, ok := deviceHash(r)
	if ok {
		var id string
		err := db.QueryRowContext(r.Context(), "SELECT client_id FROM clients WHERE token_hash=? AND revoked_at IS NULL", hash).Scan(&id)
		if err == nil {
			return id
		}
		if err != sql.ErrNoRows {
			http.Error(w, "database unavailable", 503)
			return ""
		}
	}
	http.Error(w, "unauthorized", 401)
	return ""
}
