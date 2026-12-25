package hostsetup

import (
	"errors"
	"testing"

	"pc-agent/internal/proto"
)

func TestEnablePilotFirewall(t *testing.T) {
	on := proto.FirewallStatus{Checked: true, Open: true, RulesOK: true, Profiles: []string{"Domain", "Private", "Public"}}
	off := proto.FirewallStatus{Checked: true, Open: true, RulesOK: true}
	noRules := proto.FirewallStatus{Checked: true, Open: true}
	unread := proto.FirewallStatus{Error: "đọc firewall: exit status 1"}
	cases := []struct {
		name    string
		fs      proto.FirewallStatus
		allowed bool
		err     error
		after   proto.FirewallStatus // trạng thái đọc lại sau khi bật
		calls   int
		blocked bool // sau cùng vẫn không cho thuê được
	}{
		{"máy cho thuê, firewall tắt", off, true, nil, on, 1, false},
		{"đã bật sẵn", on, true, nil, on, 0, false},
		{"máy không cho thuê hoặc thiếu quyền", off, false, nil, on, 0, true},
		// Bật khi chưa có rule Allow là tự chặn luôn Sunshine.
		{"chưa có rule cho Sunshine", noRules, true, nil, on, 0, true},
		{"không đọc được", unread, true, nil, on, 0, false},
		{"lệnh bật lỗi", off, true, errors.New("denied"), on, 1, true},
		{"GPO ép tắt: chạy xong vẫn tắt", off, true, nil, off, 1, true},
	}
	for _, c := range cases {
		calls := 0
		got := enablePilotFirewall(c.fs, c.allowed,
			func() error { calls++; return c.err },
			func() proto.FirewallStatus { return c.after })
		if calls != c.calls || (pilotFirewallError(got) != "") != c.blocked {
			t.Errorf("%s: gọi %d lần (muốn %d), còn lỗi %q", c.name, calls, c.calls, pilotFirewallError(got))
		}
	}
}
