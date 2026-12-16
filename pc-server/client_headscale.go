package main

import (
	"bytes"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type headscaleClientEnrollment struct {
	server     string
	apiKey     string
	userID     uint64
	httpClient *http.Client
}

func (h *headscaleClientEnrollment) handler() http.HandlerFunc {
	return authorizedHost(versionGate(h.issueKey, false))
}

// A renter can enroll the client only for a currently authorized pilot PC.
func (h *headscaleClientEnrollment) pilotHandler() http.HandlerFunc {
	return requireTLS(versionGate(func(w http.ResponseWriter, r *http.Request) {
		hash, ok := deviceHash(r)
		if !ok {
			http.Error(w, "unauthorized", 401)
			return
		}
		var allowed bool
		err := db.QueryRowContext(r.Context(), `SELECT EXISTS(
    SELECT 1 FROM pilot_leases l JOIN pilot_sessions s USING(agent,attempt)
    JOIN pilot_grants g USING(renter,agent)
    JOIN pilot_logins t USING(renter)
    JOIN pilot_discord_accounts a USING(renter,discord_id)
    WHERE t.token_hash=? AND t.expires>unixepoch() AND l.agent=? AND l.attempt=?
      AND l.phase IN ('armed','running') AND l.until_ms>unixepoch('subsec')*1000)`,
			hash, r.PathValue("id"), r.URL.Query().Get("attempt")).Scan(&allowed)
		if err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		if !allowed {
			http.Error(w, "access denied", 403)
			return
		}
		h.issueKey(w, r)
	}, false))
}

func (h *headscaleClientEnrollment) issueKey(w http.ResponseWriter, r *http.Request) {
	agentID := r.PathValue("id")
	if h.apiKey == "" || h.userID == 0 {
		log.Printf("[%s] headscale-key: chưa cấu hình HEADSCALE_CLIENT_API_KEY/USER_ID trên pc-server", agentID)
		http.Error(w, "Headscale enrollment unavailable", http.StatusServiceUnavailable)
		return
	}
	var tailscale bool
	if err := db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM agents
 WHERE agent_id=? AND connect_mode='tailscale')`, agentID).Scan(&tailscale); err != nil {
		log.Printf("[%s] headscale-key: lỗi database: %v", agentID, err)
		http.Error(w, "database unavailable", http.StatusServiceUnavailable)
		return
	}
	if !tailscale {
		log.Printf("[%s] headscale-key: host không ở connect_mode=tailscale", agentID)
		http.Error(w, "host does not use Tailscale", http.StatusConflict)
		return
	}

	body, err := json.Marshal(struct {
		User       string    `json:"user"`
		Reusable   bool      `json:"reusable"`
		Expiration time.Time `json:"expiration"`
	}{
		User:       strconv.FormatUint(h.userID, 10),
		Expiration: time.Now().UTC().Add(5 * time.Minute),
	})
	if err != nil {
		log.Printf("[%s] headscale-key: không encode được request: %v", agentID, err)
		http.Error(w, "cannot encode Headscale request", http.StatusInternalServerError)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, h.server+"/api/v1/preauthkey", bytes.NewReader(body))
	if err != nil {
		log.Printf("[%s] headscale-key: HEADSCALE_CLIENT_* cấu hình không hợp lệ: %v", agentID, err)
		http.Error(w, "invalid Headscale configuration", http.StatusServiceUnavailable)
		return
	}
	req.Header.Set("Authorization", "Bearer "+h.apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := h.httpClient.Do(req)
	if err != nil {
		log.Printf("[%s] headscale-key: không gọi được %s: %v", agentID, h.server, err)
		http.Error(w, "Headscale key request failed", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	var result struct {
		PreAuthKey struct {
			Key      string
			Reusable bool
		}
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 16<<10)).Decode(&result) != nil ||
		result.PreAuthKey.Key == "" || result.PreAuthKey.Reusable {
		log.Printf("[%s] headscale-key: Headscale trả lời bất thường (status=%d)", agentID, resp.StatusCode)
		http.Error(w, "Headscale key request failed", http.StatusBadGateway)
		return
	}
	log.Printf("[%s] headscale-key: cấp preauth key thành công", agentID)
	updateResponse(w, http.StatusOK, map[string]string{"login_server": h.server, "auth_key": result.PreAuthKey.Key})
}

func validHeadscaleOrigin(server string) bool {
	u, err := url.Parse(server)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil &&
		!u.ForceQuery && u.RawQuery == "" && !strings.Contains(server, "#") && (u.EscapedPath() == "" || u.EscapedPath() == "/")
}
