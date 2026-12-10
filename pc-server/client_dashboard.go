package main

import (
	"bytes"
	_ "embed"
	"html/template"
	"net/http"
	"net/url"
)

//go:embed client_dashboard.html
var clientsSource string

var clientsView = template.Must(template.New("clients").Parse(clientsSource))

func clientDashboard(w http.ResponseWriter, r *http.Request) {
	if !dashboardLogin(w, r) {
		return
	}
	autoGrant := autoGrantHosts()
	if r.Method == "POST" {
		if autoGrant {
			http.Error(w, "automatic host access enabled", http.StatusConflict)
			return
		}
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
		location := url.URL{Path: "/admin/clients", RawQuery: url.Values{"client": {client}}.Encode(), Fragment: "client-" + client}
		http.Redirect(w, r, location.String(), http.StatusSeeOther)
		return
	}
	type device struct {
		ID, Name string
		Revoked  bool
		Access   map[string]bool
	}
	type attempt struct {
		Client, Host        device
		Time, Relay, Result string
	}
	var page struct {
		AutoGrant  bool
		OpenClient string
		Attempts   []attempt
		Clients    []*device
		Hosts      []device
	}
	page.AutoGrant = autoGrant
	page.OpenClient = r.URL.Query().Get("client")
	clients := map[string]*device{}
	queries := []string{"SELECT client_id,name,revoked_at IS NOT NULL FROM clients ORDER BY name,client_id"}
	if !autoGrant {
		queries = append(queries,
			"SELECT agent_id,coalesce(hostname,'') FROM agents ORDER BY hostname,agent_id",
			"SELECT client_id,agent_id FROM client_host_access JOIN agents USING(agent_id) WHERE revoked_at IS NULL")
	}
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
	attempts, err := db.QueryContext(r.Context(), `SELECT p.client_id,coalesce(c.name,''),p.agent_id,coalesce(a.hostname,''),
 p.created_at,p.status,coalesce(p.moonlight_result,'') FROM pair_attempts p
 LEFT JOIN clients c ON c.client_id=p.client_id LEFT JOIN agents a ON a.agent_id=p.agent_id
 ORDER BY p.created_at DESC,p.attempt_id DESC LIMIT 100`)
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	defer attempts.Close()
	for attempts.Next() {
		var a attempt
		var createdAt int64
		if err := attempts.Scan(&a.Client.ID, &a.Client.Name, &a.Host.ID, &a.Host.Name, &createdAt, &a.Relay, &a.Result); err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		a.Time = fmtTS(createdAt)
		page.Attempts = append(page.Attempts, a)
	}
	var output bytes.Buffer
	if attempts.Err() != nil || clientsView.Execute(&output, page) != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
	_, _ = output.WriteTo(w)
}
