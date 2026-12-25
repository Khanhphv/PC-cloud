package hostsetup

import (
	"slices"
	"strings"

	"pc-agent/internal/proto"
)

// errFirewallService: dịch vụ Windows Firewall (MpsSvc) không chạy.
const errFirewallService = "dịch vụ Windows Firewall (MpsSvc) không chạy — không xác định được có chặn Moonlight hay không"

// pilotFirewallError: lý do firewall khiến PilotNetworkGate từ chối mọi lượt thuê, rỗng nếu không có.
// Firewall tắt thì không cản Moonlight (Open=true), nhưng máy cho thuê cần nó để chặn Sunshine ngoài
// giờ thuê, nên PilotNetworkGate đòi mọi profile phải bật. Giữ điều kiện ở đây khớp với script đó.
func pilotFirewallError(fs proto.FirewallStatus) string {
	if !fs.Checked {
		if fs.Error == errFirewallService {
			return "dịch vụ Windows Firewall (MpsSvc) không chạy, không cho thuê được"
		}
		return "" // đọc lỗi nhất thời: không biết thì không ẩn máy
	}
	var off []string
	for _, p := range []string{"Domain", "Private", "Public"} {
		if !slices.Contains(fs.Profiles, p) {
			off = append(off, p)
		}
	}
	if len(off) == 0 {
		return ""
	}
	return "Windows Firewall đang tắt (" + strings.Join(off, ", ") + "), không cho thuê được"
}

// PilotFirewallError: kết quả lần Ensure gần nhất, rỗng khi chưa kiểm tra hoặc không có lỗi.
func (m *Manager) PilotFirewallError() string {
	if s := m.pilotFirewall.Load(); s != nil {
		return *s
	}
	return ""
}
