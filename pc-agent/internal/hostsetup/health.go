package hostsetup

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"strconv"
	"strings"
)

type Health struct {
	UUID           string `json:"uuid"`
	Port           int    `json:"port"`
	APIOK          bool   `json:"api_ok"`
	Desktop        bool   `json:"desktop"`
	PilotLeaseGate bool   `json:"pilot_lease_gate"`
}

func sunshineUUID(reader io.Reader) string {
	uuid, _ := sunshineIdentity(reader)
	return uuid
}

func sunshineIdentity(reader io.Reader) (string, bool) {
	var body struct {
		Status         string `xml:"status_code,attr"`
		ID             string `xml:"uniqueid"`
		PilotLeaseGate string `xml:"PcCloudLeaseGate"`
	}
	if xml.NewDecoder(io.LimitReader(reader, 64<<10)).Decode(&body) != nil || body.Status != "200" {
		return "", false
	}
	uuid := strings.TrimSpace(body.ID)
	return uuid, uuid != "" && body.PilotLeaseGate == "1"
}

func hasUniqueDesktop(raw []byte) bool {
	var response struct{ Apps []struct{ Name string } }
	if json.Unmarshal(raw, &response) != nil {
		return false
	}
	count := 0
	for _, app := range response.Apps {
		if strings.EqualFold(app.Name, "Desktop") {
			count++
		}
	}
	return count == 1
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
	uuid, gate := sunshineIdentity(res.Body)
	appStatus, apps, appErr := m.api(ctx, "GET", "/api/apps", nil)
	return Health{UUID: uuid, PilotLeaseGate: gate, Port: port - 1, APIOK: true, Desktop: appErr == nil && appStatus == 200 && hasUniqueDesktop(apps)}
}
