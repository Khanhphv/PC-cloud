package hostsetup

import (
	"reflect"
	"testing"
)

func TestSuspiciousRoutes(t *testing.T) {
	cases := []struct {
		name  string
		peers map[string]tsPeerInfo
		want  []string
	}{
		{
			name: "peer bình thường chỉ advertise IP /32 của chính nó -> không báo",
			peers: map[string]tsPeerInfo{
				"a": {HostName: "client-a", TailscaleIPs: []string{"100.64.0.5"}, AllowedIPs: []string{"100.64.0.5/32"}},
			},
			want: nil,
		},
		{
			name: "peer advertise subnet route ngoài CGNAT (LAN nhà) -> không liên quan, không báo",
			peers: map[string]tsPeerInfo{
				"a": {HostName: "router", TailscaleIPs: []string{"100.64.0.9"}, AllowedIPs: []string{"100.64.0.9/32", "192.168.1.0/24"}},
			},
			want: nil,
		},
		{
			name: "peer advertise route đè lên dải CGNAT -> báo",
			peers: map[string]tsPeerInfo{
				"a": {HostName: "router-loi", TailscaleIPs: []string{"100.64.0.9"}, AllowedIPs: []string{"100.64.0.9/32", "100.64.0.0/16"}},
			},
			want: []string{"router-loi advertise route 100.64.0.0/16"},
		},
		{
			name: "route không parse được (chuỗi rác) -> bỏ qua, không lỗi",
			peers: map[string]tsPeerInfo{
				"a": {HostName: "x", AllowedIPs: []string{"không-phải-cidr"}},
			},
			want: nil,
		},
		{
			name: "peer là exit node advertise 0.0.0.0/0 -> không báo nhầm thành subnet route lạ",
			peers: map[string]tsPeerInfo{
				"a": {HostName: "exit-node", TailscaleIPs: []string{"100.64.0.20"}, AllowedIPs: []string{"100.64.0.20/32", "0.0.0.0/0", "::/0"}},
			},
			want: nil,
		},
		{
			name: "nhiều peer, kết quả sort ổn định",
			peers: map[string]tsPeerInfo{
				"b": {HostName: "zzz", AllowedIPs: []string{"100.64.0.0/11"}},
				"a": {HostName: "aaa", AllowedIPs: []string{"100.96.0.0/11"}},
			},
			want: []string{"aaa advertise route 100.96.0.0/11", "zzz advertise route 100.64.0.0/11"},
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := suspiciousRoutes(c.peers); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("got %v, want %v", got, c.want)
			}
		})
	}
}

func TestParseTSPrefs(t *testing.T) {
	got, ok := parseTSPrefs([]byte(`{"ControlURL":"https://hs.example.com","ShieldsUp":true,"RouteAll":false}`))
	if !ok || got != (tsPrefs{ShieldsUp: true, ControlURL: "https://hs.example.com"}) {
		t.Fatalf("prefs = %+v, %v", got, ok)
	}
	if _, ok := parseTSPrefs([]byte("unknown subcommand")); ok {
		t.Fatal("đọc không được mà vẫn báo ok")
	}
}
