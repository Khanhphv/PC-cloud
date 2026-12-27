package traystate

import (
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"pc-agent/internal/proto"
)

func healthyHost() *proto.HostStatus {
	return &proto.HostStatus{
		Supported: true, Elevated: true, Hostname: "DESKTOP-1", Stage: "ready",
		Sunshine:  proto.SunshineStatus{Installed: true, Running: true, APIOK: true, Version: "2026.1210.14002"},
		Firewall:  proto.FirewallStatus{Checked: true, Open: true, Profiles: []string{"Private"}},
		Tailscale: proto.TailscaleStatus{Installed: true, IP: "100.64.0.2"},
	}
}

func check(t *testing.T, st State, id string) Check {
	t.Helper()
	for _, c := range st.Checks {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("không có check %q trong %+v", id, st.Checks)
	return Check{}
}

func TestComposeLevels(t *testing.T) {
	cases := []struct {
		name   string
		in     Inputs
		level  string
		advice string // chuỗi con mong đợi trong Advice
	}{
		{"chưa kết nối", Inputs{Conn: ConnConnecting, Host: healthyHost()}, LevelChecking, ""},
		{"chưa có host status", Inputs{Conn: ConnConnected}, LevelChecking, ""},
		{"mất kết nối", Inputs{Conn: ConnDisconnected, Host: healthyHost()}, LevelOffline, "Internet"},
		{"bình thường", Inputs{Conn: ConnConnected, Host: healthyHost()}, LevelReady, ""},
		{"firewall chặn", Inputs{Conn: ConnConnected, Host: func() *proto.HostStatus {
			h := healthyHost()
			h.Firewall.Open, h.Firewall.Blocking = false, []string{"x"}
			return h
		}()}, LevelAttention, "Firewall"},
		{"firewall tắt trên máy cho thuê", Inputs{Conn: ConnConnected, Host: func() *proto.HostStatus {
			h := healthyHost()
			h.Stage, h.Error = "error", "Windows Firewall đang tắt (Public)"
			return h
		}()}, LevelAttention, "Bật Windows Firewall"},
		{"thiếu quyền admin", Inputs{Conn: ConnConnected, Host: func() *proto.HostStatus {
			h := healthyHost()
			h.Stage = "need_admin"
			return h
		}()}, LevelAttention, "Administrator"},
	}
	for _, c := range cases {
		st := Compose(c.in)
		if st.Level != c.level || st.Status != StatusText(c.level) {
			t.Errorf("%s: level=%q status=%q, muốn %q", c.name, st.Level, st.Status, c.level)
		}
		if !strings.Contains(st.Advice, c.advice) {
			t.Errorf("%s: advice=%q, muốn chứa %q", c.name, st.Advice, c.advice)
		}
		if st.Schema != SchemaVersion {
			t.Errorf("%s: schema=%d", c.name, st.Schema)
		}
	}
}

func TestComposeMergesServerStatus(t *testing.T) {
	srv := &ServerStatus{Status: "Cần xử lý", Advice: "Đăng nhập Discord để liên kết PC.", Name: "PC phòng khách", Account: "owner#1", LoginResult: "denied", LoginUpdated: 7}
	st := Compose(Inputs{Pilot: true, Conn: ConnConnected, Host: healthyHost(), Server: srv})
	if st.Level != LevelAttention || st.Advice != srv.Advice {
		t.Fatalf("server nặng hơn phải thắng: %+v", st)
	}
	if st.Name != "PC phòng khách" || st.Account != "owner#1" || st.LoginResult != "denied" || st.LoginUpdated != 7 {
		t.Fatalf("thiếu field từ server: %+v", st)
	}

	// Server báo sẵn sàng nhưng local thấy firewall chặn → local thắng.
	h := healthyHost()
	h.Firewall.Open = false
	st = Compose(Inputs{Pilot: true, Conn: ConnConnected, Host: h, Server: &ServerStatus{Status: "Sẵn sàng"}})
	if st.Level != LevelAttention || !strings.Contains(st.Advice, "Firewall") {
		t.Fatalf("local nặng hơn phải thắng: %+v", st)
	}

	// Đã mất kết nối: trạng thái server cũ không còn giá trị nhưng tài khoản vẫn giữ.
	st = Compose(Inputs{Pilot: true, Conn: ConnDisconnected, Host: healthyHost(), Server: srv})
	if st.Level != LevelOffline || st.Account != "owner#1" {
		t.Fatalf("mất kết nối: %+v", st)
	}
}

// Vừa bật máy: Sunshine có thể chưa lên nên server báo "Cần xử lý", agent thì chưa kiểm tra xong.
// Chờ kết quả lần kiểm tra đầu thay vì báo lỗi rồi báo sẵn sàng ngay sau đó.
func TestComposeWaitsForFirstHostCheck(t *testing.T) {
	notReady := ServerStatus{Status: "Cần xử lý", Advice: "Kiểm tra Sunshine", Account: "owner#1"}
	if st := Compose(Inputs{Pilot: true, Conn: ConnConnected, Server: &notReady}); st.Level != LevelChecking || st.Advice != "" {
		t.Fatalf("chưa kiểm tra xong: %+v", st)
	}
	if st := Compose(Inputs{Pilot: true, Conn: ConnConnected, Host: healthyHost(), Server: &notReady}); st.Level != LevelAttention {
		t.Fatalf("kiểm tra xong mà server vẫn báo lỗi thì phải hiện: %+v", st)
	}
	// Việc chủ máy phải làm, không phụ thuộc Sunshine: hiện ngay.
	unlinked, dirty := notReady, notReady
	unlinked.Account = ""
	dirty.Phase = "dirty"
	for _, s := range []ServerStatus{unlinked, dirty} {
		if st := Compose(Inputs{Pilot: true, Conn: ConnConnected, Server: &s}); st.Level != LevelAttention {
			t.Errorf("phải hiện ngay: %+v", st)
		}
	}
}

func TestChecks(t *testing.T) {
	st := Compose(Inputs{Conn: ConnConnected})
	if c := check(t, st, "sunshine"); c.Level != CheckPending {
		t.Errorf("chưa có host: %+v", c)
	}

	h := healthyHost()
	h.Sunshine.PairedClients = 2
	h.Tailscale = proto.TailscaleStatus{}
	h.SecuritySoftware = []string{"Kaspersky"}
	st = Compose(Inputs{Conn: ConnConnected, Host: h})
	if c := check(t, st, "sunshine"); c.Level != CheckOK || !strings.Contains(c.Detail, "2026.1210.14002") || !strings.Contains(c.Detail, "2 thiết bị") {
		t.Errorf("sunshine: %+v", c)
	}
	if c := check(t, st, "tailscale"); c.Level != CheckSkip {
		t.Errorf("tailscale chưa cài phải là skip: %+v", c)
	}
	if c := check(t, st, "security"); c.Level != CheckWarn || !strings.Contains(c.Detail, "Kaspersky") {
		t.Errorf("security: %+v", c)
	}
	if st.Level != LevelReady {
		t.Errorf("warn không được làm đổi level: %s", st.Level)
	}

	h = healthyHost()
	h.Tailscale.ShieldsUp = true
	if c := check(t, Compose(Inputs{Conn: ConnConnected, Host: h}), "tailscale"); c.Level != CheckFail || c.Hint == "" {
		t.Errorf("shields up: %+v", c)
	}

	h = healthyHost()
	h.Sunshine.Running = false
	if c := check(t, Compose(Inputs{Conn: ConnConnected, Host: h}), "sunshine"); c.Level != CheckFail {
		t.Errorf("sunshine không chạy: %+v", c)
	}

	h = healthyHost()
	h.Stage, h.Error = "error", "nâng cấp Sunshine lỗi: 1638"
	if c := check(t, Compose(Inputs{Conn: ConnConnected, Host: h}), "sunshine"); c.Level != CheckFail || !strings.Contains(c.Detail, "1638") {
		t.Errorf("lỗi nâng cấp: %+v", c)
	}

	h = healthyHost()
	h.Stage, h.Error = "error", "Windows Firewall đang chặn port stream của Sunshine"
	h.Firewall.Open = false
	st = Compose(Inputs{Conn: ConnConnected, Host: h})
	if c := check(t, st, "sunshine"); c.Level != CheckOK {
		t.Errorf("lỗi firewall không được tính vào sunshine: %+v", c)
	}

	h = healthyHost()
	h.Stage, h.Firewall = "disabled", proto.FirewallStatus{}
	if c := check(t, Compose(Inputs{Conn: ConnConnected, Host: h}), "firewall"); c.Level != CheckSkip {
		t.Errorf("sunshine off thì firewall không áp dụng: %+v", c)
	}

	st = Compose(Inputs{Conn: ConnDisconnected, ConnError: "dial tcp: timeout"})
	if c := check(t, st, "server"); c.Level != CheckFail || !strings.Contains(c.Detail, "timeout") {
		t.Errorf("server: %+v", c)
	}
}

func TestRedact(t *testing.T) {
	ts := "2026/12/17 10:00:00 "
	lines := []string{
		ts + "sunshine: [DEV] tài khoản quản trị: user=pcagent pass=abc123",
		ts + "kết nối https://server.example:8443/pilot/connect#deadbeefdeadbeefdeadbeefdeadbeef",
		ts + "Authorization: Bearer xyz",
		ts + "tailscale up --auth-key tskey-auth-abc",
		ts + "claim 0123456789abcdef0123456789abcdef0123",
		ts + "GET https://x.example/a?code=qwerty ok",
		"",
		ts + "host: stage=ready",
	}
	out := strings.Join(RedactLines(lines), "\n")
	for _, bad := range []string{"abc123", "deadbeef", "xyz", "tskey", "0123456789abcdef0123", "qwerty"} {
		if strings.Contains(out, bad) {
			t.Errorf("lọt %q:\n%s", bad, out)
		}
	}
	if !strings.Contains(out, "host: stage=ready") || !strings.Contains(out, "đã ẩn 3 dòng") {
		t.Errorf("kết quả lọc sai:\n%s", out)
	}
}

func TestDiagnosticsExcludesLinks(t *testing.T) {
	st := Compose(Inputs{AgentVersion: "1.2.3", AgentID: "desktop-abc", Conn: ConnConnected, Host: healthyHost()})
	st.Login = "https://server.example/pilot/connect#cafebabecafebabecafebabecafebabe"
	st.Manage = "https://server.example/owner"
	st.Updated = 100
	var tr Tracker
	v := tr.Present(&st, time.Unix(110, 0))
	d := Diagnostics(st, v, []string{"line1", "pass=zzz"}, time.Unix(110, 0))
	for _, bad := range []string{"cafebabe", "/owner", "pass=zzz"} {
		if strings.Contains(d, bad) {
			t.Errorf("chẩn đoán lọt %q:\n%s", bad, d)
		}
	}
	for _, want := range []string{"1.2.3", "desktop-abc", "Sunshine", "line1", "Sẵn sàng"} {
		if !strings.Contains(d, want) {
			t.Errorf("chẩn đoán thiếu %q:\n%s", want, d)
		}
	}
}

func TestTailLines(t *testing.T) {
	got := TailLines("cut-off\r\na\nb\nc\n\n", 2, true)
	if strings.Join(got, ",") != "b,c" {
		t.Fatalf("got %v", got)
	}
	got = TailLines("a\nb", 5, false)
	if strings.Join(got, ",") != "a,b" {
		t.Fatalf("got %v", got)
	}
}

func TestPresentAndLoginTracking(t *testing.T) {
	var tr Tracker
	now := time.Unix(1000, 0)
	if v := tr.Present(nil, now); v.Level != LevelChecking || !strings.Contains(v.Detail, "chờ agent") {
		t.Fatalf("chưa có file: %+v", v)
	}

	st := &State{Name: "PC1", Status: "Cần xử lý", Advice: "Đăng nhập Discord để liên kết PC.", Updated: 1000, LoginResult: "cancelled", LoginUpdated: 5}
	if v := tr.Present(st, now); v.Level != LevelAttention || v.Title != "PC1" {
		t.Fatalf("schema cũ (không có level) phải suy từ status: %+v", v)
	}

	tr.StartLogin(st, now)
	if v := tr.Present(st, now.Add(10*time.Second)); !strings.Contains(v.Detail, "Đang chờ đăng nhập") {
		t.Fatalf("đang chờ: %+v", v)
	}
	// Kết quả đăng nhập cũ (trước khi bấm) không được tính.
	st2 := *st
	st2.LoginResult, st2.LoginUpdated = "denied", 6
	st2.Updated = 1020
	if v := tr.Present(&st2, now.Add(20*time.Second)); !strings.Contains(v.Detail, "thu hồi quyền chủ máy") {
		t.Fatalf("bị từ chối: %+v", v)
	}
	// Thông báo đăng nhập còn giữ cho tới khi có tài khoản.
	st2.Updated = 1030
	if v := tr.Present(&st2, now.Add(30*time.Second)); !strings.Contains(v.Detail, "thu hồi quyền chủ máy") {
		t.Fatalf("giữ thông báo: %+v", v)
	}
	st2.Account = "owner#1"
	if v := tr.Present(&st2, now.Add(30*time.Second)); v.Title != "PC1 · owner#1" || strings.Contains(v.Detail, "quyền chủ máy") {
		t.Fatalf("đã liên kết: %+v", v)
	}

	// Hết hạn chờ.
	tr = Tracker{}
	tr.StartLogin(st, now)
	st3 := *st
	st3.Updated = 1000 + 200
	if v := tr.Present(&st3, now.Add(200*time.Second)); !strings.Contains(v.Detail, "chưa hoàn tất") {
		t.Fatalf("hết hạn chờ: %+v", v)
	}

	// File cũ quá StaleAfter giây (tray đã chạy từ trước khi file cũ đi → không còn grace).
	tr = Tracker{}
	tr.Present(st, now)
	if v := tr.Present(st, now.Add((StaleAfter+1)*time.Second)); v.Level != LevelOffline || !strings.Contains(v.Detail, "không phản hồi") {
		t.Fatalf("stale: %+v", v)
	}
}

func TestNotify(t *testing.T) {
	var tr Tracker
	if n := tr.Notify(View{Level: LevelChecking}); n.Title != "" {
		t.Fatal("checking không báo")
	}
	if n := tr.Notify(View{Level: LevelReady}); n.Title != "" {
		t.Fatal("lần đầu sẵn sàng không báo")
	}
	if n := tr.Notify(View{Level: LevelReady}); n.Title != "" {
		t.Fatal("không đổi level không báo")
	}
	if n := tr.Notify(View{Level: LevelChecking}); n.Title != "" {
		t.Fatal("checking không báo")
	}
	if n := tr.Notify(View{Level: LevelAttention, Detail: "x"}); !n.Warning || n.Text != "x" {
		t.Fatalf("cần xử lý phải báo: %+v", n)
	}
	if n := tr.Notify(View{Level: LevelReady}); n.Title == "" || n.Warning {
		t.Fatalf("hồi phục phải báo: %+v", n)
	}
	var tr2 Tracker
	if n := tr2.Notify(View{Level: LevelOffline, Detail: "y"}); !n.Warning {
		t.Fatalf("lần đầu mà lỗi thì báo: %+v", n)
	}
}

func TestSafeLink(t *testing.T) {
	for raw, want := range map[string]bool{
		"https://server.example/owner":         true,
		"https://server.example:8443/p#abc":    true,
		"http://server.example/owner":          false,
		"file:///C:/Windows/System32/calc.exe": false,
		"https://user:pw@server.example/":      false,
		"https://server.example/\" & calc":     false,
		"https://":                             false,
	} {
		if got := SafeLink(raw); got != want {
			t.Errorf("SafeLink(%q)=%v", raw, got)
		}
	}
}

func TestStartupGraceForOldStateFile(t *testing.T) {
	var tr Tracker
	start := time.Unix(10_000, 0)
	old := &State{Name: "PC1", Level: LevelReady, Status: "Sẵn sàng", Updated: 9_000} // từ phiên trước
	v := tr.Present(old, start)
	if v.Level != LevelChecking || !strings.Contains(v.Detail, "chờ agent") {
		t.Fatalf("vừa đăng nhập, file cũ: %+v", v)
	}
	if n := tr.Notify(v); n.Title != "" {
		t.Fatalf("không được báo mất kết nối lúc khởi động: %+v", n)
	}
	// Quá thời gian chờ mà agent vẫn không ghi → báo thật.
	if v = tr.Present(old, start.Add(StartupGrace+time.Second)); v.Level != LevelOffline {
		t.Fatalf("hết grace: %+v", v)
	}
	// Agent ghi được rồi mới chết → không được grace nữa.
	var tr2 Tracker
	tr2.Present(&State{Updated: 10_000, Level: LevelReady}, start)
	if v = tr2.Present(&State{Updated: 10_000, Level: LevelReady}, start.Add(60*time.Second)); v.Level != LevelOffline {
		t.Fatalf("file mới rồi stale phải offline: %+v", v)
	}
}

func TestTooltipUTF16Limit(t *testing.T) {
	long := strings.Repeat("😀", 100) // mỗi emoji 2 đơn vị UTF-16
	tip := tooltip("PC Cloud", long)
	if n := len(utf16.Encode([]rune(tip))); n > 127 {
		t.Fatalf("tooltip %d đơn vị UTF-16", n)
	}
	if !strings.HasSuffix(tip, "…") {
		t.Fatal("phải có dấu …")
	}
	if tooltip("PC Cloud", "ngắn") != "PC Cloud\nngắn" {
		t.Fatal("chuỗi ngắn không được cắt")
	}
}

func TestRedactMoreCases(t *testing.T) {
	out := strings.Join(RedactLines([]string{
		"2026/12/17 10:00:00 pc-agent 0.3.0, server=wss://server.example:8443/ws?k=zzz#frag",
		"2026/12/17 10:00:01 Task Scheduler từ chối: exit 1 token=abc",
		"dòng output nối tiếp chứa bí mật xyz",
		"2026/12/17 10:00:02 bình thường",
	}), "\n")
	for _, bad := range []string{"zzz", "frag", "xyz", "abc"} {
		if strings.Contains(out, bad) {
			t.Errorf("lọt %q:\n%s", bad, out)
		}
	}
	if !strings.Contains(out, "wss://server.example:8443/ws?[ẩn]") || !strings.Contains(out, "bình thường") || !strings.Contains(out, "đã ẩn 2 dòng") {
		t.Errorf("kết quả:\n%s", out)
	}

	st := State{Checks: []Check{{Label: "Sunshine", Level: CheckFail, Detail: "đặt tài khoản (--creds): pcagent hunter2"}}}
	d := Diagnostics(st, View{Detail: "Cần xử lý"}, nil, time.Unix(0, 0))
	if strings.Contains(d, "hunter2") || !strings.Contains(d, "đã ẩn") {
		t.Errorf("chi tiết check nhạy cảm phải bị ẩn:\n%s", d)
	}
}

func TestComposePendingActivation(t *testing.T) {
	st := Compose(Inputs{AgentID: "pc-1", Pilot: true, Conn: ConnConnecting, Pending: true,
		Server: &ServerStatus{Account: "old", LoginResult: "cancelled", LoginUpdated: 3}})
	if !st.NeedsLogin || st.Level != LevelAttention || st.Advice != ActivationAdvice || st.Account != "" {
		t.Fatalf("PC chưa kích hoạt: %+v", st)
	}
	if st.LoginResult != "cancelled" || st.Checks[0].Level != CheckWarn || st.Checks[0].Detail != "Chờ kích hoạt" {
		t.Fatalf("kết quả đăng nhập/mục server: %+v", st)
	}
	if st := Compose(Inputs{AgentID: "pc-1", Conn: ConnConnected}); st.NeedsLogin {
		t.Fatalf("đã kích hoạt: %+v", st)
	}
}

func TestSessionShownFromPhase(t *testing.T) {
	now := time.Unix(1000, 0)
	off := false
	server := func(phase string) *ServerStatus {
		status := "Sẵn sàng"
		if phase == "dirty" {
			status = "Cần xử lý"
		}
		return &ServerStatus{Status: status, Phase: phase, Until: now.UnixMilli() + 43*60_000 + 10, Attempt: "7f3a9c0e21b4ffff"}
	}
	present := func(in Inputs) (State, View) {
		in.Conn, in.Pilot = ConnConnected, true
		st := Compose(in)
		st.Updated = now.Unix()
		var tr Tracker
		return st, tr.Present(&st, now)
	}
	for _, c := range []struct{ phase, level, view, detail string }{
		{"", LevelReady, LevelReady, "Sẵn sàng"},
		{"armed", LevelReady, ViewRented, "Đang thuê · chờ người thuê vào máy"},
		{"running", LevelReady, ViewRented, "Đang thuê · còn 43 phút"},
		{"cleanup", LevelReady, ViewCleaning, "Chờ dọn · đang ngắt phiên"},
		{"dirty", LevelAttention, ViewCleaning, "Chờ dọn · kiểm tra desktop rồi xác nhận trên web"},
	} {
		st, v := present(Inputs{Host: healthyHost(), Server: server(c.phase)})
		if st.Level != c.level || v.Level != c.view || v.Detail != c.detail {
			t.Errorf("%q: state=%s (tray cũ phải đọc được), view=%s %q", c.phase, st.Level, v.Level, v.Detail)
		}
	}
	// Lỗi trên máy nặng hơn trạng thái thuê.
	broken := healthyHost()
	broken.Sunshine.Running = false
	for _, phase := range []string{"running", "dirty"} {
		if _, v := present(Inputs{Host: broken, Server: server(phase)}); v.Level != LevelAttention || !strings.Contains(v.Detail, "Sunshine") {
			t.Errorf("%s: lỗi Sunshine phải được ưu tiên: %+v", phase, v)
		}
	}
	// Mất kết nối: không giữ phase cũ.
	st := Compose(Inputs{Conn: ConnDisconnected, Host: healthyHost(), Server: server("running")})
	if st.Phase != "" || st.Until != 0 {
		t.Errorf("mất kết nối phải bỏ phase: %+v", st)
	}
	// Agent ngừng ghi file khi đang thuê.
	st, _ = present(Inputs{Host: healthyHost(), Server: server("running")})
	st.Updated = now.Unix() - StaleAfter - 1
	tr := Tracker{started: now.Add(-time.Hour)}
	if v := tr.Present(&st, now); v.Level != LevelOffline || v.Until != 0 {
		t.Errorf("agent không phản hồi: %+v", v)
	}
	if _, v := present(Inputs{Host: healthyHost(), Server: &ServerStatus{Status: "Sẵn sàng", Enabled: &off}}); v.Level != LevelReady || !strings.Contains(v.Detail, "đang tắt cho thuê") {
		t.Errorf("tắt cho thuê: %+v", v)
	}
	if LevelOf("Offline") != LevelOffline || LevelOf("Mất kết nối") != LevelOffline {
		t.Error("phải nhận cả chữ mới lẫn chữ cũ của trạng thái offline")
	}
	if LevelOf("Đang thuê") != "" {
		t.Error("mức chỉ để hiển thị không được đi vào state.json")
	}
}

// Tự dọn thì không giục chủ máy; chủ máy phải tự dọn (tắt tự dọn) thì phải báo.
func TestAutoCleanShownInTray(t *testing.T) {
	now := time.Unix(1000, 0)
	tr := Tracker{notified: ViewRented}
	present := func(code string) View {
		st := Compose(Inputs{Conn: ConnConnected, Pilot: true, Host: healthyHost(),
			Server: &ServerStatus{Status: "Cần xử lý", Phase: "dirty", AdviceCode: code}})
		st.Updated = now.Unix()
		return tr.Present(&st, now)
	}
	v := present(CodeAutoCleaning)
	if v.Level != ViewCleaning || !v.Passing || !strings.Contains(v.Detail, "tự dọn") {
		t.Fatalf("đang tự dọn: %+v", v)
	}
	if n := tr.Notify(v); n.Title != "" {
		t.Fatalf("đang tự dọn mà vẫn giục: %+v", n)
	}
	v = present("clean_desktop")
	if v.Passing || !strings.Contains(v.Detail, "xác nhận trên web") {
		t.Fatalf("chờ chủ máy dọn: %+v", v)
	}
	if n := tr.Notify(v); !n.Warning {
		t.Fatalf("chờ dọn phải báo chủ máy: %+v", n)
	}
}

// Máy vẫn "Sẵn sàng" nhưng server có lời nhắc (chủ máy đang dùng nên tạm ẩn, lần tự dọn trước còn sót):
// tray phải hiện, và không bật thông báo mỗi lần chủ máy chạm chuột.
func TestReadyAdviceShownWithoutNotification(t *testing.T) {
	now := time.Unix(1000, 0)
	var tr Tracker
	present := func(host *proto.HostStatus, advice, code string) (State, View) {
		st := Compose(Inputs{Conn: ConnConnected, Pilot: true, Host: host,
			Server: &ServerStatus{Status: "Sẵn sàng", Account: "chủ", Advice: advice, AdviceCode: code}})
		st.Updated = now.Unix()
		return st, tr.Present(&st, now)
	}
	_, v := present(healthyHost(), "", "")
	tr.Notify(v)
	st, v := present(healthyHost(), "Đang có người dùng PC nên tạm ẩn với khách thuê.", "in_use")
	if st.Level != LevelReady || !strings.Contains(v.Detail, "tạm ẩn với khách thuê") {
		t.Fatalf("lời nhắc của server bị mất: %+v %+v", st, v)
	}
	if n := tr.Notify(v); n.Title != "" {
		t.Fatalf("chỉ là lời nhắc, không bật thông báo: %+v", n)
	}
	// Agent tự thấy lỗi thì lỗi đó vẫn đứng trước.
	broken := healthyHost()
	broken.Sunshine.Running = false
	st, _ = present(broken, "Đang có người dùng PC nên tạm ẩn với khách thuê.", "in_use")
	if st.Level != LevelAttention || strings.Contains(st.Advice, "tạm ẩn") {
		t.Fatalf("lỗi trên máy phải đứng trước: %+v", st)
	}
}

func TestNotifySession(t *testing.T) {
	var tr Tracker
	tr.Notify(View{Level: LevelReady})
	if n := tr.Notify(View{Level: ViewRented, Passing: true}); n.Title != "" {
		t.Fatalf("mới giữ máy chưa báo: %+v", n)
	}
	until := time.Date(2026, 12, 18, 12, 2, 0, 0, time.Local)
	if n := tr.Notify(View{Level: ViewRented, Until: until.UnixMilli()}); !strings.Contains(n.Text, "12:02") || n.Warning {
		t.Fatalf("bắt đầu phiên: %+v", n)
	}
	if n := tr.Notify(View{Level: ViewRented}); n.Title != "" {
		t.Fatalf("đang thuê không báo lại: %+v", n)
	}
	tr.Notify(View{Level: ViewCleaning, Passing: true})
	if n := tr.Notify(View{Level: ViewCleaning}); !strings.Contains(n.Title, "hãy dọn máy") {
		t.Fatalf("cần dọn: %+v", n)
	}
	if n := tr.Notify(View{Level: LevelReady}); n.Title == "" {
		t.Fatal("dọn xong phải báo sẵn sàng")
	}
}

func TestManageLink(t *testing.T) {
	st := &State{AgentID: "pc 1&x", Manage: "https://s.example/owner"}
	if got := ManageLink(st, true); got != "https://s.example/owner?pc=pc+1%26x&action=clean" || !SafeLink(got) {
		t.Error(got)
	}
	if got := ManageLink(&State{Manage: st.Manage}, true); got != st.Manage {
		t.Error("không có mã máy thì mở trang chung: " + got)
	}
	if ManageLink(&State{AgentID: "a", Manage: "file:///c"}, false) != "" || ManageLink(nil, false) != "" {
		t.Error("link không an toàn phải rỗng")
	}
}
