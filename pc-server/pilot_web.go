package main

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"html/template"
	"math"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

func webCookie(w http.ResponseWriter, name, value string, age int) {
	http.SetCookie(w, &http.Cookie{Name: "__Host-pc-" + name, Value: value, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: age})
}
func webIdentity(r *http.Request) string {
	c, err := r.Cookie("__Host-pc-web")
	if err != nil {
		return ""
	}
	h := sha256.Sum256([]byte(c.Value))
	var id string
	if db.QueryRowContext(r.Context(), "SELECT discord FROM pilot_web_sessions WHERE hash=? AND expires>unixepoch()", h[:]).Scan(&id) != nil {
		return ""
	}
	return id
}
func adminDiscord(id string) bool { return id != "" && id == os.Getenv("PC_CLOUD_ADMIN_DISCORD_ID") }
func (d discordLogin) webLogin(w http.ResponseWriter, r *http.Request) {
	redirect := os.Getenv("DISCORD_WEB_REDIRECT_URI")
	u, e := url.Parse(redirect)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.Path != "/pilot/callback" || d.clientID == "" || d.secret == "" {
		http.Error(w, "Discord web login unavailable", 503)
		return
	}
	if r.URL.Path == "/pilot/login" {
		state := rand.Text()
		v := rand.Text() + rand.Text()
		var claim []byte
		if r.Method == "POST" {
			r.Body = http.MaxBytesReader(w, r.Body, 2048)
			proof, err := hex.DecodeString(r.PostFormValue("proof"))
			if err != nil || len(proof) != 32 {
				http.Error(w, "invalid host proof", 400)
				return
			}
			digest := sha256.Sum256(proof)
			claim = digest[:]
		}
		_, err := db.Exec("DELETE FROM pilot_web_flow WHERE expires<=unixepoch()")
		if err == nil {
			_, err = db.Exec("INSERT INTO pilot_web_flow VALUES(?,?,?,unixepoch()+180)", state, v, claim)
		}
		if err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		webCookie(w, "state", state, 180)
		h := sha256.Sum256([]byte(v))
		q := url.Values{"response_type": {"code"}, "state": {state}, "scope": {"identify"}, "client_id": {d.clientID}, "redirect_uri": {redirect}, "code_challenge_method": {"S256"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(h[:])}}
		http.Redirect(w, r, "https://discord.com/oauth2/authorize?"+q.Encode(), 303)
		return
	}
	cookie, err := r.Cookie("__Host-pc-state")
	if err != nil || cookie.Value != r.URL.Query().Get("state") {
		http.Error(w, "invalid login state", 403)
		return
	}
	webCookie(w, "state", "", -1)
	var verifier string
	var claim []byte
	if db.QueryRow("DELETE FROM pilot_web_flow WHERE state=? AND expires>unixepoch() RETURNING verifier,claim", cookie.Value).Scan(&verifier, &claim) != nil {
		http.Error(w, "login expired", 403)
		return
	}
	result := "error"
	if len(claim) > 0 {
		defer func() { _ = saveTrayLoginResult(claim, result) }()
	}
	code := r.URL.Query().Get("code")
	if code == "" {
		result = "cancelled"
		http.Error(w, "Đăng nhập đã hủy. Bạn có thể thử lại từ tray.", 401)
		return
	}
	id, err := d.exchangeIdentity(r.Context(), code, verifier, redirect)
	if err != nil {
		http.Error(w, "Discord login failed", 401)
		return
	}
	tx, err := db.Begin()
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	defer tx.Rollback()
	var owner bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pilot_owners WHERE discord=?)", id).Scan(&owner); err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	if !owner && (!adminDiscord(id) || len(claim) > 0) {
		result = "denied"
		http.Error(w, "Tài khoản chưa được cấp quyền.", 403)
		return
	}
	if len(claim) > 0 {
		var res sql.Result
		res, err = tx.Exec("UPDATE pilot_pcs SET owner=? WHERE claim=? AND (owner IS NULL OR owner=?)", id, claim, id)
		if err == nil {
			n, e := res.RowsAffected()
			if e != nil || n != 1 {
				http.Error(w, "PC chưa kết nối hoặc đã thuộc tài khoản khác.", 409)
				return
			}
		}
	}
	token := rand.Text() + rand.Text()
	h := sha256.Sum256([]byte(token))
	if err == nil {
		_, err = tx.Exec("DELETE FROM pilot_web_sessions WHERE expires<=unixepoch()")
	}
	if err == nil {
		_, err = tx.Exec("INSERT INTO pilot_web_sessions VALUES(?,?,unixepoch()+28800)", h[:], id)
	}
	if err != nil || tx.Commit() != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	result = "linked"
	webCookie(w, "web", token, 28800)
	dest := "/owner"
	if adminDiscord(id) && len(claim) == 0 {
		dest = "/admin/pilot"
	}
	http.Redirect(w, r, dest, 303)
}

type ownerPC struct {
	ID, Name, CPU, GPU, Lease, Phase string
	RAM, Minutes                     int
	Price                            float64
	Enabled                          bool
}

var ownerPage = template.Must(template.New("owner").Parse(`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PC của bạn</title><main><h1>PC của bạn</h1>{{range .}}<section><h2>{{.Name}}</h2><p>{{.CPU}} · {{.GPU}} · {{.RAM}} MB RAM</p>
<form method="post"><input type="hidden" name="agent" value="{{.ID}}"><label>Tên PC <input required maxlength="100" name="name" value="{{.Name}}"></label>
<label>Giá (VND/giờ) <input type="number" required min="0" step="any" name="price" value="{{.Price}}"></label>
<label>Lượt thử (phút) <input type="number" required min="1" max="1440" name="minutes" value="{{.Minutes}}"></label>
<label><input type="checkbox" name="enabled" {{if .Enabled}}checked{{end}}> Mở cho thuê</label><button name="action" value="save">Lưu</button></form>
{{if eq .Phase "dirty"}}<form method="post"><input type="hidden" name="agent" value="{{.ID}}"><input type="hidden" name="attempt" value="{{.Lease}}"><button name="action" value="clean">Xác nhận đã khôi phục desktop sạch</button></form>{{end}}</section>{{else}}<p>Đăng nhập từ tray trên PC Windows cần đăng ký.</p>{{end}}</main></html>`))

func ownerDashboard(w http.ResponseWriter, r *http.Request) {
	id := webIdentity(r)
	if id == "" {
		http.Redirect(w, r, "/pilot/login", 303)
		return
	}
	var allowed bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM pilot_owners WHERE discord=?)", id).Scan(&allowed); err != nil || !allowed {
		http.Error(w, "owner access required", 403)
		return
	}
	if r.Method == "POST" {
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		if r.ParseForm() != nil {
			http.Error(w, "invalid form", 400)
			return
		}
		f := r.PostForm
		var res sql.Result
		var err error
		switch f.Get("action") {
		case "save":
			name := strings.TrimSpace(f.Get("name"))
			price, e := strconv.ParseFloat(f.Get("price"), 64)
			mins, e2 := strconv.Atoi(f.Get("minutes"))
			if len(name) == 0 || len([]rune(name)) > 100 || e != nil || e2 != nil || math.IsInf(price, 0) || math.IsNaN(price) || price < 0 || mins < 1 || mins > 1440 {
				http.Error(w, "Tên, giá hoặc thời lượng không hợp lệ", 400)
				return
			}
			res, err = db.Exec("UPDATE pilot_pcs SET name=?,price=?,minutes=?,enabled=? WHERE agent=? AND owner=?", name, price, mins, f.Get("enabled") == "on", f.Get("agent"), id)
		case "clean":
			tx, e := db.Begin()
			if e != nil {
				http.Error(w, "database unavailable", 503)
				return
			}
			defer tx.Rollback()
			res, err = tx.Exec("DELETE FROM pilot_leases WHERE agent=? AND attempt=? AND phase='dirty' AND EXISTS(SELECT 1 FROM pilot_pcs WHERE agent=pilot_leases.agent AND owner=?)", f.Get("agent"), f.Get("attempt"), id)
			if err == nil {
				n, _ := res.RowsAffected()
				if n == 1 {
					_, err = tx.Exec("UPDATE pilot_sessions SET wait_until=? WHERE agent=? AND attempt=? AND deadline=0", time.Now().UnixMilli(), f.Get("agent"), f.Get("attempt"))
				}
			}
			if err == nil {
				err = tx.Commit()
			}
		default:
			http.Error(w, "invalid action", 400)
			return
		}
		if err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		n, _ := res.RowsAffected()
		if n != 1 {
			http.Error(w, "PC or attempt unavailable", 403)
			return
		}
		http.Redirect(w, r, "/owner", 303)
		return
	}
	rows, err := db.Query(`SELECT p.agent,coalesce(nullif(p.name,''),a.hostname,p.agent),coalesce(a.cpu_model,''),coalesce(a.gpu_name,''),coalesce(a.ram_mb,0),p.price,p.minutes,p.enabled,coalesce(l.attempt,''),coalesce(l.phase,'') FROM pilot_pcs p JOIN agents a ON a.agent_id=p.agent LEFT JOIN pilot_leases l ON l.agent=p.agent WHERE p.owner=? ORDER BY p.agent`, id)
	if err != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	defer rows.Close()
	var pcs []ownerPC
	for rows.Next() {
		var p ownerPC
		if rows.Scan(&p.ID, &p.Name, &p.CPU, &p.GPU, &p.RAM, &p.Price, &p.Minutes, &p.Enabled, &p.Lease, &p.Phase) != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		pcs = append(pcs, p)
	}
	if rows.Err() != nil {
		http.Error(w, "database unavailable", 503)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	ownerPage.Execute(w, pcs)
}

func registerPilotWeb(mux *http.ServeMux, d discordLogin) {
	guard := func(h http.HandlerFunc) http.HandlerFunc {
		return requireTLS(http.NewCrossOriginProtection().Handler(h).ServeHTTP)
	}
	mux.HandleFunc("GET /pilot/login", guard(d.webLogin))
	mux.HandleFunc("POST /pilot/login", guard(d.webLogin))
	mux.HandleFunc("GET /pilot/callback", requireTLS(d.webLogin))
	mux.HandleFunc("GET /owner", guard(ownerDashboard))
	mux.HandleFunc("POST /owner", guard(ownerDashboard))
	mux.HandleFunc("GET /pilot/connect", requireTLS(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write([]byte(`<!doctype html><meta charset="utf-8"><form method="post" action="/pilot/login"><input name="proof" type="hidden"><button>Đăng nhập Discord để liên kết PC</button></form><script>const proof=location.hash.slice(1);history.replaceState(null,"",location.pathname);document.forms[0].proof.value=proof;</script>`))
	}))
}

func registerPilotPC(agent, installation, claim string) (bool, error) {
	k, e := hex.DecodeString(installation)
	proof, e2 := hex.DecodeString(claim)
	if len(k) != 32 || len(proof) != 32 || e != nil || e2 != nil {
		return false, errors.New("invalid installation identity")
	}
	h := sha256.Sum256(k)
	res, err := db.Exec("INSERT INTO pilot_pcs(agent,install_hash,claim) VALUES(?,?,?) ON CONFLICT(agent) DO UPDATE SET claim=excluded.claim WHERE pilot_pcs.install_hash=excluded.install_hash", agent, h[:], proof)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func sendTrayStatus(agent string, c *agentConn) {
	var account, name, raw, phase, loginResult string
	var loginUpdated int64
	var h clientHost
	h.ID = agent
	err := db.QueryRow(`SELECT coalesce(p.owner,''),coalesce(nullif(p.name,''),a.hostname,a.agent_id),coalesce(a.host_json,''),coalesce(a.connect_addr,''),coalesce(a.connect_mode,''),coalesce(l.phase,''),coalesce(t.status,''),coalesce(t.updated,0) FROM pilot_pcs p JOIN agents a ON a.agent_id=p.agent LEFT JOIN pilot_leases l ON l.agent=p.agent LEFT JOIN pilot_tray_login t ON t.claim=p.claim WHERE p.agent=?`, agent).Scan(&account, &name, &raw, &h.Address, &h.Mode, &phase, &loginResult, &loginUpdated)
	if err != nil {
		return
	}
	h.updatePilotReadiness(raw)
	health := c.health.Load()
	status, advice := "Sẵn sàng", ""
	switch {
	case account == "":
		status, advice = "Cần xử lý", "Đăng nhập Discord để liên kết PC."
	case phase == "dirty":
		status, advice = "Cần xử lý", "Khôi phục desktop rồi xác nhận trong trang quản lý PC."
	case h.Online && health != nil && !health.PilotLeaseGate:
		status, advice = "Cần xử lý", "Cài bản Sunshine dành cho pilot có kiểm tra hạn tại host."
	case !h.Ready:
		status, advice = "Cần xử lý", "Kiểm tra Sunshine, mục Desktop và đường kết nối mạng."
	}
	_ = c.send(map[string]any{"type": "pilot.status", "data": map[string]any{"status": status, "advice": advice, "account": account, "name": name, "login_result": loginResult, "login_updated": loginUpdated}})
}

func saveTrayLoginResult(claim []byte, status string) error {
	_, err := db.Exec("INSERT INTO pilot_tray_login SELECT claim,?,unixepoch() FROM pilot_pcs WHERE claim=? ON CONFLICT(claim) DO UPDATE SET status=excluded.status,updated=excluded.updated", status, claim)
	return err
}
