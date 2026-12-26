package cleanup

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

type windowsSystem struct {
	windowsDir string
	programs   string // Program Files
	agentDir   string
}

func newSystem() system {
	exe, err := os.Executable()
	if err != nil {
		return nil
	}
	dir, err := windows.GetWindowsDirectory()
	if err != nil {
		return nil
	}
	programs, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, windows.KF_FLAG_DONT_VERIFY)
	if err != nil {
		return nil
	}
	enableDebugPrivilege()
	return &windowsSystem{windowsDir: dir, programs: programs, agentDir: filepath.Dir(exe)}
}

// enableDebugPrivilege để mở được cả tiến trình tự chặn quyền truy cập. Không được cấp (không phải admin) thì những
// tiến trình đó tính là không đóng được.
func enableDebugPrivilege() {
	var token windows.Token
	if windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_QUERY, &token) != nil {
		return
	}
	defer token.Close()
	name, err := windows.UTF16PtrFromString("SeDebugPrivilege")
	if err != nil {
		return
	}
	state := windows.Tokenprivileges{PrivilegeCount: 1}
	state.Privileges[0].Attributes = windows.SE_PRIVILEGE_ENABLED
	if windows.LookupPrivilegeValue(nil, name, &state.Privileges[0].Luid) == nil {
		_ = windows.AdjustTokenPrivileges(token, false, &state, 0, nil, nil)
	}
}

// NTFS không phân biệt hoa thường: khách đổi "Game" thành "game" vẫn là thư mục cũ.
func pathKey(rel string) string { return strings.ToLower(rel) }

func samePath(a, b string) bool { return strings.EqualFold(filepath.Clean(a), filepath.Clean(b)) }

// fileID trả định danh và giờ tạo.
func fileID(path string) (string, time.Time, error) {
	// Tiền tố \\?\ để mở được đường dẫn dài hơn 260 ký tự và tên kết thúc bằng dấu chấm hoặc dấu cách. Không dùng
	// filepath.Abs vì nó cắt mất các ký tự cuối đó. place đã loại thư mục mạng.
	name, err := windows.UTF16PtrFromString(`\\?\` + path)
	if err != nil {
		return "", time.Time{}, err
	}
	// OPEN_REPARSE_POINT: lấy định danh của chính link, không phải của nơi nó trỏ tới.
	h, err := windows.CreateFile(name, windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return "", time.Time{}, err
	}
	defer windows.CloseHandle(h)
	return infoID(h)
}

func handleID(f *os.File) (string, error) {
	id, _, err := infoID(windows.Handle(f.Fd()))
	return id, err
}

func infoID(h windows.Handle) (string, time.Time, error) {
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return "", time.Time{}, err
	}
	id := fmt.Sprintf("%x-%x-%x", info.VolumeSerialNumber, info.FileIndexHigh, info.FileIndexLow)
	return id, time.Unix(0, info.CreationTime.Nanoseconds()), nil
}

func currentSID() (string, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", err
	}
	return user.User.Sid.String(), nil
}

func (s *windowsSystem) user() (string, error) {
	sid, err := currentSID()
	if err != nil {
		return "", err
	}
	all, err := s.processes()
	if err != nil {
		return "", err
	}
	explorer := filepath.Join(s.windowsDir, "explorer.exe")
	for _, p := range all {
		if samePath(p.Path, explorer) {
			return sid, nil
		}
	}
	return "", errors.New("agent không chạy bằng tài khoản Windows đang mở desktop")
}

func (s *windowsSystem) folders() ([]folder, error) {
	p, err := loadPlaces(s.windowsDir)
	if err != nil {
		return nil, err
	}
	var out []folder
	for _, f := range []struct {
		id    *windows.KNOWNFOLDERID
		label string
		check func(string) error // nil: vị trí ghi ở HKLM, khách không đổi được
	}{
		{windows.FOLDERID_Desktop, "Desktop", p.personal}, {windows.FOLDERID_PublicDesktop, "Desktop dùng chung", nil},
		{windows.FOLDERID_Downloads, "Downloads", p.personal}, {windows.FOLDERID_Documents, "Documents", p.personal},
		{windows.FOLDERID_Pictures, "Pictures", p.personal}, {windows.FOLDERID_Videos, "Videos", p.personal},
		{windows.FOLDERID_Music, "Music", p.personal}, {windows.FOLDERID_Startup, "Startup", p.startup},
		{windows.FOLDERID_CommonStartup, "Startup dùng chung", nil},
	} {
		path, err := windows.KnownFolderPath(f.id, windows.KF_FLAG_DONT_VERIFY)
		if err == nil && f.check != nil {
			path = filepath.Clean(path)
			if err = f.check(path); err == nil {
				err = checkVolume(path)
			}
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %w", f.label, err)
		}
		out = append(out, folder{Label: f.label, Path: path})
	}
	sid, err := currentSID()
	if err != nil {
		return nil, err
	}
	drives, err := windows.GetLogicalDrives()
	if err != nil {
		return nil, err
	}
	for i := range 26 {
		if drives&(1<<i) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		name, err := windows.UTF16PtrFromString(root)
		if err != nil {
			return nil, err
		}
		// Chỉ NTFS có Thùng rác riêng từng tài khoản.
		if windows.GetDriveType(name) == windows.DRIVE_FIXED && fileSystem(root) == "NTFS" {
			out = append(out, folder{Label: "Thùng rác", Path: root + `$Recycle.Bin\` + sid, Recycle: true})
		}
	}
	if steam := steamDir(); steam != "" {
		// Mỗi tài khoản Steam một thư mục con; của chủ máy thì để nguyên.
		out = append(out, folder{Label: "dữ liệu tài khoản Steam", Path: filepath.Join(steam, "userdata"), Shallow: true})
	}
	return out, nil
}

// steamDir đọc HKLM chứ không đọc HKCU: khách sửa được HKCU. Trên một số máy khóa HKLM này cũng cho user thường ghi,
// nên Cleaner.steamKnown còn đối chiếu với Steam đang chạy và với userSteam.
func steamDir() string {
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\WOW6432Node\Valve\Steam`, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()
	path, _, err := key.GetStringValue("InstallPath")
	if err != nil || !filepath.IsAbs(path) {
		return ""
	}
	path = filepath.Clean(path)
	if info, err := os.Lstat(filepath.Join(path, "steam.exe")); err != nil || !info.Mode().IsRegular() {
		return ""
	}
	return path
}

// userSteam đọc chỗ Steam tự ghi mỗi lần chạy, dạng c:/program files (x86)/steam. Khách sửa được nên chỉ dùng để từ chối.
func (s *windowsSystem) userSteam() (string, error) {
	key, err := registry.OpenKey(registry.CURRENT_USER, `Software\Valve\Steam`, registry.QUERY_VALUE)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	defer key.Close()
	path, _, err := key.GetStringValue("SteamPath")
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	path = filepath.Clean(filepath.FromSlash(path))
	if len(filepath.VolumeName(path)) != len("C:") || !filepath.IsAbs(path) {
		return path, nil // ổ mạng: không mở, coi là chỗ lạ
	}
	// Giá trị cũ còn lại sau khi gỡ Steam thì bỏ qua.
	if _, err := os.Lstat(filepath.Join(path, "steam.exe")); err != nil {
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, windows.ERROR_PATH_NOT_FOUND) {
			return "", nil
		}
		return "", err
	}
	return path, nil
}

func (s *windowsSystem) logins() ([]login, error) {
	local, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, windows.KF_FLAG_DONT_VERIFY)
	if err != nil {
		return nil, err
	}
	roaming, err := windows.KnownFolderPath(windows.FOLDERID_RoamingAppData, windows.KF_FLAG_DONT_VERIFY)
	if err != nil {
		return nil, err
	}
	p, err := loadPlaces(s.windowsDir)
	if err != nil {
		return nil, err
	}
	local, roaming = filepath.Clean(local), filepath.Clean(roaming)
	if err := p.appData(local, roaming); err != nil {
		return nil, err
	}
	for _, dir := range []string{local, roaming} {
		if err := checkVolume(dir); err != nil {
			return nil, fmt.Errorf("AppData: %w", err)
		}
	}
	return appLogins(local, roaming, steamDir()), nil
}

func (s *windowsSystem) processes() ([]process, error) {
	sid, err := currentSID()
	if err != nil {
		return nil, err
	}
	var session uint32
	if err := windows.ProcessIdToSessionId(uint32(os.Getpid()), &session); err != nil {
		return nil, err
	}
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snapshot)
	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	var out []process
	var owners map[uint32]string
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		var owner uint32
		if windows.ProcessIdToSessionId(entry.ProcessID, &owner) != nil || owner != session {
			continue
		}
		p, processSID, err := inspect(entry.ProcessID)
		if errors.Is(err, windows.ERROR_ACCESS_DENIED) {
			if owners == nil {
				owners = processOwners()
			}
			// Tiến trình của SYSTEM (dwm, Sunshine...) thì bỏ qua. Không biết của ai thì vẫn liệt kê: mới xuất hiện trong
			// phiên thì không coi là sạch được.
			if owner := owners[entry.ProcessID]; owner == "" || owner == sid {
				p.PID, p.Parent = entry.ProcessID, entry.ParentProcessID
				out = append(out, p)
			}
			continue
		}
		// Lỗi khác là tiến trình vừa thoát.
		if err == nil && processSID == sid {
			p.Parent = entry.ParentProcessID
			out = append(out, p)
		}
	}
	if !errors.Is(err, windows.ERROR_NO_MORE_FILES) {
		return nil, err
	}
	return out, nil
}

var procEnumerateProcesses = windows.NewLazySystemDLL("wtsapi32.dll").NewProc("WTSEnumerateProcessesW")

// processOwners hỏi Windows SID chủ của mọi tiến trình, kể cả tiến trình không cho mở token.
func processOwners() map[uint32]string {
	type info struct { // WTS_PROCESS_INFOW
		session, pid uint32
		name         *uint16
		sid          *windows.SID
	}
	out := map[uint32]string{}
	var list *info
	var count uint32
	ok, _, _ := procEnumerateProcesses.Call(0, 0, 1, uintptr(unsafe.Pointer(&list)), uintptr(unsafe.Pointer(&count)))
	if ok == 0 || list == nil {
		return out
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(list)))
	for _, p := range unsafe.Slice(list, count) {
		if p.sid != nil {
			out[p.pid] = p.sid.String()
		}
	}
	return out
}

// inspect: khi không mở được token thì vẫn trả những gì đã đọc được.
func inspect(pid uint32) (process, string, error) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return process{}, "", err
	}
	defer windows.CloseHandle(h)
	created, err := creationTime(h)
	if err != nil {
		return process{}, "", err
	}
	buf := make([]uint16, windows.MAX_LONG_PATH)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &size); err != nil {
		return process{}, "", err
	}
	p := process{PID: pid, Created: created, Path: windows.UTF16ToString(buf[:size])}
	var token windows.Token
	if err := windows.OpenProcessToken(h, windows.TOKEN_QUERY, &token); err != nil {
		return p, "", err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return p, "", err
	}
	return p, user.User.Sid.String(), nil
}

func creationTime(h windows.Handle) (int64, error) {
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exited, &kernel, &user); err != nil {
		return 0, err
	}
	return created.Nanoseconds(), nil
}

func (s *windowsSystem) kill(p process) error {
	h, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, p.PID)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	// PID có thể đã thuộc tiến trình khác từ lúc liệt kê.
	if created, err := creationTime(h); err != nil || created != p.Created {
		return errors.New("tiến trình đã thoát")
	}
	return windows.TerminateProcess(h, 1)
}

func (s *windowsSystem) self() uint32 { return uint32(os.Getpid()) }

// shell: tiến trình nền Windows tự mở trong phiên. Đóng chúng làm màn hình chớp hoặc mất taskbar mà không dọn thêm gì.
var shell = map[string]bool{
	"sihost.exe": true, "taskhostw.exe": true, "svchost.exe": true, "ctfmon.exe": true,
	"runtimebroker.exe": true, "dllhost.exe": true, "conhost.exe": true, "applicationframehost.exe": true,
	"smartscreen.exe": true, "backgroundtaskhost.exe": true, "securityhealthsystray.exe": true, "shellhost.exe": true,
	"useroobebroker.exe": true,
}

// hostServices: service của phần mềm mà khách cần để kết nối. Khóa service ở HKLM nên khách không sửa được.
var hostServices = []string{"SunshineService", "sunshinesvc", "Sunshine", "Tailscale", "NvContainerLocalSystem"}

func (s *windowsSystem) keep() func(string) bool {
	dirs := []string{s.agentDir, filepath.Join(s.windowsDir, "SystemApps"), filepath.Join(s.windowsDir, `System32\DriverStore`)}
	for _, name := range []string{"PC Cloud Agent", "Sunshine", "Tailscale", "NVIDIA Corporation"} {
		dirs = append(dirs, filepath.Join(s.programs, name))
	}
	// Đọc lại mỗi lần dọn: agent có thể vừa cài hoặc cập nhật Sunshine, Tailscale.
	for _, name := range hostServices {
		if dir := serviceDir(serviceCommand(name), s.windowsDir, s.programs, s.programs+" (x86)"); dir != "" {
			dirs = append(dirs, dir)
		}
	}
	return func(path string) bool { return s.kept(path, dirs) }
}

func serviceCommand(name string) string {
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Services\`+name, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()
	command, _, err := key.GetStringValue("ImagePath")
	if err != nil {
		return ""
	}
	if expanded, err := registry.ExpandString(command); err == nil {
		return expanded
	}
	return command
}

func (s *windowsSystem) kept(path string, dirs []string) bool {
	for _, dir := range dirs {
		if inside(path, dir) {
			return true
		}
	}
	if samePath(path, filepath.Join(s.windowsDir, "explorer.exe")) {
		return true
	}
	// Đúng thư mục chứa file thật: user thường ghi được vào vài thư mục con của Windows (Temp, Tasks...).
	for _, dir := range []string{"System32", "SysWOW64", `System32\oobe`} {
		if samePath(filepath.Dir(path), filepath.Join(s.windowsDir, dir)) {
			return shell[strings.ToLower(filepath.Base(path))]
		}
	}
	return false
}

var hives = map[string]registry.Key{"HKCU": registry.CURRENT_USER, "HKLM": registry.LOCAL_MACHINE}

const runKey = `SOFTWARE\Microsoft\Windows\CurrentVersion\Run`

var autorunKeys = []string{
	`HKCU\` + runKey, `HKCU\` + runKey + `Once`, `HKLM\` + runKey, `HKLM\` + runKey + `Once`,
	`HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run`,
	`HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce`,
}

// Khóa dạng `HKCU\đường\dẫn|tên giá trị`.
func openValue(id string, access uint32) (registry.Key, string, error) {
	path, name, ok := strings.Cut(id, "|")
	if !ok {
		return 0, "", errors.New("mục registry không hợp lệ")
	}
	key, err := openRegistry(path, access)
	return key, name, err
}

func openRegistry(path string, access uint32) (registry.Key, error) {
	hive, sub, _ := strings.Cut(path, `\`)
	return registry.OpenKey(hives[hive], sub, access)
}

func (s *windowsSystem) autoruns() (map[string]setting, error) { return readAutoruns(autorunKeys) }

func readAutoruns(paths []string) (map[string]setting, error) {
	out := map[string]setting{}
	for _, path := range paths {
		err := eachValue(path, func(key registry.Key, name string) error {
			text, kind, err := key.GetStringValue(name)
			if errors.Is(err, registry.ErrUnexpectedType) {
				err = nil // không phải chuỗi thì Windows không chạy; vẫn ghi lại để nhận ra mục mới
			}
			out[path+"|"+name] = setting{Kind: kind, Data: text}
			return err
		})
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func eachValue(path string, visit func(registry.Key, string) error) error {
	key, err := openRegistry(path, registry.QUERY_VALUE)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer key.Close()
	names, err := key.ReadValueNames(-1)
	if err != nil {
		return err
	}
	for _, name := range names {
		if err := visit(key, name); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}

func (s *windowsSystem) setAutorun(id string, old *setting) error {
	key, name, err := openValue(id, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer key.Close()
	switch {
	case old == nil:
		return key.DeleteValue(name)
	case old.Kind == registry.EXPAND_SZ:
		return key.SetExpandStringValue(name, old.Data)
	case old.Kind == registry.SZ:
		return key.SetStringValue(name, old.Data)
	}
	return errors.New("không khôi phục được mục không phải chuỗi")
}

const (
	steamUserKey   = `HKCU\Software\Valve\Steam`
	battleNetToken = `HKCU\Software\Blizzard Entertainment\Battle.net\UnifiedAuth`
)

func (s *windowsSystem) registryLogins() (map[string]string, error) {
	out := map[string]string{}
	add := func(path, only string) error {
		return eachValue(path, func(key registry.Key, name string) error {
			if only != "" && !strings.EqualFold(name, only) {
				return nil
			}
			size, _, err := key.GetValue(name, nil)
			if err != nil {
				return err
			}
			raw := make([]byte, size)
			if size > 0 {
				if _, _, err := key.GetValue(name, raw); err != nil {
					return err
				}
			}
			sum := sha256.Sum256(raw)
			out[path+"|"+name] = hex.EncodeToString(sum[:])
			return nil
		})
	}
	if err := add(steamUserKey, "AutoLoginUser"); err != nil {
		return nil, err
	}
	return out, add(battleNetToken, "")
}

func (s *windowsSystem) clearRegistryLogin(id string) error {
	key, name, err := openValue(id, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer key.Close()
	return key.DeleteValue(name)
}
