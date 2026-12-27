package cleanup

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Trần của một lần chụp. Vượt trần thì không chụp nữa và phiên đó để chủ máy tự kiểm: khách đang chờ vào máy.
const (
	maxEntries     = 50_000
	CaptureTimeout = 10 * time.Second
)

// 2: bản chụp có thể thiếu nhóm. Agent bản 1 đọc phải sẽ tưởng nhóm thiếu là máy trống rồi xóa cả của chủ máy.
const baselineSchema = 2

var errTooMany = errors.New("quá nhiều file để theo dõi")

// Baseline: trạng thái máy ngay trước khi khách vào.
type Baseline struct {
	Schema    int                `json:"schema"`
	Attempt   string             `json:"attempt"`
	Error     string             `json:"error,omitempty"` // chụp không được: phiên này không tự dọn
	User      string             `json:"user,omitempty"`
	Taken     time.Time          `json:"taken"`
	Folders   []tree             `json:"folders,omitempty"`
	Logins    []loginState       `json:"logins,omitempty"`
	Processes []string           `json:"processes,omitempty"`
	Autoruns  map[string]setting `json:"autoruns,omitempty"`
	Registry  map[string]string  `json:"registry,omitempty"`
	// Missing: nhóm không chụp được và lý do. Không biết đâu là của chủ máy nên lúc dọn để nguyên nhóm đó.
	Missing map[string]string `json:"missing,omitempty"`
}

const (
	groupProcesses = "ứng dụng đang mở"
	groupAutoruns  = "mục tự khởi động"
	groupRegistry  = "đăng nhập trong registry"
	groupLogins    = "dữ liệu đăng nhập"
	groupFolders   = "thư mục cá nhân"
)

func (b *Baseline) missing(group string) bool { _, ok := b.Missing[group]; return ok }

// Problems liệt kê những phần không chụp được, theo thứ tự cố định.
func (b *Baseline) Problems() []string {
	var out []string
	for _, group := range slices.Sorted(maps.Keys(b.Missing)) {
		out = append(out, group+": "+b.Missing[group])
	}
	for _, s := range b.Logins {
		if s.Error != "" {
			out = append(out, s.Label+": "+s.Error)
		}
	}
	for _, t := range b.Folders {
		if t.Error != "" {
			out = append(out, t.Label+": "+t.Error)
		}
	}
	return out
}

func (b *Baseline) hasLogin(l login) bool {
	for _, s := range b.Logins {
		if s.Rel == l.Rel && samePath(s.Base, l.Base) {
			return true
		}
	}
	return false
}

// ownIDs: định danh mọi thứ có sẵn trong các thư mục theo dõi. Gộp chung vì khách có thể chuyển file của chủ máy từ thư
// mục này sang thư mục khác, hoặc bỏ vào Thùng rác.
func (b *Baseline) ownIDs() map[string]bool {
	ids := map[string]bool{}
	for _, t := range b.Folders {
		if t.ID != "" {
			ids[t.ID] = true
		}
		for _, id := range t.Entries {
			ids[id] = true
		}
	}
	return ids
}

type budget struct{ left int }

func (b *budget) take(ctx context.Context) error {
	if b.left--; b.left < 0 {
		return errTooMany
	}
	return ctx.Err()
}

// Failed: baseline đánh dấu phiên không chụp được. Phải lưu lại để lệnh giữ máy gửi lặp không chụp khi khách đã vào.
func Failed(attempt string, err error) *Baseline {
	return &Baseline{Schema: baselineSchema, Attempt: attempt, Error: err.Error()}
}

// Save ghi baseline qua file tạm rồi đổi tên, nên không bao giờ để lại file viết dở.
func (b *Baseline) Save(path string) error {
	raw, err := json.Marshal(b)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".clean-baseline-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(raw)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// Load đọc baseline đã lưu. Bản của agent khác phiên bản thì không dùng.
func Load(path string) (*Baseline, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	b := &Baseline{}
	if err := json.Unmarshal(raw, b); err != nil {
		return nil, err
	}
	if b.Schema != baselineSchema && b.Schema != 1 { // bản 1 luôn chụp đủ mọi nhóm
		return nil, errors.New("bản chụp của phiên bản agent khác")
	}
	return b, nil
}
