package cleanup

import (
	"errors"
	"regexp"
	"strings"
)

// places: các thư mục trên máy Windows, dùng để kiểm vị trí thư mục cá nhân. Vị trí đó nằm trong HKCU nên khách sửa
// được, và nếu không ai trả lại thì phiên sau agent (quyền admin) sẽ dọn đúng chỗ khách trỏ tới.
//
// Đường dẫn đã qua filepath.Clean; đường dẫn ngắn (PROGRA~1) và đi qua link do checkVolume loại.
type places struct {
	profile   string   // C:\Users\<tên>, đọc từ HKLM
	protected []string // Windows, Program Files, ProgramData...
	synced    []string // thư mục đồng bộ đám mây
}

var (
	errMoved     = errors.New("thư mục đang trỏ tới chỗ của hệ thống, không tự dọn")
	errSynced    = errors.New("thư mục đang đồng bộ đám mây, xóa ở đây sẽ xóa cả trên máy khác")
	errAppData   = errors.New("AppData không nằm ở chỗ mặc định, không tự dọn")
	errFileStore = errors.New("thư mục nằm trên ổ mạng, ổ rời hoặc ổ không phải NTFS, không tự dọn")
)

// personal kiểm Desktop, Documents...: được chuyển sang chỗ khác, trừ chỗ của hệ thống và thư mục đồng bộ.
func (p places) personal(path string) error {
	if len(path) <= len(`C:\`) {
		return errMoved
	}
	for _, dir := range append([]string{p.profile + `\AppData`}, p.protected...) {
		if within(path, dir) || within(dir, path) {
			return errMoved
		}
	}
	for _, dir := range p.synced {
		if within(path, dir) || within(dir, path) {
			return errSynced
		}
	}
	for _, part := range strings.Split(strings.ToLower(path), `\`) {
		if strings.HasPrefix(part, "onedrive") {
			return errSynced
		}
	}
	return nil
}

func (p places) startup(path string) error {
	if !strings.EqualFold(path, p.profile+`\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup`) {
		return errMoved
	}
	return nil
}

func (p places) appData(local, roaming string) error {
	if !strings.EqualFold(local, p.profile+`\AppData\Local`) || !strings.EqualFold(roaming, p.profile+`\AppData\Roaming`) {
		return errAppData
	}
	return nil
}

var serviceExe = regexp.MustCompile(`(?i)^\s*(?:"([^"]+\.exe)"|(.+?\.exe)(?:\s|$))`)

// serviceDir trả thư mục cài của phần mềm từ lệnh chạy service, rỗng nếu không rõ hoặc thư mục quá rộng (gốc ổ đĩa,
// Program Files, trong Windows): chừa cả thư mục đó thì ứng dụng của khách cũng được chừa.
func serviceDir(command, windowsDir string, programs ...string) string {
	m := serviceExe.FindStringSubmatch(command)
	if m == nil {
		return ""
	}
	dir := m[1] + m[2]
	dir = dir[:max(strings.LastIndex(dir, `\`), 0)]
	if hasSuffixFold(dir, `\tools`) { // service của Sunshine nằm ở Sunshine\tools\sunshinesvc.exe
		dir = dir[:len(dir)-len(`\tools`)]
	}
	if len(dir) <= len(`C:\`) || dir[1] != ':' || within(dir, windowsDir) {
		return ""
	}
	for _, wide := range append([]string{windowsDir}, programs...) {
		if within(wide, dir) {
			return ""
		}
	}
	return dir
}

// within: path là dir hoặc nằm trong dir.
func within(path, dir string) bool {
	path, dir = strings.ToLower(path), strings.ToLower(strings.TrimRight(dir, `\`))
	return path == dir || strings.HasPrefix(path, dir+`\`)
}

func inside(path, dir string) bool { return within(path, dir) && len(path) > len(dir) }
