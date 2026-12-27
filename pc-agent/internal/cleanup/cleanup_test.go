package cleanup

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

type fakeSystem struct {
	home     string
	sid      string
	userErr  error
	apps     []process
	immortal string
	reopen   *process
	killed   []string
	runs     map[string]setting
	registry map[string]string
	steam    string
	usedStm  string // Steam mà user tự ghi lại trong registry
	bin      bool   // có Thùng rác
	desktop  string // khách chuyển Desktop sang đây
	local    string // khách chuyển AppData\Local sang đây
	broken   string // nhóm không đọc được
	panics   bool   // đọc mục tự khởi động thì panic

	onAutorun func() // gọi khi vừa gỡ mục tự khởi động
}

func (f *fakeSystem) fail(group string) error {
	if f.broken == group {
		return errors.New("không đọc được")
	}
	return nil
}

func (f *fakeSystem) user() (string, error) { return f.sid, f.userErr }
func (f *fakeSystem) folders() ([]folder, error) {
	desktop := filepath.Join(f.home, "Desktop")
	if f.desktop != "" {
		desktop = f.desktop
	}
	out := []folder{{Label: "Desktop", Path: desktop}, {Label: "Downloads", Path: filepath.Join(f.home, "Downloads")}}
	if f.bin {
		out = append(out, folder{Label: "Thùng rác", Path: filepath.Join(f.home, "Bin"), Recycle: true})
	}
	if f.steam != "" {
		out = append(out, folder{Label: "Steam", Path: filepath.Join(f.steam, "userdata"), Shallow: true})
	}
	return out, nil
}
func (f *fakeSystem) logins() ([]login, error) {
	if err := f.fail("logins"); err != nil {
		return nil, err
	}
	local := filepath.Join(f.home, "Local")
	if f.local != "" {
		local = f.local
	}
	return appLogins(local, filepath.Join(f.home, "Roaming"), f.steam), nil
}
func (f *fakeSystem) userSteam() (string, error) { return f.usedStm, nil }
func (f *fakeSystem) processes() ([]process, error) {
	return append([]process(nil), f.apps...), f.fail("processes")
}
func (f *fakeSystem) kill(p process) error {
	f.killed = append(f.killed, filepath.Base(strings.ReplaceAll(p.Path, `\`, "/")))
	if p.Path == f.immortal {
		return errors.New("denied")
	}
	var left []process
	for _, a := range f.apps {
		if a.PID != p.PID {
			left = append(left, a)
		}
	}
	if f.reopen != nil {
		left = append(left, *f.reopen)
		f.reopen = nil
	}
	f.apps = left
	return nil
}
func (f *fakeSystem) keep() func(string) bool {
	return func(path string) bool { return strings.HasPrefix(path, `C:\Windows\`) }
}
func (f *fakeSystem) self() uint32 { return 2 }
func (f *fakeSystem) autoruns() (map[string]setting, error) {
	if f.panics {
		panic("lỗi lập trình")
	}
	if err := f.fail("autoruns"); err != nil {
		return nil, err
	}
	out := map[string]setting{}
	for k, v := range f.runs {
		out[k] = v
	}
	return out, nil
}
func (f *fakeSystem) setAutorun(key string, old *setting) error {
	if f.onAutorun != nil {
		defer f.onAutorun()
	}
	if old == nil {
		delete(f.runs, key)
	} else {
		f.runs[key] = *old
	}
	return nil
}
func (f *fakeSystem) registryLogins() (map[string]string, error) {
	if err := f.fail("registry"); err != nil {
		return nil, err
	}
	out := map[string]string{}
	for k, v := range f.registry {
		out[k] = v
	}
	return out, nil
}
func (f *fakeSystem) clearRegistryLogin(key string) error { delete(f.registry, key); return nil }

func newFake(t *testing.T) *fakeSystem {
	t.Helper()
	f := &fakeSystem{home: t.TempDir(), sid: "S-1", runs: map[string]setting{}, registry: map[string]string{}}
	for _, dir := range []string{"Desktop", "Downloads", "Local", "Roaming"} {
		mkdir(t, f.path(dir))
	}
	return f
}

func (f *fakeSystem) path(parts ...string) string {
	return filepath.Join(append([]string{f.home}, parts...)...)
}

func mkdir(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
}

func write(t *testing.T, path, text string) {
	t.Helper()
	mkdir(t, filepath.Dir(path))
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func wantFile(t *testing.T, path string, exists bool) {
	t.Helper()
	_, err := os.Lstat(path)
	if exists && err != nil {
		t.Errorf("mất %s: %v", filepath.Base(path), err)
	}
	if !exists && !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("còn sót %s", filepath.Base(path))
	}
}

func capture(t *testing.T, f *fakeSystem) *Baseline {
	t.Helper()
	b, err := (&Cleaner{f}).Capture(context.Background(), "a")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond) // giờ ghi trên file thô hơn giờ của tiến trình; khách thật tới sau vài giây
	// Qua file như chạy thật.
	path := filepath.Join(t.TempDir(), "baseline.json")
	if err := b.Save(path); err != nil {
		t.Fatal(err)
	}
	if b, err = Load(path); err != nil {
		t.Fatal(err)
	}
	return b
}

func clean(f *fakeSystem, b *Baseline) error { return (&Cleaner{f}).Clean(context.Background(), b) }

func mustClean(t *testing.T, f *fakeSystem, b *Baseline) {
	t.Helper()
	if err := clean(f, b); err != nil {
		t.Fatal(err)
	}
}

func TestCleanRemovesOnlyNewFiles(t *testing.T) {
	f := newFake(t)
	write(t, f.path("Desktop", "chu-may.txt"), "1")
	write(t, f.path("Desktop", "Game", "save.dat"), "1")
	b := capture(t, f)
	write(t, f.path("Desktop", "chu-may.txt"), "khách sửa")
	write(t, f.path("Desktop", "khach.txt"), "2")
	write(t, f.path("Desktop", "Game", "khach.dat"), "2")
	write(t, f.path("Downloads", "a", "b", "c.zip"), "2")
	mustClean(t, f, b)
	wantFile(t, f.path("Desktop", "chu-may.txt"), true)
	wantFile(t, f.path("Desktop", "Game", "save.dat"), true)
	wantFile(t, f.path("Desktop", "khach.txt"), false)
	wantFile(t, f.path("Desktop", "Game", "khach.dat"), false)
	wantFile(t, f.path("Downloads", "a"), false)
}

// Khách đổi tên hoặc chuyển chỗ file của chủ máy: đường dẫn mới nhưng không phải file mới.
func TestCleanKeepsMovedOwnerFiles(t *testing.T) {
	f := newFake(t)
	write(t, f.path("Desktop", "anh.jpg"), "1")
	write(t, f.path("Desktop", "Album", "x.jpg"), "1")
	b := capture(t, f)
	mkdir(t, f.path("Desktop", "Moi"))
	for from, to := range map[string]string{"anh.jpg": "Moi/anh2.jpg", "Album": "Album2"} {
		if err := os.Rename(f.path("Desktop", from), f.path("Desktop", to)); err != nil {
			t.Fatal(err)
		}
	}
	write(t, f.path("Desktop", "Moi", "khach.txt"), "2")
	mustClean(t, f, b)
	wantFile(t, f.path("Desktop", "Moi", "anh2.jpg"), true)
	wantFile(t, f.path("Desktop", "Album2", "x.jpg"), true)
	wantFile(t, f.path("Desktop", "Moi", "khach.txt"), false)
}

// Agent chạy quyền admin: link khách để lại không được dẫn việc xóa sang thư mục khác.
func TestCleanNeverFollowsLinks(t *testing.T) {
	f := newFake(t)
	secret := filepath.Join(t.TempDir(), "windows")
	write(t, filepath.Join(secret, "giu-lai.dll"), "1")
	b := capture(t, f)
	link(t, secret, f.path("Desktop", "link"))
	mustClean(t, f, b)
	wantFile(t, f.path("Desktop", "link"), false)
	wantFile(t, filepath.Join(secret, "giu-lai.dll"), true)

	if err := os.Remove(f.path("Downloads")); err != nil {
		t.Fatal(err)
	}
	link(t, secret, f.path("Downloads"))
	if err := clean(f, b); err == nil {
		t.Error("thư mục gốc bị đổi thành link mà vẫn báo sạch")
	}
	wantFile(t, filepath.Join(secret, "giu-lai.dll"), true)
}

func TestCleanRejectsReplacedFolder(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	other := f.path("D")
	write(t, filepath.Join(other, "game.exe"), "1")
	if err := os.Rename(f.path("Downloads"), f.path("Downloads.old")); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(other, f.path("Downloads")); err != nil {
		t.Fatal(err)
	}
	if err := clean(f, b); err == nil || !strings.Contains(err.Error(), "Downloads") {
		t.Errorf("err = %v", err)
	}
	wantFile(t, f.path("Downloads", "game.exe"), true)
}

func TestCleanHandlesFolderCreatedDuringSession(t *testing.T) {
	f := newFake(t)
	if err := os.Remove(f.path("Downloads")); err != nil {
		t.Fatal(err)
	}
	b := capture(t, f)
	write(t, f.path("Downloads", "khach.zip"), "2")
	mustClean(t, f, b)
	wantFile(t, f.path("Downloads", "khach.zip"), false)
}

func TestCleanClearsChangedLogins(t *testing.T) {
	f := newFake(t)
	chrome := f.path("Local", "Google", "Chrome", "User Data")
	firefox := f.path("Roaming", "Mozilla", "Firefox")
	write(t, filepath.Join(chrome, "Default", "Network", "Cookies"), "chủ máy")
	write(t, filepath.Join(firefox, "profiles.ini"), "chủ máy")
	f.registry["HKCU|token"] = "cũ"
	b := capture(t, f)
	write(t, filepath.Join(chrome, "Default", "Network", "Cookies"), "chủ máy và khách")
	write(t, f.path("Roaming", "discord", "Local Storage", "leveldb", "1.log"), "khách")
	f.registry["HKCU|token2"] = "khách"
	mustClean(t, f, b)
	wantFile(t, chrome, false)
	wantFile(t, f.path("Roaming", "discord"), false)
	wantFile(t, filepath.Join(firefox, "profiles.ini"), true) // không dùng trong phiên
	if len(f.registry) != 1 || f.registry["HKCU|token"] != "cũ" {
		t.Errorf("registry = %v", f.registry)
	}
}

func TestCleanSignsOutSteam(t *testing.T) {
	f := newFake(t)
	f.steam = f.path("Steam")
	write(t, f.path("Steam", "steam.exe"), "1")
	write(t, f.path("Steam", "steamapps", "game.pak"), "1")
	write(t, f.path("Steam", "userdata", "111", "save"), "1")
	b := capture(t, f)
	write(t, f.path("Steam", "config", "loginusers.vdf"), "khách")
	write(t, f.path("Steam", "userdata", "222", "save"), "2")
	write(t, f.path("Steam", "userdata", "111", "save2"), "2")
	mustClean(t, f, b)
	wantFile(t, f.path("Steam", "config", "loginusers.vdf"), false)
	wantFile(t, f.path("Steam", "userdata", "222"), false)
	wantFile(t, f.path("Steam", "userdata", "111", "save2"), true) // thư mục của chủ máy: không vào
	wantFile(t, f.path("Steam", "steamapps", "game.pak"), true)
}

// Steam cài trong phiên chưa có trong bản chụp nhưng vẫn phải đăng xuất.
func TestCleanSignsOutSteamInstalledDuringSession(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	f.steam = f.path("Steam")
	write(t, f.path("Steam", "config", "loginusers.vdf"), "khách")
	mustClean(t, f, b)
	wantFile(t, f.path("Steam", "config", "loginusers.vdf"), false)
}

func TestCleanClosesSessionApps(t *testing.T) {
	f := newFake(t)
	f.apps = []process{
		{PID: 1, Created: 1, Path: `C:\Windows\explorer.exe`},
		{PID: 2, Created: 2, Path: `C:\PC Cloud Agent\pc-agent.exe`},
		{PID: 3, Created: 3, Path: `C:\App\cua-chu-may.exe`},
		{PID: 4, Created: 4, Path: `C:\Chrome\chrome.exe`},
	}
	b := capture(t, f)
	f.apps = append(f.apps,
		process{PID: 5, Parent: 1, Created: 50, Path: `D:\Game\game.exe`},
		process{PID: 6, Parent: 2, Created: 60, Path: `C:\PS\powershell.exe`}, // lệnh con của agent
		process{PID: 7, Parent: 6, Created: 10, Path: `C:\PS\cu-hon-cha.exe`}, // PID cha đã được dùng lại
		process{PID: 8, Created: 80, Path: `C:\Windows\svchost.exe`},
		process{PID: 9, Parent: 1, Created: 90, Path: `C:\PC Cloud Agent\pc-agent.exe`}, // khách tự chạy, không phải agent này
		process{PID: 10, Parent: 9, Created: 95, Path: `C:\Khach\nvidia-smi.exe`},
	)
	mustClean(t, f, b)
	if got := strings.Join(f.killed, ","); got != "chrome.exe,game.exe,cu-hon-cha.exe,pc-agent.exe,nvidia-smi.exe" {
		t.Errorf("đã đóng %s", got)
	}
}

func TestCleanReportsAppThatReopens(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	f.apps = []process{{PID: 5, Created: 5, Path: `C:\Steam\steam.exe`}}
	f.reopen = &process{PID: 6, Created: 6, Path: `C:\Steam\steam.exe`}
	if err := clean(f, b); err == nil {
		t.Error("Steam tự mở lại mà vẫn báo sạch")
	}
}

func TestCleanRestoresAutoruns(t *testing.T) {
	f := newFake(t)
	f.runs["Run|OneDrive"] = setting{1, "a"}
	b := capture(t, f)
	f.runs["Run|OneDrive"] = setting{1, "b"}
	f.runs["Run|khach"] = setting{1, "c"}
	mustClean(t, f, b)
	if len(f.runs) != 1 || f.runs["Run|OneDrive"].Data != "a" {
		t.Errorf("runs = %v", f.runs)
	}
}

func TestCleanRefusesOtherUser(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	write(t, f.path("Desktop", "x"), "1")
	f.sid = "S-2"
	if err := clean(f, b); err == nil {
		t.Error("dọn máy của user khác")
	}
	wantFile(t, f.path("Desktop", "x"), true)
}

func TestCleanStopsWhenCancelled(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	write(t, f.path("Desktop", "x"), "1")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := (&Cleaner{f}).Clean(ctx, b); !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
	wantFile(t, f.path("Desktop", "x"), true)
}

func TestCaptureLimit(t *testing.T) {
	f := newFake(t)
	for _, name := range []string{"a", "b", "c"} {
		write(t, f.path("Desktop", name), "")
	}
	_, err := captureTree(context.Background(), folder{Path: f.path("Desktop")}, &budget{left: 2})
	if !errors.Is(err, errTooMany) {
		t.Errorf("err = %v", err)
	}
}

func TestLoadRejectsOtherSchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "b.json")
	write(t, path, `{"schema":99,"attempt":"a"}`)
	if _, err := Load(path); err == nil {
		t.Error("đọc bản chụp của phiên bản khác")
	}
}

// Lỗi được gửi lên server: không kèm tên file của khách hay chủ máy.
func TestErrorsHidePaths(t *testing.T) {
	err := bare(&fs.PathError{Op: "remove", Path: "bi-mat.txt", Err: errors.New("đang bị khóa")})
	if strings.Contains(err.Error(), "bi-mat") {
		t.Error(err)
	}
}

func TestIsAccountApp(t *testing.T) {
	for path, want := range map[string]bool{
		`C:\Program Files (x86)\Steam\STEAM.EXE`:            true,
		`C:\Users\a\CocCoc\Browser\Application\browser.exe`: true,
		`C:\Other\browser.exe`:                              false,
		`C:\Edge\msedgewebview2.exe`:                        false,
		`C:\x\notsteam.exe`:                                 false,
	} {
		if isAccountApp(path) != want {
			t.Errorf("%s: muốn %v", path, want)
		}
	}
}

func move(t *testing.T, from, to string) {
	t.Helper()
	if err := os.Rename(from, to); err != nil {
		t.Fatal(err)
	}
}

// Khách bỏ file của chủ máy vào Thùng rác hoặc kéo sang thư mục khác: vẫn là file có sẵn.
func TestCleanKeepsOwnerFilesMovedBetweenFolders(t *testing.T) {
	f := newFake(t)
	f.bin = true
	mkdir(t, f.path("Bin"))
	write(t, f.path("Desktop", "luan-van.docx"), "1")
	write(t, f.path("Desktop", "a.docx"), "1")
	b := capture(t, f)
	move(t, f.path("Desktop", "luan-van.docx"), f.path("Bin", "$R123.docx"))
	write(t, f.path("Bin", "$I123.docx"), "tên và chỗ cũ")
	move(t, f.path("Desktop", "a.docx"), f.path("Downloads", "a.docx"))
	write(t, f.path("Bin", "$R456.txt"), "khách")
	write(t, f.path("Bin", "$I456.txt"), "khách")
	mustClean(t, f, b)
	wantFile(t, f.path("Bin", "$R123.docx"), true)
	wantFile(t, f.path("Bin", "$I123.docx"), true) // mất file này thì không khôi phục được
	wantFile(t, f.path("Downloads", "a.docx"), true)
	wantFile(t, f.path("Bin", "$R456.txt"), false)
	wantFile(t, f.path("Bin", "$I456.txt"), false)
}

// File cũ từ chỗ không theo dõi: không chắc của ai thì để nguyên và gọi chủ máy.
func TestCleanRefusesOldFilesFromElsewhere(t *testing.T) {
	for _, target := range []string{"Desktop", "Bin"} {
		f := newFake(t)
		f.bin = true
		mkdir(t, f.path("Bin"))
		project := f.path("D", "Du an")
		write(t, filepath.Join(project, "ban-ve.psd"), "1")
		old := time.Now().Add(-24 * time.Hour)
		for _, path := range []string{filepath.Join(project, "ban-ve.psd"), project} {
			if err := os.Chtimes(path, old, old); err != nil {
				t.Fatal(err)
			}
		}
		b := capture(t, f)
		move(t, project, f.path(target, "$Rda"))
		write(t, f.path("Desktop", "khach.txt"), "2")
		if err := clean(f, b); err == nil {
			t.Errorf("%s: báo sạch dù còn mục không rõ của ai", target)
		}
		wantFile(t, f.path(target, "$Rda", "ban-ve.psd"), true)
		wantFile(t, f.path("Desktop", "khach.txt"), false)
	}
}

func TestCleanReportsEntryReplacedByLink(t *testing.T) {
	f := newFake(t)
	write(t, f.path("Desktop", "Anh", "x.jpg"), "1")
	outside := t.TempDir()
	b := capture(t, f)
	move(t, f.path("Desktop", "Anh"), f.path("Downloads", "Anh"))
	link(t, outside, f.path("Desktop", "Anh"))
	if err := clean(f, b); err == nil {
		t.Error("thư mục có sẵn bị thay bằng link mà vẫn báo sạch")
	}
}

func TestCleanReportsMovedLocations(t *testing.T) {
	for name, change := range map[string]func(*fakeSystem){
		"Desktop": func(f *fakeSystem) { f.desktop = f.path("Khac") },
		"AppData": func(f *fakeSystem) { f.local = f.path("Khac") },
	} {
		f := newFake(t)
		b := capture(t, f)
		change(f)
		write(t, f.path("Khac", "Google", "Chrome", "User Data", "Cookies"), "khách")
		if err := clean(f, b); err == nil || !strings.Contains(err.Error(), "chỗ khác") {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestCleanReportsMissingFolder(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	if err := os.Remove(f.path("Downloads")); err != nil {
		t.Fatal(err)
	}
	if err := clean(f, b); err == nil {
		t.Error("thư mục có sẵn đã mất mà vẫn báo sạch")
	}
}

func TestCleanReportsUnknownSteam(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	f.apps = []process{{PID: 5, Created: 5, Path: `D:\Steam\steam.exe`}}
	// Lần dọn đầu đóng Steam nên lần sau không còn thấy: phải báo là không dọn lại được.
	if err := clean(f, b); err == nil || Retryable(err) {
		t.Errorf("Steam chạy ở chỗ không biết: err = %v", err)
	}
	// Khách đã thoát Steam trước khi hết phiên.
	f.usedStm = `D:\Steam`
	if err := clean(f, b); err == nil || Retryable(err) {
		t.Errorf("Steam từng chạy ở chỗ không biết: err = %v", err)
	}
	f.steam = f.path("Steam")
	f.usedStm = f.steam
	mustClean(t, f, capture(t, f))
}

// Vị trí thư mục cá nhân nằm trong HKCU nên khách sửa được: không được để agent dọn vào thư mục hệ thống.
func TestPlaces(t *testing.T) {
	p := places{profile: `C:\Users\a`, protected: []string{`C:\Windows`, `C:\Program Files`, `D:\Steam`}, synced: []string{`E:\Dropbox`}}
	for path, want := range map[string]error{
		`C:\Users\a\Desktop`:             nil,
		`D:\Anh`:                         nil,
		`C:\Program Files 2`:             nil,
		`C:\Program Files\Tailscale`:     errMoved,
		`c:\program files`:               errMoved,
		`C:\`:                            errMoved,
		`C:\Users\a`:                     errMoved, // chứa AppData
		`C:\Users`:                       errMoved,
		`C:\Users\a\AppData\Local\Steam`: errMoved,
		`D:\Steam\steamapps`:             errMoved,
		`E:\Dropbox\Desktop`:             errSynced,
		`C:\Users\a\OneDrive\Desktop`:    errSynced,
		`D:\OneDrive - Cong ty\Tai lieu`: errSynced,
	} {
		if err := p.personal(path); err != want {
			t.Errorf("%s: %v, muốn %v", path, err, want)
		}
	}
	if p.appData(`C:\Users\a\AppData\Local`, `c:\users\A\appdata\roaming`) != nil ||
		p.appData(`C:\Program Files`, `C:\Users\a\AppData\Roaming`) == nil {
		t.Error("AppData")
	}
	if p.startup(`C:\Windows\System32`) == nil {
		t.Error("Startup")
	}
}

// Windows cắt dấu chấm và dấu cách ở cuối tên: không xóa theo tên đó, chỉ báo còn sót.
func TestCleanDoesNotTouchTrailingDotNames(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("đường dẫn thường không tạo được tên này, xem TestWindowsSweepTrailingDotKeepsOwnerFile")
	}
	for _, name := range []string{"a.txt.", "a.txt ", "thu-muc."} {
		f := newFake(t)
		write(t, f.path("Desktop", "a.txt"), "1")
		b := capture(t, f)
		path := f.path("Desktop", name)
		if strings.HasPrefix(name, "thu-muc") {
			path = f.path("Desktop", name, "x")
		}
		write(t, path, "khách")
		if err := clean(f, b); err == nil {
			t.Errorf("%q: còn sót mà báo sạch", name)
		}
		wantFile(t, path, true)
		wantFile(t, f.path("Desktop", "a.txt"), true)
	}
	// File có sẵn tên như vậy thì không làm PC phải dọn tay.
	f := newFake(t)
	write(t, f.path("Desktop", "cu."), "1")
	mustClean(t, f, capture(t, f))
}

func TestRetryable(t *testing.T) {
	locked := errors.New("file đang bị khóa")
	if !Retryable(locked) || Retryable(errors.Join(locked, fmt.Errorf("Steam: %w", Final(errors.New("x"))))) {
		t.Fatal("phân loại lỗi sai")
	}
}

// Sunshine, Tailscale cài ở chỗ khác mặc định vẫn phải được chừa, nhưng không được chừa cả ổ đĩa.
func TestServiceDir(t *testing.T) {
	for command, want := range map[string]string{
		`"D:\Apps\Sunshine\tools\sunshinesvc.exe"`:           `D:\Apps\Sunshine`,
		`"D:\Mang\Tailscale\tailscaled.exe" --state x.exe`:   `D:\Mang\Tailscale`,
		`C:\Program Files\Sunshine\Tools\sunshinesvc.exe -k`: `C:\Program Files\Sunshine`,
		`D:\sunshinesvc.exe`:                                 ``,
		`D:\tools\sunshinesvc.exe`:                           ``,
		`C:\Program Files\sunshinesvc.exe`:                   ``,
		`C:\Program Files (x86)\tools\x.exe`:                 ``,
		`C:\Windows\System32\svchost.exe -k netsvcs`:         ``,
		`\\may-khac\Sunshine\sunshinesvc.exe`:                ``,
		`\SystemRoot\System32\drivers\x.sys`:                 ``,
		``:                                                   ``,
	} {
		if got := serviceDir(command, `C:\Windows`, `C:\Program Files`, `C:\Program Files (x86)`); got != want {
			t.Errorf("%s: %q, muốn %q", command, got, want)
		}
	}
}

// File chủ máy tạo ngay trước lúc chụp, ở chỗ không theo dõi, cũng là file cũ.
func TestCaptureTimeCoversWholeCapture(t *testing.T) {
	f := newFake(t)
	before := time.Now()
	b := capture(t, f)
	if b.Taken.Before(before) {
		t.Fatalf("Taken = %v, trước lúc bắt đầu chụp %v", b.Taken, before)
	}
}

// Một thư mục không chụp được thì chỉ bỏ qua thư mục đó.
func TestCleanSkipsFolderThatCouldNotBeCaptured(t *testing.T) {
	f := newFake(t)
	if err := os.Remove(f.path("Downloads")); err != nil {
		t.Fatal(err)
	}
	write(t, f.path("Downloads"), "không phải thư mục")
	b := capture(t, f)
	if err := os.Remove(f.path("Downloads")); err != nil {
		t.Fatal(err)
	}
	write(t, f.path("Downloads", "khong-ro.txt"), "2")
	write(t, f.path("Desktop", "khach.txt"), "2")
	if err := clean(f, b); err == nil || !strings.Contains(err.Error(), "Downloads") {
		t.Errorf("err = %v", err)
	}
	wantFile(t, f.path("Desktop", "khach.txt"), false)
	wantFile(t, f.path("Downloads", "khong-ro.txt"), true)
}

// Nhóm không chụp được thì không biết đâu là của chủ máy: để nguyên nhóm đó, các nhóm khác vẫn dọn.
func TestCleanKeepsWhatItCouldNotCapture(t *testing.T) {
	for _, group := range []string{"processes", "autoruns", "registry", "logins"} {
		t.Run(group, func(t *testing.T) {
			f := newFake(t)
			f.steam = f.path("Steam")
			steam := f.path("Steam", "config", "loginusers.vdf")
			write(t, steam, "chủ máy")
			f.apps = []process{{PID: 3, Created: 3, Path: `C:\App\cua-chu-may.exe`}}
			f.runs["Run|OneDrive"] = setting{1, "a"}
			f.registry["HKCU|token"] = "cũ"
			f.broken = group
			b := capture(t, f)
			f.broken = ""
			f.apps = append(f.apps, process{PID: 5, Created: 50, Path: `C:\Steam\steam.exe`})
			f.usedStm = f.steam
			f.apps[1].Path = f.steam + `\steam.exe`
			write(t, f.path("Desktop", "khach.txt"), "2")
			if err := clean(f, b); err == nil || Retryable(err) {
				t.Errorf("có nhóm chưa dọn mà báo sạch hoặc đòi dọn lại: %v", err)
			}
			wantFile(t, f.path("Desktop", "khach.txt"), false)
			wantFile(t, steam, true)
			if len(f.apps) != 1 || f.apps[0].PID != 3 || len(f.runs) != 1 || len(f.registry) != 1 {
				t.Errorf("ứng dụng %v, tự khởi động %v, registry %v", f.apps, f.runs, f.registry)
			}
		})
	}
}

func TestCleanSurvivesPanic(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	write(t, f.path("Desktop", "khach.txt"), "2")
	f.panics = true
	if err := clean(f, b); err == nil {
		t.Error("một nhóm bị panic mà báo sạch")
	}
	wantFile(t, f.path("Desktop", "khach.txt"), false)
	if _, err := (&Cleaner{f}).Capture(context.Background(), "a"); err != nil {
		t.Errorf("chụp: %v", err)
	}
}

func TestCaptureStopsWhenCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := (&Cleaner{newFake(t)}).Capture(ctx, "a"); !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
}

// Hết giờ lúc đang xóa file thì mục tự khởi động của khách phải được gỡ rồi, không thì nó chạy trong phiên sau.
func TestCleanRestoresAutorunsBeforeFiles(t *testing.T) {
	f := newFake(t)
	b := capture(t, f)
	f.runs["Run|khach"] = setting{1, "c"}
	write(t, f.path("Desktop", "khach.txt"), "2")
	ctx, cancel := context.WithCancel(context.Background())
	f.onAutorun = cancel
	if err := (&Cleaner{f}).Clean(ctx, b); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
	wantFile(t, f.path("Desktop", "khach.txt"), true)
	if len(f.runs) != 0 {
		t.Errorf("runs = %v", f.runs)
	}
}

// Agent nâng cấp giữa phiên vẫn dùng được bản chụp của bản 0.5.9.
func TestLoadAcceptsFirstSchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "b.json")
	write(t, path, `{"schema":1,"attempt":"a"}`)
	if b, err := Load(path); err != nil || b.Attempt != "a" {
		t.Errorf("b = %+v, err = %v", b, err)
	}
}
