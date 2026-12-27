package cleanup

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// Junction không cần quyền gì để tạo nên là thứ khách dùng được, khác với symlink.
func link(t *testing.T, target, path string) {
	t.Helper()
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", path, target).CombinedOutput(); err != nil {
		t.Fatalf("mklink: %v %s", err, out)
	}
}

func TestWindowsProcesses(t *testing.T) {
	sys := newSystem()
	cmd := exec.Command("ping", "-n", "60", "127.0.0.1")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	find := func(pid int) *process {
		all, err := sys.processes()
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range all {
			if p.PID == uint32(pid) {
				return &p
			}
		}
		return nil
	}
	self, child := find(os.Getpid()), find(cmd.Process.Pid)
	if self == nil || self.PID != sys.self() {
		t.Fatalf("self = %+v", self)
	}
	if child == nil || child.Parent != uint32(os.Getpid()) || child.Created < self.Created {
		t.Fatalf("child = %+v", child)
	}
	stale := *child
	stale.Created--
	if sys.kill(stale) == nil {
		t.Fatal("đóng nhầm tiến trình dùng lại PID")
	}
	if err := sys.kill(*child); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	for i := 0; find(cmd.Process.Pid) != nil; i++ {
		if i == 50 {
			t.Fatal("tiến trình vẫn còn")
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func TestWindowsLocations(t *testing.T) {
	sys := newSystem()
	folders, err := sys.folders()
	if err != nil || len(folders) < 10 {
		t.Fatalf("folders = %v, %v", folders, err)
	}
	for _, f := range folders {
		if f.Err != nil || !filepath.IsAbs(f.Path) {
			t.Errorf("%s: %q, %v", f.Label, f.Path, f.Err)
		}
	}
	logins, err := sys.logins()
	if err != nil || len(logins) == 0 {
		t.Fatalf("logins = %v, %v", logins, err)
	}
	if _, err := sys.userSteam(); err != nil {
		t.Fatal(err)
	}
	if _, err := sys.registryLogins(); err != nil {
		t.Fatal(err)
	}
	if _, err := sys.autoruns(); err != nil {
		t.Fatal(err)
	}
}

func TestWindowsAutoruns(t *testing.T) {
	const path = `Software\pc-agent-cleanup-test`
	key, _, err := registry.CreateKey(registry.CURRENT_USER, path, registry.ALL_ACCESS)
	if err != nil {
		t.Fatal(err)
	}
	defer registry.DeleteKey(registry.CURRENT_USER, path)
	defer key.Close()
	if err := key.SetExpandStringValue("cũ", `%TEMP%\a.exe`); err != nil {
		t.Fatal(err)
	}
	sys := newSystem()
	before, err := readAutoruns([]string{`HKCU\` + path})
	if err != nil || len(before) != 1 {
		t.Fatalf("before = %v, %v", before, err)
	}
	id := `HKCU\` + path + "|cũ"
	old := before[id]
	if err := key.SetStringValue("cũ", "b.exe"); err != nil {
		t.Fatal(err)
	}
	if err := key.SetStringValue("mới", "c.exe"); err != nil {
		t.Fatal(err)
	}
	if err := sys.setAutorun(id, &old); err != nil {
		t.Fatal(err)
	}
	if err := sys.setAutorun(`HKCU\`+path+"|mới", nil); err != nil {
		t.Fatal(err)
	}
	after, err := readAutoruns([]string{`HKCU\` + path})
	if err != nil || len(after) != 1 || after[id] != old {
		t.Fatalf("after = %v, %v; muốn %v", after, err, old)
	}
}

func TestWindowsKeep(t *testing.T) {
	keep := (&windowsSystem{windowsDir: `C:\Windows`, programs: `C:\Program Files`, agentDir: `D:\agent`}).keep()
	for path, want := range map[string]bool{
		`C:\Windows\explorer.exe`:                              true,
		`C:\WINDOWS\System32\RuntimeBroker.exe`:                true,
		`C:\Windows\SystemApps\Shell\StartMenu.exe`:            true,
		`C:\Windows\System32\WindowsPowerShell\powershell.exe`: false,
		`C:\Users\a\explorer.exe`:                              false,
		`C:\Windows\Temp\svchost.exe`:                          false,
		`C:\Windows\System32\Tasks\dllhost.exe`:                false,
		`C:\Program Files\Sunshine\sunshine.exe`:               true,
		`C:\Program Files\Sunshine2\x.exe`:                     false,
		`C:\Program Files\Tailscale\tailscale-ipn.exe`:         true,
		`D:\agent\pc-cloud-tray.exe`:                           true,
		`C:\Windows\System32\DriverStore\FileRepository\nv_dispi.inf_amd64_1\Display.NvContainer\NVDisplay.Container.exe`: true,
	} {
		if keep(path) != want {
			t.Errorf("%s: muốn %v", path, want)
		}
	}
}

// Đường dẫn đi vòng qua junction hoặc tên ngắn phải bị từ chối, nếu không khách trỏ được Desktop vào Program Files.
func TestWindowsCheckVolume(t *testing.T) {
	dir := t.TempDir()
	dir, err := realPath(dir) // thư mục tạm của CI có thể viết bằng tên ngắn
	if err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "that")
	if err := os.MkdirAll(filepath.Join(target, "con"), 0o755); err != nil {
		t.Fatal(err)
	}
	link(t, target, filepath.Join(dir, "vong"))
	for path, ok := range map[string]bool{
		target:                                true,
		filepath.Join(target, "chua-co", "x"): true,
		filepath.Join(dir, "vong"):            false,
		filepath.Join(dir, "vong", "con"):     false,
		filepath.Join(dir, "vong", "chua-co"): false,
		`\\localhost\share\x`:                 false,
	} {
		if err := checkVolume(path); (err == nil) != ok {
			t.Errorf("%s: %v", path, err)
		}
	}
}

func TestWindowsFileIDKeepsTrailingDot(t *testing.T) {
	dir := t.TempDir()
	path := `\\?\` + filepath.Join(dir, "x") + "."
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(path)
	id, born, err := fileID(filepath.Join(dir, "x") + ".")
	if err != nil || id == "" || time.Since(born) > time.Hour || time.Since(born) < -time.Hour {
		t.Fatalf("id = %q, born = %v, err = %v", id, born, err)
	}
}

func TestWindowsProcessOwners(t *testing.T) {
	sid, err := currentSID()
	if err != nil {
		t.Fatal(err)
	}
	owners := processOwners()
	if owners[uint32(os.Getpid())] != sid {
		t.Fatalf("chủ tiến trình test = %q, muốn %q", owners[uint32(os.Getpid())], sid)
	}
	system := 0
	for _, owner := range owners {
		if owner == "S-1-5-18" {
			system++
		}
	}
	if system == 0 {
		t.Fatal("không thấy tiến trình nào của SYSTEM")
	}
}

func TestWindowsServiceCommand(t *testing.T) {
	// Service có sẵn trên mọi máy Windows, lệnh chạy ghi bằng biến môi trường.
	command := serviceCommand("Schedule")
	if !strings.Contains(strings.ToLower(command), `\system32\svchost.exe`) || strings.Contains(command, "%") {
		t.Fatalf("command = %q", command)
	}
	if serviceCommand("pc-cloud-khong-co") != "" {
		t.Fatal("service không có mà vẫn trả lệnh")
	}
}

// Khách tạo "x." cạnh "x" của chủ máy: xóa theo tên có thể trúng "x".
func TestWindowsSweepTrailingDotKeepsOwnerFile(t *testing.T) {
	dir := t.TempDir()
	owner := filepath.Join(dir, "x")
	if err := os.WriteFile(owner, []byte("1"), 0o600); err != nil {
		t.Fatal(err)
	}
	taken := time.Now().Add(-time.Second)
	tr, err := captureTree(context.Background(), folder{Label: "Desktop", Path: dir}, &budget{left: 100})
	if err != nil {
		t.Fatal(err)
	}
	dotted := `\\?\` + owner + "."
	if err := os.WriteFile(dotted, []byte("2"), 0o600); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(dotted)
	if err := tr.sweep(context.Background(), (&Baseline{Folders: []tree{tr}}).ownIDs(), taken); err == nil {
		t.Error("còn file của khách mà báo sạch")
	}
	if raw, err := os.ReadFile(owner); err != nil || string(raw) != "1" {
		t.Errorf("file của chủ máy = %q, %v", raw, err)
	}
}

// lockFile mở file mà không cho ai khác mở để đọc, như Edge và Chrome giữ file Cookies trong lúc chạy.
func lockFile(t *testing.T, path string) (unlock func()) {
	t.Helper()
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(name, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		t.Fatal(err)
	}
	return func() { windows.CloseHandle(h) }
}

// Lỗi 2026-12-26: Edge chạy nền giữ file Cookies nên lần chụp nào cũng lỗi, PC không bao giờ tự dọn được.
func TestWindowsLoginOfRunningBrowser(t *testing.T) {
	for _, tc := range []struct {
		name         string
		change       string // nội dung mới của file trong phiên
		temp         bool   // trình duyệt có file tạm, tự mất khi đóng
		close        bool   // trình duyệt đã đóng trước khi dọn
		kept, failed bool
	}{
		// File bị khóa mà không ai ghi: hai cách đọc thông tin phải cho cùng kết quả.
		{name: "không đổi", close: true, kept: true},
		{name: "đổi trong phiên", change: "khách đã đăng nhập", close: true},
		{name: "chỉ đổi giờ sửa", change: "CHU MAY", close: true},
		// Trình duyệt thật gần như luôn rơi vào ca này: dữ liệu bị xóa dù khách không mở (docs/design-decisions.md).
		{name: "file tạm mất khi đóng", temp: true, close: true},
		{name: "vẫn bị khóa lúc dọn", kept: true, failed: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			data := filepath.Join(dir, "User Data")
			cookies := filepath.Join(data, "Default", "Network", "Cookies")
			if err := os.MkdirAll(filepath.Dir(cookies), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(cookies, []byte("chu may"), 0o600); err != nil {
				t.Fatal(err)
			}
			temp := filepath.Join(data, "lockfile")
			if tc.temp {
				if err := os.WriteFile(temp, nil, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			old := time.Now().Add(-time.Hour)
			if err := os.Chtimes(cookies, old, old); err != nil {
				t.Fatal(err)
			}
			unlock := lockFile(t, cookies)
			defer func() { unlock() }()
			s, err := captureLogin(context.Background(), login{Label: "Edge", Base: dir, Rel: "User Data"}, &budget{left: 100})
			if err != nil {
				t.Fatalf("chụp khi trình duyệt đang chạy: %v", err)
			}
			if tc.close {
				unlock()
				unlock = func() {}
			}
			if tc.temp {
				if err := os.Remove(temp); err != nil {
					t.Fatal(err)
				}
			}
			if tc.change != "" {
				if err := os.WriteFile(cookies, []byte(tc.change), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if err := s.clear(context.Background()); (err != nil) != tc.failed {
				t.Errorf("clear = %v", err)
			}
			if _, err := os.Lstat(data); (err == nil) != tc.kept {
				t.Errorf("dữ liệu còn = %v, muốn %v", err == nil, tc.kept)
			}
		})
	}
}

// Một thư mục con bị khóa không được làm file khác của khách nằm lại.
func TestWindowsSweepSkipsLockedFolder(t *testing.T) {
	f := newFake(t)
	write(t, f.path("Desktop", "Game", "save.dat"), "1")
	b := capture(t, f)
	for _, name := range []string{"A.txt", "z.txt"} { // xét trước và sau thư mục bị khóa
		write(t, f.path("Desktop", name), "khách")
	}
	defer lockFile(t, f.path("Desktop", "Game"))()
	if err := clean(f, b); err == nil {
		t.Error("còn thư mục không đọc được mà báo sạch")
	}
	wantFile(t, f.path("Desktop", "A.txt"), false)
	wantFile(t, f.path("Desktop", "z.txt"), false)
}
