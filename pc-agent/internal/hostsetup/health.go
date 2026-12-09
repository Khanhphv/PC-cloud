package hostsetup

import (
	"context"
	"encoding/xml"
	"io"
	"net/http"
	"strconv"
	"strings"
)

type Health struct {
	UUID  string `json:"uuid"`
	Port  int    `json:"port"`
	APIOK bool   `json:"api_ok"`
}

func sunshineUUID(reader io.Reader) string {
	var body struct {
		Status string `xml:"status_code,attr"`
		ID     string `xml:"uniqueid"`
	}
	if xml.NewDecoder(io.LimitReader(reader, 64<<10)).Decode(&body) != nil || body.Status != "200" {
		return ""
	}
	return strings.TrimSpace(body.ID)
}

// Probe only the local API and GameStream identity. Installation runs independently.
func (m *Manager) Health(ctx context.Context) Health {
	if !m.mu.TryLock() {
		return Health{}
	}
	defer m.mu.Unlock()
	if m.creds == nil {
		return Health{}
	}
	base := m.baseURL()
	port, err := strconv.Atoi(strings.TrimPrefix(base, "https://127.0.0.1:"))
	if err != nil || port <= 1 || port > 65535 {
		return Health{}
	}
	status, _, err := m.api(ctx, "GET", "/api/config", nil)
	if err != nil || status != 200 {
		return Health{}
	}
	req, err := http.NewRequestWithContext(ctx, "GET", "http://127.0.0.1:"+strconv.Itoa(port-1)+"/serverinfo", nil)
	if err != nil {
		return Health{}
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return Health{}
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return Health{}
	}
	return Health{UUID: sunshineUUID(res.Body), Port: port - 1, APIOK: true}
}
