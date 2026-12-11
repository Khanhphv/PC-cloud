package hostsetup

import (
	"testing"

	"pc-agent/internal/proto"
)

func TestSamePorts(t *testing.T) {
	cases := []struct {
		got  string
		want []int
		ok   bool
	}{
		{"47984,47989,48010", []int{47989, 47984, 48010}, true}, // thứ tự khác nhau vẫn khớp
		{"47984,47989", []int{47989, 47984, 48010}, false},
		{"Any", []int{47989}, false}, // rule không do agent tạo
		{"47984-48010", []int{47984}, false},
	}
	for _, c := range cases {
		if got := samePorts(c.got, c.want); got != c.ok {
			t.Errorf("samePorts(%q, %v) = %v, want %v", c.got, c.want, got, c.ok)
		}
	}
}

func TestFirewallReadOK(t *testing.T) {
	if ok, msg := firewallReadOK(fwState{ServiceRunning: false}); ok || msg == "" {
		t.Fatalf("MpsSvc tắt: muốn ok=false kèm thông báo rõ, got ok=%v msg=%q", ok, msg)
	}
	if ok, msg := firewallReadOK(fwState{ServiceRunning: true}); !ok || msg != "" {
		t.Fatalf("MpsSvc đang chạy: muốn ok=true không có lỗi, got ok=%v msg=%q", ok, msg)
	}
}

func TestSummarizeFirewallPortBlock(t *testing.T) {
	tcp, udp := []int{47984, 47989, 48010}, []int{47998, 47999, 48000, 48002, 48010}

	t.Run("không có rule chặn nào thì open", func(t *testing.T) {
		var fs proto.FirewallStatus
		st := fwState{
			Profiles: "Private",
			Rules: []fwRule{
				{Proto: "TCP", Enabled: "True", Action: "Allow", Dir: "Inbound", Program: "sunshine.exe", Ports: joinInts(tcp)},
				{Proto: "UDP", Enabled: "True", Action: "Allow", Dir: "Inbound", Program: "sunshine.exe", Ports: joinInts(udp)},
			},
		}
		summarizeFirewall(&fs, st, "sunshine.exe", tcp, udp)
		if !fs.Open || len(fs.PortBlock) != 0 || len(fs.Blocking) != 0 {
			t.Fatalf("fs = %+v, want Open=true, không có rule chặn nào", fs)
		}
	})

	t.Run("rule Block theo port không gắn chương trình thì không open, có mặt trong PortBlock", func(t *testing.T) {
		var fs proto.FirewallStatus
		st := fwState{
			Profiles: "Private",
			Rules: []fwRule{
				{Proto: "TCP", Enabled: "True", Action: "Allow", Dir: "Inbound", Program: "sunshine.exe", Ports: joinInts(tcp)},
				{Proto: "UDP", Enabled: "True", Action: "Allow", Dir: "Inbound", Program: "sunshine.exe", Ports: joinInts(udp)},
			},
			PortBlock: []fwRule{
				// "Any" là giá trị thật PowerShell trả khi rule không giới hạn chương trình nào.
				{ID: "{GUID}", Name: "Company GPO Block", Proto: "UDP", Ports: "47998-48010", Program: "Any"},
			},
		}
		summarizeFirewall(&fs, st, "sunshine.exe", tcp, udp)
		if fs.Open {
			t.Fatalf("fs.Open = true, muốn false vì còn rule Block theo port")
		}
		if len(fs.PortBlock) != 1 || fs.PortBlock[0] != "Company GPO Block (UDP, không gắn chương trình)" {
			t.Fatalf("fs.PortBlock = %v, không đúng", fs.PortBlock)
		}
		if len(fs.Blocking) != 0 {
			t.Fatalf("fs.Blocking = %v, không được lẫn rule PortBlock vào đây", fs.Blocking)
		}
	})

	t.Run("rule Block gắn chương trình khác giữ tên chương trình trong PortBlock", func(t *testing.T) {
		var fs proto.FirewallStatus
		st := fwState{
			Profiles:  "Private",
			PortBlock: []fwRule{{Name: "Some AV rule", Proto: "TCP", Program: `C:\av\agent.exe`}},
		}
		summarizeFirewall(&fs, st, "sunshine.exe", tcp, udp)
		if len(fs.PortBlock) != 1 || fs.PortBlock[0] != `Some AV rule (TCP, C:\av\agent.exe)` {
			t.Fatalf("fs.PortBlock = %v, không đúng", fs.PortBlock)
		}
	})
}
