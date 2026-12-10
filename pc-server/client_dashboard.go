package main

import (
	"html/template"
	"net/http"
)

var clientsView = template.Must(template.New("clients").Parse(`<!doctype html><html lang="vi"><meta charset="utf-8"><title>Quyền client · PC Cloud</title><main><a href="/admin/logs">Log</a> <a href="/admin/devices">Thiết bị host</a><h1>Quyền ghép nối</h1>
{{range .Clients}}<section><h2>{{.Name}}</h2><p>{{.ID}}</p>{{if .Revoked}}Thiết bị đã thu hồi{{else}}{{$client:=.}}<ul>{{range $.Hosts}}<li><form method="post"><input type="hidden" name="client" value="{{$client.ID}}"><input type="hidden" name="host" value="{{.ID}}">{{.Name}} ({{.ID}}) {{if index $client.Access .ID}}<button name="action" value="revoke">Thu hồi quyền</button>{{else}}<button name="action" value="grant">Cấp quyền</button>{{end}}</form></li>{{else}}<li>Chưa có host</li>{{end}}</ul>{{end}}</section>{{else}}<p>Chưa có client đăng ký.</p>{{end}}<h2>Lượt ghép nối gần nhất</h2><table><thead><tr><th>Client</th><th>Host</th><th>Chuyển PIN</th><th>Moonlight</th></tr></thead><tbody>{{range .Attempts}}<tr>{{range .}}<td>{{.}}</td>{{end}}</tr>{{end}}</tbody></table></main></html>`))

func clientDashboard(w http.ResponseWriter, r *http.Request) {
	if !dashboardLogin(w, r) {
		return
	}
	if r.Method == "POST" {
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		if err := r.ParseForm(); err != nil {
			http.Error(w, "invalid form", 400)
			return
		}
		client, host := r.PostForm.Get("client"), r.PostForm.Get("host")
		var query string
		switch r.PostForm.Get("action") {
		case "grant":
			query = `INSERT INTO client_host_access(client_id,agent_id,granted_at) SELECT client_id,agent_id,unixepoch() FROM clients,agents WHERE client_id=? AND agent_id=? AND clients.revoked_at IS NULL ON CONFLICT(client_id,agent_id) DO UPDATE SET granted_at=excluded.granted_at,revoked_at=NULL WHERE client_host_access.revoked_at IS NOT NULL`
		case "revoke":
			query = `UPDATE client_host_access SET revoked_at=unixepoch() WHERE client_id=? AND agent_id=? AND revoked_at IS NULL`
		default:
			http.Error(w, "invalid action", 400)
			return
		}
		if _, err := db.ExecContext(r.Context(), query, client, host); err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		http.Redirect(w, r, "/admin/clients", 303)
		return
	}
	type device struct {
		ID, Name string
		Revoked  bool
		Access   map[string]bool
	}
	var page struct {
		Attempts [][4]string
		Clients  []*device
		Hosts    []device
	}
	clients := map[string]*device{}
	queries := []string{"SELECT client_id,name,revoked_at IS NOT NULL FROM clients ORDER BY name,client_id", "SELECT agent_id,coalesce(hostname,agent_id) FROM agents ORDER BY hostname,agent_id", "SELECT client_id,agent_id FROM client_host_access WHERE revoked_at IS NULL"}
	for i, q := range queries {
		rows, err := db.QueryContext(r.Context(), q)
		if err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		for rows.Next() {
			d := device{}
			switch i {
			case 0:
				err = rows.Scan(&d.ID, &d.Name, &d.Revoked)
				d.Access = map[string]bool{}
				clients[d.ID] = &d
				page.Clients = append(page.Clients, &d)
			case 1:
				err = rows.Scan(&d.ID, &d.Name)
				page.Hosts = append(page.Hosts, d)
			case 2:
				var c, h string
				err = rows.Scan(&c, &h)
				if clients[c] != nil {
					clients[c].Access[h] = true
				}
			}
			if err != nil {
				break
			}
		}
		if err == nil {
			err = rows.Err()
		}
		rows.Close()
		if err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
	}
	attempts, err := db.QueryContext(r.Context(), "SELECT client_id,agent_id,status,coalesce(moonlight_result,'—') FROM pair_attempts ORDER BY created_at DESC LIMIT 100")
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	defer attempts.Close()
	for attempts.Next() {
		var a [4]string
		if err := attempts.Scan(&a[0], &a[1], &a[2], &a[3]); err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		page.Attempts = append(page.Attempts, a)
	}
	if attempts.Err() != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
	clientsView.Execute(w, page)
}
