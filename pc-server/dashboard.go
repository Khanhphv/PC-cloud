package main

import (
	"bytes"
	"crypto/subtle"
	_ "embed"
	"html/template"
	"net/http"
)

//go:embed dashboard.html
var dashboardSource string

var dashboardView = template.Must(template.New("devices").Parse(dashboardSource))

type dashboardHost struct {
	ID, Name, Stage, Mode, Address, LastSeen string
	Online bool
}

func deviceDashboard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !dashboardLogin(w,r){return}
	rows, err := db.QueryContext(r.Context(), `SELECT agent_id, COALESCE(NULLIF(hostname,''),agent_id),
		COALESCE(json_extract(host_json,'$.stage'),''), COALESCE(connect_mode,''),
		COALESCE(connect_addr,''), COALESCE(last_seen,0) FROM agents ORDER BY last_seen DESC, agent_id`)
	if err != nil {
		http.Error(w, "Không đọc được danh sách host", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	var hosts []dashboardHost
	for rows.Next() {
		var h dashboardHost
		var last int64
		if err := rows.Scan(&h.ID, &h.Name, &h.Stage, &h.Mode, &h.Address, &last); err != nil {
			http.Error(w, "Không đọc được thông tin host", http.StatusInternalServerError)
			return
		}
		h.Online = onlineConn(h.ID) != nil
		h.LastSeen = fmtTS(last)
		hosts = append(hosts, h)
	}
	var page bytes.Buffer
	if rows.Err() != nil || dashboardView.Execute(&page, hosts) != nil {
		http.Error(w, "Không tải được dashboard", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	_, _ = page.WriteTo(w)
}

func dashboardLogin(w http.ResponseWriter,r *http.Request) bool {
user, password, ok := r.BasicAuth()
	if !ok || apiToken == "" || user != "admin" || subtle.ConstantTimeCompare([]byte(apiToken), []byte(password)) != 1 {
		w.Header().Set("WWW-Authenticate", `Basic realm="PC Cloud", charset="UTF-8"`)
		http.Error(w, "Cần đăng nhập quản trị", http.StatusUnauthorized)
		return false
	}
 return true
}
