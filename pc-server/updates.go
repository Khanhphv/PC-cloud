package main

import (
	"crypto/ed25519"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"

	"pc-server/internal/proto"
)

const updateSchema = `
CREATE TABLE IF NOT EXISTS update_policy (
  component TEXT PRIMARY KEY, minimum TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_updates (
  agent_id TEXT PRIMARY KEY, id INTEGER NOT NULL, version TEXT NOT NULL,
  artifact TEXT NOT NULL, immediate INTEGER NOT NULL, required INTEGER NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
`

var (
	releaseCatalog   string
	releasePublicKey ed25519.PublicKey
	releaseVersion   = regexp.MustCompile(`^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$`)
)

type release struct {
	Version   string `json:"version"`
	URL       string `json:"url"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"`
}

type agentUpdate struct {
	release
	ID        int64 `json:"id"`
	Immediate bool  `json:"immediate"`
}

func compareRelease(a, b string) int {
	if a == b {
		return 0
	}
	if !releaseVersion.MatchString(a) {
		return -1
	}
	if !releaseVersion.MatchString(b) {
		return 1
	}
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := range x {
		left, _ := strconv.Atoi(x[i])
		right, _ := strconv.Atoi(y[i])
		if left != right {
			return left - right
		}
	}
	return 0
}

func readRelease(component string) (release, error) {
	if releaseCatalog == "" {
		return release{}, nil
	}
	f, err := os.Open(releaseCatalog)
	if err != nil {
		return release{}, err
	}
	defer f.Close()
	var catalog map[string]release
	if err := json.NewDecoder(io.LimitReader(f, 65536)).Decode(&catalog); err != nil {
		return release{}, err
	}
	entry, ok := catalog[component]
	if !ok {
		return release{}, nil
	}
	target, err := url.Parse(entry.URL)
	hash, hashErr := hex.DecodeString(entry.SHA256)
	message := strings.Join([]string{"pc-cloud-release-v1", component, "windows-x64", entry.Version, entry.URL, entry.SHA256, ""}, "\n")
	sig, sigErr := base64.StdEncoding.DecodeString(entry.Signature)
	if err != nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil ||
		strings.ContainsAny(entry.URL, "\r\n") || hashErr != nil || len(hash) != 32 ||
		sigErr != nil || len(sig) != 64 || !releaseVersion.MatchString(entry.Version) ||
		entry.SHA256 != strings.ToLower(entry.SHA256) ||
		len(releasePublicKey) != ed25519.PublicKeySize || !ed25519.Verify(releasePublicKey, []byte(message), sig) {
		return release{}, errors.New("bản phát hành không hợp lệ")
	}
	return entry, nil
}

func minimumVersion(component string) (minimum string, err error) {
	err = db.QueryRow("SELECT minimum FROM update_policy WHERE component=?", component).Scan(&minimum)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

func versionGate(next http.HandlerFunc, checkAgent bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		minimum, err := minimumVersion("client")
		if err == nil && minimum != "" && compareRelease(r.Header.Get("X-PC-Cloud-Version"), minimum) < 0 {
			updateResponse(w, http.StatusUpgradeRequired, map[string]string{"error": "client_update_required", "minimum": minimum})
			return
		}
		if err == nil && checkAgent {
			id := r.PathValue("id")
			var status string
			err = db.QueryRow("SELECT status FROM agent_updates WHERE agent_id=?", id).Scan(&status)
			if errors.Is(err, sql.ErrNoRows) {
				err = nil
			}
			if err == nil && status == "installing" {
				updateResponse(w, http.StatusServiceUnavailable, map[string]string{"error": "agent_updating"})
				return
			}
			if err == nil {
				minimum, err = minimumVersion("agent")
			}
			if err == nil && minimum != "" {
				var version sql.NullString
				err = db.QueryRow("SELECT version FROM agents WHERE agent_id=?", id).Scan(&version)
				if errors.Is(err, sql.ErrNoRows) {
					err = nil // Handler hiện tại sẽ trả 404.
				} else if err == nil && compareRelease(version.String, minimum) < 0 {
					updateResponse(w, http.StatusServiceUnavailable, map[string]string{"error": "agent_update_required", "minimum": minimum})
					return
				}
			}
		}
		if err != nil {
			http.Error(w, "không đọc được chính sách cập nhật", http.StatusServiceUnavailable)
			return
		}
		next(w, r)
	}
}

func updateResponse(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func updateStatus(w http.ResponseWriter, r *http.Request) {
	component := r.PathValue("component")
	if component != "client" && component != "agent" {
		http.NotFound(w, r)
		return
	}
	minimum, err := minimumVersion(component)
	entry, releaseErr := readRelease(component)
	if err != nil {
		http.Error(w, "không đọc được chính sách cập nhật", http.StatusServiceUnavailable)
		return
	}
	if releaseErr != nil {
		log.Printf("không đọc được bản phát hành %s: %v", component, releaseErr)
	}
	updateResponse(w, http.StatusOK, struct {
		release
		Minimum      string `json:"minimum"`
		CatalogError bool   `json:"catalog_error,omitempty"`
	}{entry, minimum, releaseErr != nil})
}

func updateAdmin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if apiToken == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+apiToken)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		next(w, r)
	}
}

func setUpdatePolicy(w http.ResponseWriter, r *http.Request) {
	component := r.PathValue("component")
	var req struct {
		Minimum string `json:"minimum"`
	}
	if (component != "client" && component != "agent") ||
		json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil {
		http.Error(w, "chính sách không hợp lệ", http.StatusBadRequest)
		return
	}
	if req.Minimum != "" {
		entry, err := readRelease(component)
		if err != nil || !releaseVersion.MatchString(req.Minimum) || compareRelease(entry.Version, req.Minimum) < 0 {
			http.Error(w, "chưa có gói cài đáp ứng phiên bản tối thiểu", http.StatusBadRequest)
			return
		}
	}
	if err := saveUpdatePolicy(component, req.Minimum); err != nil {
		http.Error(w, "không lưu được chính sách", http.StatusInternalServerError)
		return
	}
	if component == "agent" && req.Minimum != "" {
		queueRequiredAgents(req.Minimum)
	}
	w.WriteHeader(http.StatusNoContent)
}

func saveUpdatePolicy(component, minimum string) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if component == "agent" {
		// Dừng yêu cầu tự động chưa bắt đầu nếu quản trị viên đổi ngưỡng.
		if _, err := tx.Exec(`UPDATE agent_updates SET status='cancelled',detail=''
			WHERE required=1 AND status IN ('queued','waiting')
			AND COALESCE((SELECT minimum FROM update_policy WHERE component='agent'),'')<>?`, minimum); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`INSERT INTO update_policy(component,minimum) VALUES(?,?)
		ON CONFLICT(component) DO UPDATE SET minimum=excluded.minimum`, component, minimum); err != nil {
		return err
	}
	return tx.Commit()
}

func queueRequiredAgents(minimum string) {
	rows, err := db.Query("SELECT agent_id, COALESCE(version,'') FROM agents")
	if err != nil {
		log.Printf("đọc bản agent để cập nhật: %v", err)
		return
	}
	var pending []string
	for rows.Next() {
		var id, version string
		if rows.Scan(&id, &version) == nil && compareRelease(version, minimum) < 0 {
			pending = append(pending, id)
		}
	}
	_ = rows.Close()
	for _, id := range pending {
		queueRequiredAgent(id)
		if conn := onlineConn(id); conn != nil {
			sendAgentUpdate(id, conn)
		}
	}
}

func queueRequiredAgent(id string) {
	minimum, err := minimumVersion("agent")
	if err != nil || minimum == "" {
		return
	}
	var current sql.NullString
	if db.QueryRow("SELECT version FROM agents WHERE agent_id=?", id).Scan(&current) != nil ||
		compareRelease(current.String, minimum) >= 0 {
		return
	}
	entry, err := readRelease("agent")
	if err != nil || compareRelease(entry.Version, minimum) < 0 {
		return
	}
	artifact, _ := json.Marshal(entry)
	_, err = db.Exec(`INSERT INTO agent_updates(agent_id,id,version,artifact,immediate,required,status)
		SELECT ?,1,?,?,0,1,'queued' FROM update_policy WHERE component='agent' AND minimum=?
		ON CONFLICT(agent_id) DO UPDATE
		SET id=id+1,version=excluded.version,artifact=excluded.artifact,immediate=0,required=1,status='queued',detail=''
		WHERE (agent_updates.version<>excluded.version OR agent_updates.status='cancelled')
		AND agent_updates.status<>'installing'
		AND (agent_updates.required=1 OR agent_updates.status IN ('cancelled','failed','installed'))`, id, entry.Version, string(artifact), minimum)
	if err != nil {
		log.Printf("[%s] xếp hàng cập nhật bắt buộc: %v", id, err)
	}
}

func queueAgentUpdate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Immediate bool `json:"immediate"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil {
		http.Error(w, "yêu cầu không hợp lệ", http.StatusBadRequest)
		return
	}
	id := r.PathValue("id")
	var current sql.NullString
	if err := db.QueryRow("SELECT version FROM agents WHERE agent_id=?", id).Scan(&current); err != nil {
		http.Error(w, "không đọc được phiên bản máy", http.StatusNotFound)
		return
	}
	entry, err := readRelease("agent")
	if err != nil || entry.Version == "" || compareRelease(entry.Version, current.String) <= 0 {
		http.Error(w, "không có bản agent mới", http.StatusConflict)
		return
	}
	artifact, _ := json.Marshal(entry)
	result, err := db.Exec(`INSERT INTO agent_updates(agent_id,id,version,artifact,immediate,required,status)
		VALUES(?,1,?,?,?,0,'queued') ON CONFLICT(agent_id) DO UPDATE SET
		id=id+1, version=excluded.version, artifact=excluded.artifact, immediate=excluded.immediate, required=0, status='queued', detail=''
		WHERE agent_updates.status<>'installing'`, id, entry.Version, string(artifact), req.Immediate)
	if err != nil {
		http.Error(w, "không lưu được yêu cầu", http.StatusInternalServerError)
		return
	}
	if changed, _ := result.RowsAffected(); changed == 0 {
		http.Error(w, "agent đang cài bản cập nhật", http.StatusConflict)
		return
	}
	if conn := onlineConn(id); conn != nil {
		sendAgentUpdate(id, conn)
	}
	w.WriteHeader(http.StatusAccepted)
}

func sendAgentUpdate(id string, conn *agentConn) {
	var job agentUpdate
	var artifact string
	err := db.QueryRow(`SELECT id,artifact,immediate FROM agent_updates
		WHERE agent_id=? AND status IN ('queued','waiting','installing')`, id).Scan(&job.ID, &artifact, &job.Immediate)
	if err != nil || json.Unmarshal([]byte(artifact), &job.release) != nil {
		return
	}
	data, _ := json.Marshal(job)
	if err := conn.send(proto.Command{Type: "agent.update", Data: data}); err != nil {
		log.Printf("[%s] gửi lệnh cập nhật: %v", id, err)
	}
}

func acknowledgeAgentVersion(id, version string, conn *agentConn) {
	var jobID int64
	var target, status string
	err := db.QueryRow("SELECT id,version,status FROM agent_updates WHERE agent_id=?", id).Scan(&jobID, &target, &status)
	if err == nil && version == target && status != "failed" && status != "cancelled" {
		data, _ := json.Marshal(map[string]any{"id": jobID, "version": version})
		if conn.send(proto.Command{Type: "agent.update-confirmed", Data: data}) == nil {
			_, _ = db.Exec("UPDATE agent_updates SET status='installed',detail='' WHERE agent_id=? AND id=? AND status<>'failed'", id, jobID)
		}
	}
	queueRequiredAgent(id)
	sendAgentUpdate(id, conn)
}

func saveAgentUpdate(id string, data []byte, conn *agentConn) error {
	var result struct {
		ID     int64  `json:"id"`
		Status string `json:"status"`
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return err
	}
	switch result.Status {
	case "waiting", "installing", "failed":
	default:
		return errors.New("trạng thái cập nhật không hợp lệ")
	}
	if len(result.Detail) > 1000 {
		result.Detail = result.Detail[:1000]
	}
	query := `UPDATE agent_updates SET status=?,detail=? WHERE agent_id=? AND id=?
		AND (status IN ('queued','waiting','installing') OR (status='installed' AND ?='failed'))`
	reply, err := db.Exec(query, result.Status, result.Detail, id, result.ID, result.Status)
	if err != nil || result.Status != "installing" {
		return err
	}
	if changed, err := reply.RowsAffected(); err != nil || changed == 0 {
		return err
	}
	data, _ = json.Marshal(map[string]int64{"id": result.ID})
	return conn.send(proto.Command{Type: "agent.update-approved", Data: data})
}
