package cleanup

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func loadPlaces(windowsDir string) (places, error) {
	// Đọc ProfileList ở HKLM, không theo biến môi trường hay HKCU.
	profile, err := windows.GetCurrentProcessToken().GetUserProfileDirectory()
	if err != nil {
		return places{}, err
	}
	p := places{profile: filepath.Clean(profile), protected: []string{windowsDir}}
	for _, id := range []*windows.KNOWNFOLDERID{windows.FOLDERID_ProgramFiles, windows.FOLDERID_ProgramFilesX86, windows.FOLDERID_ProgramData} {
		dir, err := windows.KnownFolderPath(id, windows.KF_FLAG_DONT_VERIFY)
		if err != nil {
			return places{}, err
		}
		p.protected = append(p.protected, dir)
	}
	if steam := steamDir(); steam != "" {
		p.protected = append(p.protected, steam)
	}
	p.synced, err = syncRoots()
	return p, err
}

// syncRoots: thư mục mà OneDrive, iCloud, Dropbox... đăng ký với Windows, cộng thư mục OneDrive ghi riêng.
func syncRoots() ([]string, error) {
	var out []string
	const manager = `SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager`
	providers, err := subkeys(registry.LOCAL_MACHINE, manager)
	if err != nil {
		return nil, err
	}
	for _, name := range providers {
		if err := eachValue(`HKLM\`+manager+`\`+name+`\UserSyncRoots`, func(key registry.Key, value string) error {
			return appendPath(&out, key, value)
		}); err != nil {
			return nil, err
		}
	}
	const oneDrive = `SOFTWARE\Microsoft\OneDrive\Accounts`
	accounts, err := subkeys(registry.CURRENT_USER, oneDrive)
	if err != nil {
		return nil, err
	}
	for _, name := range accounts {
		if err := eachValue(`HKCU\`+oneDrive+`\`+name, func(key registry.Key, value string) error {
			if !strings.EqualFold(value, "UserFolder") {
				return nil
			}
			return appendPath(&out, key, value)
		}); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func appendPath(out *[]string, key registry.Key, value string) error {
	path, _, err := key.GetStringValue(value)
	if errors.Is(err, registry.ErrUnexpectedType) {
		return nil
	}
	if err == nil && filepath.IsAbs(path) {
		*out = append(*out, filepath.Clean(path))
	}
	return err
}

func subkeys(hive registry.Key, path string) ([]string, error) {
	key, err := registry.OpenKey(hive, path, registry.ENUMERATE_SUB_KEYS)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer key.Close()
	return key.ReadSubKeyNames(-1)
}

// checkVolume: path phải ở ổ NTFS gắn trong và là đường dẫn thật, không qua junction, symlink hay tên ngắn (PROGRA~1),
// nếu không thì phần kiểm vị trí theo chuỗi ở places bị qua mặt. Chưa có path thì kiểm thư mục cha gần nhất.
func checkVolume(path string) error {
	root := filepath.VolumeName(path) + `\`
	name, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return err
	}
	if len(root) != len(`C:\`) || windows.GetDriveType(name) != windows.DRIVE_FIXED || fileSystem(root) != "NTFS" {
		return errFileStore
	}
	for {
		real, err := realPath(path)
		if errors.Is(err, fs.ErrNotExist) && len(path) > len(root) {
			path = filepath.Dir(path)
			continue
		}
		if err != nil {
			return err
		}
		if !strings.EqualFold(real, path) {
			return errLink
		}
		return nil
	}
}

func realPath(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetFinalPathNameByHandle(windows.Handle(f.Fd()), &buf[0], uint32(len(buf)), 0)
	if err != nil {
		return "", err
	}
	if n >= uint32(len(buf)) {
		return "", errLink
	}
	return strings.TrimPrefix(windows.UTF16ToString(buf[:n]), `\\?\`), nil
}

func fileSystem(root string) string {
	name, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return ""
	}
	buf := make([]uint16, windows.MAX_PATH+1)
	if windows.GetVolumeInformation(name, nil, 0, nil, nil, nil, &buf[0], uint32(len(buf))) != nil {
		return ""
	}
	return windows.UTF16ToString(buf)
}
