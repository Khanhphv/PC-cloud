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
	// CanClean: agent tự dọn được desktop sau phiên (lệnh pilot.clean). Agent điền, Manager không biết.
	CanClean bool `json:"can_clean"`
	// CanSwitchTailnet: agent hiểu lệnh tailscale.switch. Agent điền.
	CanSwitchTailnet bool `json:"can_switch_tailnet"`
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
//
// Không lấy m.mu: Ensure giữ khóa này lâu (quét firewall, Tailscale, cài đặt) mà health phải phản
// ánh Sunshine, không phải việc agent đang bận. Chỉ đọc nên không ghi lại creds nạp từ file: ghi
// có thể đè lên lúc configure đang bỏ tài khoản cũ để tạo lại.
func (m *Manager) Health(ctx context.Context) Health {
	c := m.creds.Load()
	if c == nil && m.cfg.Mode != "off" {
		c = m.loadCreds()
	}
	uuid, gate, port, ok := m.serverInfo(ctx, c)
	if !ok {
		return Health{}
	}
	appStatus, apps, appErr := m.apiAs(ctx, c, "GET", "/api/apps", nil)
	return Health{UUID: uuid, PilotLeaseGate: gate, Port: port, APIOK: true, Desktop: appErr == nil && appStatus == 200 && hasUniqueDesktop(apps)}
}

// serverInfo: API quản trị Sunshine đăng nhập được (ok) + uuid/cổng kiểm hạn từ /serverinfo
// (cổng HTTP GameStream). Không cần giữ m.mu.
func (m *Manager) serverInfo(ctx context.Context, c *creds) (uuid string, gate bool, port int, ok bool) {
	if c == nil {
		return "", false, 0, false
	}
	base := m.baseURL()
	web, err := strconv.Atoi(strings.TrimPrefix(base, "https://127.0.0.1:"))
	if err != nil || web <= 1 || web > 65535 {
		return "", false, 0, false
	}
	status, _, err := m.apiAs(ctx, c, "GET", "/api/config", nil)
	if err != nil || status != 200 {
		return "", false, 0, false
	}
	req, err := http.NewRequestWithContext(ctx, "GET", "http://127.0.0.1:"+strconv.Itoa(web-1)+"/serverinfo", nil)
	if err != nil {
		return "", false, 0, false
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return "", false, 0, false
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", false, 0, false
	}
	uuid, gate = sunshineIdentity(res.Body)
	return uuid, gate, web - 1, true
}
