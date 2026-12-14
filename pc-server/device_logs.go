// Log chi tiết từ các thiết bị (pc-agent qua WebSocket, pc-client qua HTTP) lưu SQLite, xem tập
// trung trên trang admin — phục vụ giám sát trong giai đoạn phát triển, xem CLAUDE.md. Khác
// serverLogs (logs.go): đó là log của chính pc-server, ring buffer RAM; đây là log của từng
// thiết bị bên ngoài, lưu bền trong SQLite (sống qua restart server).
package main

import (
	"encoding/json"
	"html/template"
	"net/http"
	"time"
	"unicode/utf8"
)

// maxDeviceLogLines: số dòng tối đa giữ lại cho mỗi (source, device_id); dòng cũ hơn bị xóa
// dần khi có dòng mới — tránh bảng phình vô hạn khi 1 thiết bị log liên tục trong nhiều ngày.
const maxDeviceLogLines = 5000

// maxDeviceLogLineLen: cắt dòng quá dài trước khi lưu, giống cách serverLogs tự giới hạn.
const maxDeviceLogLineLen = 4096

// maxLinesPerDeviceLogRequest: số dòng tối đa 1 lô (1 request HTTP hoặc 1 envelope WebSocket)
// được chấp nhận — chặn 1 thiết bị lỗi gửi dồn cực nhiều dòng trong 1 lần gọi.
const maxLinesPerDeviceLogRequest = 500

// truncateUTF8 cắt "s" về tối đa "max" byte, lùi về biên ký tự UTF-8 hợp lệ gần nhất — tránh
// lưu chuỗi hỏng khi cắt giữa 1 ký tự nhiều byte (log tiếng Việt có dấu).
func truncateUTF8(s string, max int) string {
	if len(s) <= max {
		return s
	}
	s = s[:max]
	for len(s) > 0 && !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s
}

// insertDeviceLogs lưu 1 lô dòng log của 1 thiết bị rồi dọn bớt dòng cũ nếu vượt ngưỡng.
func insertDeviceLogs(source, deviceID string, lines []string) error {
	if len(lines) == 0 {
		return nil
	}
	now := time.Now().Unix()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.Prepare(`INSERT INTO device_logs(source,device_id,ts,recv_at,line) VALUES(?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, line := range lines {
		line = truncateUTF8(line, maxDeviceLogLineLen)
		if _, err := stmt.Exec(source, deviceID, now, now, line); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	_, err = db.Exec(`DELETE FROM device_logs WHERE source=? AND device_id=? AND id NOT IN (
		SELECT id FROM device_logs WHERE source=? AND device_id=? ORDER BY id DESC LIMIT ?)`,
		source, deviceID, source, deviceID, maxDeviceLogLines)
	return err
}

// recentDeviceLogs trả về tối đa "limit" dòng gần nhất của 1 thiết bị, mới nhất ở đầu.
func recentDeviceLogs(source, deviceID string, limit int) ([]string, error) {
	rows, err := db.Query(`SELECT line FROM device_logs WHERE source=? AND device_id=? ORDER BY id DESC LIMIT ?`,
		source, deviceID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			return nil, err
		}
		out = append(out, line)
	}
	return out, rows.Err()
}

type deviceLogSource struct {
	Source   string
	DeviceID string
	Lines    int
	LastSeen int64
}

// listDeviceLogSources: mỗi thiết bị đã từng gửi log, mới liên lạc gần nhất lên trước — để
// trang /admin/logs/devices hiện danh sách chọn, không cần biết trước agent_id/client_id.
func listDeviceLogSources() ([]deviceLogSource, error) {
	rows, err := db.Query(`SELECT source, device_id, COUNT(*), MAX(recv_at) FROM device_logs GROUP BY source, device_id ORDER BY MAX(recv_at) DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []deviceLogSource
	for rows.Next() {
		var s deviceLogSource
		if err := rows.Scan(&s.Source, &s.DeviceID, &s.Lines, &s.LastSeen); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// postClientLogs: pc-client (app Moonlight của khách) không có kênh WebSocket thường trực tới
// server như pc-agent, nên gửi log qua HTTP theo lô — xác thực bằng token thiết bị đã enroll
// (giống /api/v1/hosts), không cần thêm cơ chế auth riêng.
func postClientLogs(w http.ResponseWriter, r *http.Request) {
	id := authenticatedDevice(w, r)
	if id == "" {
		return
	}
	var body struct {
		Lines []string `json:"lines"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body) != nil {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	// Từ chối thẳng thay vì cắt rồi vẫn trả 204 — client cắt lô không đúng cỡ (xem
	// PcCloudClient::shipLogs) sẽ hiểu sai là server đã nhận hết, mất dòng mà không biết.
	if len(body.Lines) > maxLinesPerDeviceLogRequest {
		http.Error(w, "too many lines per request", http.StatusRequestEntityTooLarge)
		return
	}
	if err := insertDeviceLogs("client", id, body.Lines); err != nil {
		http.Error(w, "database unavailable", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

var deviceLogListView = template.Must(template.New("device-log-list").Parse(`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Log thiết bị · PC Cloud</title><style>body{font:16px system-ui;margin:2rem;background:#f6f8fa}nav{display:flex;gap:1rem}table{border-collapse:collapse;background:white;width:100%}td,th{border:1px solid #ddd;padding:.4rem .6rem;text-align:left}</style><nav><a href="/admin/devices">Thiết bị host</a><a href="/admin/clients">Quyền client</a><a href="/admin/logs">Log server</a><strong>Log thiết bị</strong></nav><main><h1>Log thiết bị</h1><p>Log agent (pc-agent, qua WebSocket) và client (pc-client, qua HTTP) — giai đoạn phát triển, tối đa {{.Max}} dòng/thiết bị.</p><table><tr><th>Nguồn</th><th>Thiết bị</th><th>Số dòng</th><th>Liên lạc gần nhất</th><th></th></tr>{{range .Sources}}<tr><td>{{.Source}}</td><td>{{.DeviceID}}</td><td>{{.Lines}}</td><td>{{.LastSeen}}</td><td><a href="/admin/logs/devices/{{.Source}}/{{.DeviceID}}">Xem</a></td></tr>{{else}}<tr><td colspan=5>Chưa có thiết bị nào gửi log.</td></tr>{{end}}</table></main></html>`))

var deviceLogView = template.Must(template.New("device-log").Parse(`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Log {{.DeviceID}} · PC Cloud</title><style>body{font:16px system-ui;margin:2rem;background:#f6f8fa}nav{display:flex;gap:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:.75rem;margin:.25rem 0}</style><nav><a href="/admin/devices">Thiết bị host</a><a href="/admin/logs/devices">Log thiết bị</a><strong>{{.Source}}/{{.DeviceID}}</strong></nav><main><h1>Log {{.Source}}: {{.DeviceID}}</h1><p>Tối đa {{.Max}} dòng gần nhất, mới nhất ở trên.</p><a href="/admin/logs/devices/{{.Source}}/{{.DeviceID}}">Làm mới</a>{{range .Lines}}<pre>{{.}}</pre>{{else}}<p>Chưa có log.</p>{{end}}</main></html>`))

func deviceLogListDashboard(w http.ResponseWriter, r *http.Request) {
	if !dashboardLogin(w, r) {
		return
	}
	sources, err := listDeviceLogSources()
	if err != nil {
		http.Error(w, "database unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	_ = deviceLogListView.Execute(w, struct {
		Sources []deviceLogSource
		Max     int
	}{sources, maxDeviceLogLines})
}

func deviceLogDashboard(w http.ResponseWriter, r *http.Request) {
	if !dashboardLogin(w, r) {
		return
	}
	source, id := r.PathValue("source"), r.PathValue("id")
	if source != "agent" && source != "client" {
		http.NotFound(w, r)
		return
	}
	lines, err := recentDeviceLogs(source, id, maxDeviceLogLines)
	if err != nil {
		http.Error(w, "database unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	_ = deviceLogView.Execute(w, struct {
		Source, DeviceID string
		Lines            []string
		Max              int
	}{source, id, lines, maxDeviceLogLines})
}
