package hostsetup

import (
	"strings"
	"testing"

	"pc-agent/internal/proto"
)

func TestPilotFirewallError(t *testing.T) {
	all := []string{"Domain", "Private", "Public"}
	cases := []struct {
		name string
		fs   proto.FirewallStatus
		want string // chuỗi con, rỗng = không lỗi
	}{
		{"bật đủ", proto.FirewallStatus{Checked: true, Open: true, Profiles: all}, ""},
		{"tắt hết như F-20", proto.FirewallStatus{Checked: true, Open: true}, "Domain, Private, Public"},
		{"tắt một phần", proto.FirewallStatus{Checked: true, Open: true, Profiles: []string{"Domain"}}, "Private, Public"},
		{"service MpsSvc tắt", proto.FirewallStatus{Error: errFirewallService}, "MpsSvc"},
		// Đọc lỗi nhất thời (PowerShell quá giờ) thì không biết: không ẩn máy đang cho thuê được.
		{"không đọc được", proto.FirewallStatus{Error: "đọc firewall: exit status 1"}, ""},
	}
	for _, c := range cases {
		got := pilotFirewallError(c.fs)
		if (c.want == "") != (got == "") || !strings.Contains(got, c.want) {
			t.Errorf("%s: %q, muốn chứa %q", c.name, got, c.want)
		}
		if got != "" && !strings.Contains(got, "Firewall") {
			t.Errorf("%s: %q phải nhắc Firewall để tray xếp đúng mục", c.name, got)
		}
	}
}
