package main

import (
	_ "embed"
	"net/http"
)

//go:embed update_admin.html
var adminHTML []byte

//go:embed update_admin.js
var adminJS []byte

func updatePage(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(adminHTML)
}

func updatePageScript(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(adminJS)
}

func listAgentUpdates(w http.ResponseWriter, _ *http.Request) {
	rows, err := db.Query(`SELECT a.agent_id, COALESCE(a.hostname,''), COALESCE(a.version,''),
		COALESCE(json_extract(a.hello_json,'$.can_update'),0), COALESCE(u.version,''),
		COALESCE(u.status,''), COALESCE(u.detail,'')
		FROM agents a LEFT JOIN agent_updates u ON a.agent_id=u.agent_id ORDER BY a.hostname`)
	if err != nil {
		http.Error(w, "không đọc được danh sách agent", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	type agent struct {
		ID        string `json:"id"`
		Hostname  string `json:"hostname"`
		Version   string `json:"version"`
		CanUpdate bool   `json:"can_update"`
		Online    bool   `json:"online"`
		Target    string `json:"target"`
		Status    string `json:"status"`
		Detail    string `json:"detail"`
	}
	result := []agent{}
	for rows.Next() {
		var item agent
		if err := rows.Scan(&item.ID, &item.Hostname, &item.Version, &item.CanUpdate, &item.Target, &item.Status, &item.Detail); err != nil {
			http.Error(w, "không đọc được trạng thái agent", http.StatusInternalServerError)
			return
		}
		item.Online = onlineConn(item.ID) != nil
		result = append(result, item)
	}
	if rows.Err() != nil {
		http.Error(w, "không đọc được trạng thái agent", http.StatusInternalServerError)
		return
	}
	updateResponse(w, http.StatusOK, result)
}
