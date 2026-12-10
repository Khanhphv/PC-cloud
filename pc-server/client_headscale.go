package main

import (
	"bytes"
	"encoding/json"
	"io"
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

func (h *headscaleClientEnrollment) issueKey(w http.ResponseWriter, r *http.Request) {
	if h.apiKey == "" || h.userID == 0 {
		http.Error(w, "Headscale enrollment unavailable", http.StatusServiceUnavailable)
		return
	}
	var tailscale bool
	if err := db.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM agents
 WHERE agent_id=? AND connect_mode='tailscale')`, r.PathValue("id")).Scan(&tailscale); err != nil {
		http.Error(w, "database unavailable", http.StatusServiceUnavailable)
		return
	}
	if !tailscale {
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
		http.Error(w, "cannot encode Headscale request", http.StatusInternalServerError)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, h.server+"/api/v1/preauthkey", bytes.NewReader(body))
	if err != nil {
		http.Error(w, "invalid Headscale configuration", http.StatusServiceUnavailable)
		return
	}
	req.Header.Set("Authorization", "Bearer "+h.apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := h.httpClient.Do(req)
	if err != nil {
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
		http.Error(w, "Headscale key request failed", http.StatusBadGateway)
		return
	}
	updateResponse(w, http.StatusOK, map[string]string{"login_server": h.server, "auth_key": result.PreAuthKey.Key})
}

func validHeadscaleOrigin(server string) bool {
	u, err := url.Parse(server)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil &&
		!u.ForceQuery && u.RawQuery == "" && !strings.Contains(server, "#") && (u.EscapedPath() == "" || u.EscapedPath() == "/")
}
