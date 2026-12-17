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
	if !strings.Contains(d.Footer, "10s") {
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
