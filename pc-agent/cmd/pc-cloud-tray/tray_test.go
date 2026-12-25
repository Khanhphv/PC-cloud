package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"pc-agent/internal/traystate"
)

func pixel(p []byte, size, x, y int) (b, g, r, a uint8) {
	i := (y*size + x) * 4
	return p[i], p[i+1], p[i+2], p[i+3]
}

// Màu phải cùng nghĩa với web: cần xử lý không được trùng chờ dọn, offline là màu xám.
func TestLevelColorsMatchWeb(t *testing.T) {
	if levelColor[traystate.LevelAttention] == levelColor[traystate.ViewCleaning] {
		t.Error("cần xử lý và chờ dọn phải khác màu")
	}
	if levelColor[traystate.LevelOffline] != levelColor[traystate.LevelChecking] {
		t.Error("offline phải là màu xám")
	}
}

func TestIconPixels(t *testing.T) {
	for _, size := range []int{16, 20, 24, 32, 48} {
		for level, want := range levelColor {
			p := iconPixels(level, size)
			if len(p) != size*size*4 {
				t.Fatalf("size %d: len %d", size, len(p))
			}
			// tâm chấm trạng thái (12,12 trên lưới 16) phải đúng màu level, đặc hoàn toàn
			c := int(12.0 * float64(size) / 16)
			b, g, r, a := pixel(p, size, c, c)
			if level == traystate.LevelChecking { // vòng rỗng: tâm tối, màu nằm trên vành
				if r == want[0] {
					t.Errorf("checking/%d: tâm phải rỗng", size)
				}
				continue
			}
			if a != 255 || r != want[0] || g != want[1] || b != want[2] {
				t.Errorf("%s/%d: tâm chấm = %d,%d,%d,%d", level, size, r, g, b, a)
			}
			// góc trên trái trong suốt (ngoài màn hình)
			if _, _, _, a := pixel(p, size, 0, 0); a > 64 {
				t.Errorf("%s/%d: góc không trong suốt (a=%d)", level, size, a)
			}
		}
	}
	// level lạ → dùng màu "đang kiểm tra"
	a, b := iconPixels("x", 16), iconPixels(traystate.LevelChecking, 16)
	if string(a) != string(b) {
		t.Error("level lạ phải vẽ như checking")
	}
}

func texts(items []menuItem) (all string, def uintptr) {
	for _, it := range items {
		all += it.Text + "|"
		if it.Default {
			def = it.ID
		}
		sub, _ := texts(it.Sub)
		all += sub
	}
	return
}

func TestTrayMenuPutsTodoFirst(t *testing.T) {
	off := false
	base := traystate.State{AgentID: "pc 1", Account: "1", Login: "https://s.example/pilot/connect#ab", Manage: "https://s.example/owner",
		Terms: "https://s.example/terms"}
	cases := []struct {
		name  string
		edit  func(*traystate.State)
		level string
		def   uintptr
		first string
	}{
		{"bình thường", func(*traystate.State) {}, traystate.LevelReady, actDetails, "Xem chi tiết…"},
		{"chưa kích hoạt", func(s *traystate.State) { s.NeedsLogin, s.Account = true, "" }, traystate.LevelAttention, actLogin, "Kích hoạt PC (đăng nhập Discord)"},
		{"chờ dọn", func(*traystate.State) {}, traystate.ViewCleaning, actClean, "Đã dọn máy, xác nhận trên web…"},
		{"tắt cho thuê", func(s *traystate.State) { s.Enabled = &off }, traystate.LevelReady, actManage, "Bật cho thuê trên web…"},
	}
	for _, c := range cases {
		st := base
		c.edit(&st)
		items := trayMenu(&st, traystate.View{Level: c.level})
		all, def := texts(items)
		if def != c.def || items[3].Text != c.first {
			t.Errorf("%s: mặc định=%d, dòng đầu=%q", c.name, def, items[3].Text)
		}
		if strings.Count(all, "Điều khoản sử dụng") != 1 {
			t.Errorf("%s: mục Điều khoản phải có đúng 1 lần trong Hỗ trợ: %s", c.name, all)
		}
		if strings.Count(all, "đăng nhập Discord")+strings.Count(all, "Đăng nhập lại Discord") != 1 {
			t.Errorf("%s: mục đăng nhập phải có đúng 1 lần: %s", c.name, all)
		}
	}
	// Chưa có dữ liệu agent hoặc link không an toàn: không có mục mở web.
	bad := base
	bad.Manage, bad.Login, bad.Terms = "http://s.example/owner", "", "http://s.example/terms"
	for _, st := range []*traystate.State{nil, &bad} {
		all, _ := texts(trayMenu(st, traystate.View{Level: traystate.ViewCleaning}))
		if strings.Contains(all, "web") || strings.Contains(all, "quản lý") || strings.Contains(all, "Điều khoản") {
			t.Errorf("không được có mục mở web: %s", all)
		}
		for _, b := range dialogButtons(st, traystate.View{Level: traystate.ViewCleaning}) {
			if b.id == actClean || b.id == actManage {
				t.Errorf("không được có nút mở web: %+v", b)
			}
		}
	}
	if b := dialogButtons(&base, traystate.View{Level: traystate.ViewCleaning}); b[0].id != actClean {
		t.Errorf("chờ dọn: nút đầu phải là xác nhận dọn: %+v", b)
	}
	if b := dialogButtons(&base, traystate.View{Level: traystate.ViewCleaning, Passing: true}); b[0].id != actManage {
		t.Errorf("đang ngắt phiên thì chưa mời xác nhận: %+v", b)
	}
}

// Phiên bản phải thấy ngay trong menu, kể cả khi agent chưa chạy; lệch nhau thì hiện cả hai.
func TestTrayMenuShowsVersion(t *testing.T) {
	old := version
	version = "1.2.3"
	t.Cleanup(func() { version = old })
	for _, c := range []struct {
		st   *traystate.State
		want string
	}{
		{&traystate.State{AgentVersion: "1.2.3"}, "Phiên bản 1.2.3"},
		{&traystate.State{AgentVersion: "1.2.4"}, "Phiên bản agent 1.2.4 · tray 1.2.3"},
		{&traystate.State{}, "Phiên bản tray 1.2.3"},
		{nil, "Phiên bản tray 1.2.3"},
	} {
		found := 0
		for _, it := range trayMenu(c.st, traystate.View{}) {
			if it.Text == c.want && it.Disabled {
				found++
			}
		}
		if found != 1 {
			t.Errorf("menu phải có đúng 1 dòng %q, có %d", c.want, found)
		}
	}
}

func TestBuildDialog(t *testing.T) {
	now := time.Unix(1000, 0)
	d := buildDialog(nil, traystate.View{Level: traystate.LevelChecking}, now)
	if d.Instruction != "Đang kiểm tra" || !strings.Contains(d.Content, "Chưa đọc được") {
		t.Fatalf("nil state: %+v", d)
	}
	st := &traystate.State{Name: "PC1", AgentID: "pc1-abc", AgentVersion: "1.0", Account: "owner", Updated: 990,
		Checks: []traystate.Check{
			{Label: "Sunshine", Level: traystate.CheckOK, Detail: "Đang chạy", Hint: "không hiện"},
			{Label: "Windows Firewall", Level: traystate.CheckFail, Detail: "Đang chặn", Hint: "Tắt rule Block"},
		}}
	d = buildDialog(st, traystate.View{Level: traystate.LevelAttention, Detail: "Cần xử lý · Tắt rule Block"}, now)
	if d.Instruction != "Cần xử lý" {
		t.Errorf("instruction: %q", d.Instruction)
	}
	for _, want := range []string{"✔  Sunshine: Đang chạy", "✖  Windows Firewall: Đang chặn", "→ Tắt rule Block"} {
		if !strings.Contains(d.Content, want) {
			t.Errorf("content thiếu %q:\n%s", want, d.Content)
		}
	}
	if strings.Count(d.Content, "Tắt rule Block") != 1 || strings.HasPrefix(d.Content, "Cần xử lý") {
		t.Errorf("lời khuyên bị lặp:\n%s", d.Content)
	}
	d = buildDialog(st, traystate.View{Level: traystate.LevelAttention, Detail: "Cần xử lý · Đăng nhập Discord"}, now)
	if !strings.HasPrefix(d.Content, "Đăng nhập Discord\n") {
		t.Errorf("lời khuyên riêng phải ở đầu:\n%s", d.Content)
	}
	if strings.Contains(d.Content, "không hiện") {
		t.Error("hint của mục OK không được hiện")
	}
	if !strings.Contains(d.Expanded, "pc1-abc") || !strings.Contains(d.Expanded, "owner") {
		t.Errorf("expanded: %s", d.Expanded)
	}
	if old := buildDialog(st, traystate.View{Level: traystate.LevelOffline}, now.Add(time.Minute)); !strings.Contains(old.Content, "đã cũ") {
		t.Errorf("dữ liệu cũ phải được đánh dấu:\n%s", old.Content)
	}
	if strings.Contains(d.Content, "đã cũ") {
		t.Errorf("dữ liệu mới không được đánh dấu cũ")
	}
	if !strings.Contains(d.Footer, "10s") || !strings.Contains(d.Footer, "Agent 1.0 ") {
		t.Errorf("footer: %s", d.Footer)
	}
}

func TestReadStateAndLogTail(t *testing.T) {
	dir := t.TempDir()
	if readState(statePath(dir)) != nil {
		t.Fatal("chưa có file phải trả nil")
	}
	os.MkdirAll(filepath.Dir(statePath(dir)), 0o755)
	os.WriteFile(statePath(dir), []byte("{hỏng"), 0o644)
	if readState(statePath(dir)) != nil {
		t.Fatal("file hỏng phải trả nil")
	}
	os.WriteFile(statePath(dir), []byte(`{"name":"PC1","status":"Sẵn sàng","updated":5}`), 0o644)
	if st := readState(statePath(dir)); st == nil || st.Name != "PC1" || st.Updated != 5 {
		t.Fatalf("state: %+v", st)
	}

	var sb strings.Builder
	for i := 0; i < 5000; i++ {
		sb.WriteString("dòng log số ")
		sb.WriteString(strings.Repeat("x", 10))
		sb.WriteString("\r\n")
	}
	sb.WriteString("cuối cùng\r\n")
	os.WriteFile(logPath(dir), []byte(sb.String()), 0o644)
	lines := readLogTail(logPath(dir))
	if len(lines) != logTailLines || lines[len(lines)-1] != "cuối cùng" {
		t.Fatalf("tail: %d dòng, cuối %q", len(lines), lines[len(lines)-1])
	}
	if readLogTail(filepath.Join(dir, "không-có.log")) != nil {
		t.Fatal("không có file phải trả nil")
	}
}
