package main

import (
	"html/template"
	"net/http"
	"strings"
	"sync"
)

type recentLogs struct {
	mu      sync.Mutex
	entries [200]string
	next    int
}

var serverLogs recentLogs

func (l *recentLogs) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	entry := p
	if len(entry) > 4096 {
		entry = entry[:4096]
	}
	l.entries[l.next] = strings.TrimSuffix(string(entry), "\n")
	l.next = (l.next + 1) % len(l.entries)
	return len(p), nil
}

func (l *recentLogs) newestFirst() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	var result []string
	for i := 1; i <= len(l.entries); i++ {
		entry := l.entries[(l.next+len(l.entries)-i)%len(l.entries)]
		if entry != "" {
			result = append(result, entry)
		}
	}
	return result
}

var logsView = template.Must(template.New("logs").Parse(`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Log · PC Cloud</title><style>body{font:16px system-ui;margin:2rem;background:#f6f8fa}nav{display:flex;gap:1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:.75rem;margin:.25rem 0}</style><nav><a href="/admin/devices">Thiết bị host</a><a href="/admin/clients">Quyền client</a><strong>Log</strong><a href="/admin/logs/devices">Log thiết bị</a></nav><main><h1>Log pc-server</h1><p>Tối đa 200 sự kiện kể từ khi khởi động, mới nhất ở trên.</p><a href="/admin/logs">Làm mới</a>{{range .}}<pre>{{.}}</pre>{{else}}<p>Chưa có log.</p>{{end}}</main></html>`))

func logDashboard(w http.ResponseWriter, r *http.Request) {
	if !dashboardLogin(w, r) {
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	_ = logsView.Execute(w, serverLogs.newestFirst())
}
