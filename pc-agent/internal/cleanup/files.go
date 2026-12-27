package cleanup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

var (
	errReplaced = errors.New("thư mục đã bị thay bằng thư mục khác trong phiên")
	errLink     = errors.New("đường dẫn đi qua link, không dọn để tránh xóa nhầm chỗ khác")
)

// tree: những gì có sẵn trong một thư mục cá nhân. Mục được coi là có sẵn khi trùng đường dẫn (ứng dụng ghi đè file
// bằng cách tạo file mới rồi đổi tên) hoặc trùng định danh file (khách đổi tên, chuyển chỗ file của chủ máy).
type tree struct {
	Label   string            `json:"label"`
	Path    string            `json:"path"`
	Shallow bool              `json:"shallow,omitempty"`
	Recycle bool              `json:"recycle,omitempty"`
	ID      string            `json:"id,omitempty"`     // rỗng: lúc chụp chưa có thư mục này
	Parent  string            `json:"parent,omitempty"` // định danh thư mục cha, chỉ khi ID rỗng
	Entries map[string]string `json:"entries,omitempty"`
	Error   string            `json:"error,omitempty"` // không chụp được: lúc dọn để nguyên
}

func captureTree(ctx context.Context, f folder, limit *budget) (tree, error) {
	t := tree{Label: f.Label, Path: f.Path, Shallow: f.Shallow, Recycle: f.Recycle, Entries: map[string]string{}}
	root, id, err := openDir(f.Path)
	if errors.Is(err, fs.ErrNotExist) {
		parent, parentID, err := openDir(filepath.Dir(f.Path))
		if errors.Is(err, fs.ErrNotExist) {
			return t, nil
		}
		if err != nil {
			return t, err
		}
		parent.Close()
		t.Parent = parentID
		return t, nil
	}
	if err != nil {
		return t, err
	}
	defer root.Close()
	t.ID = id
	var walk func(rel string) error
	walk = func(rel string) error {
		entries, err := readDir(root, rel)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if err := limit.take(ctx); err != nil {
				return err
			}
			child := filepath.Join(rel, e.Name())
			id, _, err := fileID(filepath.Join(f.Path, child))
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err != nil {
				return err // thiếu định danh thì về sau có thể xóa nhầm file của chủ máy mà khách chuyển chỗ
			}
			t.Entries[pathKey(child)] = id
			// IsDir là false với junction và symlink, nên không bao giờ đi theo link.
			if e.IsDir() && !f.Shallow {
				if err := walk(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return t, walk(".")
}

// sweep xóa mục mới rồi quét lại để chắc không còn sót. own: định danh mọi thứ có sẵn trên máy lúc chụp (taken).
//
// Mục lạ mà giờ tạo cũ hơn lúc chụp thì có thể là file của chủ máy ở chỗ không theo dõi, bị khách kéo vào đây hoặc bỏ
// vào Thùng rác: không xóa và báo lỗi. Giờ tạo chỉ dùng để từ chối xóa, nên khách chỉnh đồng hồ cũng chỉ làm PC về xác
// nhận tay.
func (t tree) sweep(ctx context.Context, own map[string]bool, taken time.Time) error {
	root, id, err := openDir(t.Path)
	if errors.Is(err, fs.ErrNotExist) {
		if t.ID != "" {
			return errors.New("thư mục đã mất trong phiên")
		}
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	if t.ID == "" {
		// Cả thư mục mới xuất hiện trong phiên. Thư mục cha phải đúng là thư mục lúc chụp.
		parent, parentID, err := openDir(filepath.Dir(t.Path))
		if err != nil {
			return err
		}
		parent.Close()
		if t.Parent == "" || t.Parent != parentID {
			return errReplaced
		}
	} else if t.ID != id {
		return errReplaced
	}
	var removeErr error
	left, unsure := 0, 0
	// stuck: một mục không đọc được thì bỏ qua, vẫn dọn các mục khác. Đếm ở lượt quét lại.
	stuck := func(remove bool, err error) {
		removeErr = bare(err)
		if !remove {
			left++
		}
	}
	// visit trả true nếu trong rel còn mục có sẵn từ trước.
	var visit func(rel string, remove bool) (bool, error)
	visit = func(rel string, remove bool) (bool, error) {
		entries, err := readDir(root, rel)
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		if err != nil {
			return true, err
		}
		kept := false
		for _, e := range entries {
			if err := ctx.Err(); err != nil {
				return true, err
			}
			child := filepath.Join(rel, e.Name())
			if t.Recycle && t.pairedInfo(root, rel, e.Name()) {
				kept = true
				continue
			}
			oldID, known := t.Entries[pathKey(child)]
			// Windows cắt dấu chấm và dấu cách ở cuối tên, nên thao tác trên "a.txt." có thể trúng "a.txt" của chủ máy.
			if strings.TrimRight(e.Name(), ". ") != e.Name() {
				kept = true
				if !remove && (!known || e.IsDir()) {
					left++
				}
				continue
			}
			if isLink := e.Type()&(fs.ModeSymlink|fs.ModeIrregular) != 0; !known || isLink {
				id, born, err := fileID(filepath.Join(t.Path, child))
				if errors.Is(err, fs.ErrNotExist) {
					if !remove {
						left++ // có tên trong thư mục mà không mở được theo tên: chưa chắc đã sạch
					}
					continue
				}
				if err != nil { // chưa biết có phải của chủ máy hay không thì không xóa
					kept = true
					stuck(remove, err)
					continue
				}
				replaced := known && id != oldID
				known = own[id]
				if replaced || !known && born.Before(taken) {
					kept = true
					if !remove {
						unsure++
					}
					continue
				}
			}
			keptInside := false
			// Thư mục có sẵn trong tree Shallow: không biết bên trong vốn có gì nên không động vào.
			if e.IsDir() && (!known || !t.Shallow) {
				if keptInside, err = visit(child, remove); err != nil {
					if ctx.Err() != nil {
						return true, err
					}
					stuck(remove, err)
				}
			}
			if known || keptInside {
				kept = true
				continue
			}
			if !remove {
				left++
				continue
			}
			if err := root.Remove(child); err != nil && !errors.Is(err, fs.ErrNotExist) {
				removeErr = bare(err)
			}
		}
		return kept, nil
	}
	if _, err := visit(".", true); err != nil {
		return err
	}
	if _, err := visit(".", false); err != nil {
		return err
	}
	if unsure > 0 {
		return fmt.Errorf("có %d mục cũ bị chuyển tới hoặc bị thay, không tự xóa vì có thể là của chủ máy", unsure)
	}
	if left > 0 {
		if removeErr != nil {
			return fmt.Errorf("còn %d mục không dọn được: %w", left, removeErr)
		}
		return fmt.Errorf("còn %d mục mới", left)
	}
	return nil
}

// pairedInfo: name là file $I… (tên và chỗ cũ) của một mục $R… còn trong Thùng rác. Bỏ $I… thì mục đó không khôi phục
// được nữa.
func (t tree) pairedInfo(root *os.Root, rel, name string) bool {
	id, ok := strings.CutPrefix(name, "$I")
	if !ok || rel != "." {
		return false
	}
	_, err := root.Lstat("$R" + id)
	return err == nil
}

// loginState: dữ liệu đăng nhập của một ứng dụng lúc chụp.
type loginState struct {
	Label  string `json:"label"`
	Base   string `json:"base"`
	Rel    string `json:"rel"`
	BaseID string `json:"base_id,omitempty"`
	Print  string `json:"print,omitempty"` // rỗng: chưa có dữ liệu
	Error  string `json:"error,omitempty"` // không chụp được: lúc dọn để nguyên
}

func captureLogin(ctx context.Context, l login, limit *budget) (loginState, error) {
	s := loginState{Label: l.Label, Base: l.Base, Rel: l.Rel}
	root, id, err := openDir(l.Base)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	defer root.Close()
	s.BaseID = id
	// Trình duyệt chạy nền giữ khóa file của nó. Lúc dọn thì ứng dụng đã bị đóng, còn khóa là chưa dọn được.
	s.Print, err = fingerprint(ctx, root, l.Rel, limit, statLocked)
	return s, err
}

// clear xóa dữ liệu đăng nhập nếu nó đổi trong phiên.
func (s loginState) clear(ctx context.Context) error {
	root, id, err := openDir(s.Base)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	// Lúc chụp chưa cài ứng dụng thì không có gì để so. Base là thư mục hệ thống hoặc thư mục cài trong Program Files.
	if s.BaseID != "" && s.BaseID != id {
		return errReplaced
	}
	print, err := fingerprint(ctx, root, s.Rel, &budget{left: maxEntries}, (*os.Root).Lstat)
	if err != nil && !errors.Is(err, errTooMany) {
		return err
	}
	if err == nil && (print == "" || print == s.Print) {
		return nil
	}
	if err := root.RemoveAll(s.Rel); err != nil {
		return err
	}
	if _, err := root.Lstat(s.Rel); !errors.Is(err, fs.ErrNotExist) {
		return errors.New("dữ liệu đăng nhập vẫn còn sau khi xóa")
	}
	return nil
}

// fingerprint: tên, kích thước và giờ sửa của rel tới độ sâu 3, đủ để thấy trình duyệt hoặc launcher đã chạy.
// Rỗng nếu rel không tồn tại.
func fingerprint(ctx context.Context, root *os.Root, rel string, limit *budget,
	stat func(*os.Root, string) (fs.FileInfo, error)) (string, error) {
	parts := strings.Split(filepath.ToSlash(rel), "/")
	for i := range parts {
		info, err := stat(root, filepath.Join(parts[:i+1]...))
		if errors.Is(err, fs.ErrNotExist) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		last := i == len(parts)-1
		if !info.IsDir() && (!last || !info.Mode().IsRegular()) {
			return "", errLink
		}
	}
	h := sha256.New()
	var add func(rel string, depth int) error
	add = func(rel string, depth int) error {
		if err := limit.take(ctx); err != nil {
			return err
		}
		info, err := stat(root, rel)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%s\x00%d\x00%d\n", rel, info.Size(), info.ModTime().UnixNano())
		if !info.IsDir() || depth == 0 {
			return nil
		}
		entries, err := readDir(root, rel)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if err := add(filepath.Join(rel, e.Name()), depth-1); err != nil {
				return err
			}
		}
		return nil
	}
	if err := add(filepath.Clean(filepath.FromSlash(rel)), 3); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// statLocked như Root.Lstat nhưng đọc được cả file đang bị khóa. Trên Windows, Root.Lstat phải mở file với quyền đọc nên
// lỗi khi ứng dụng khác giữ độc quyền (Edge, Chrome với file Cookies); khi đó lấy thông tin từ danh sách của thư mục cha.
// Danh sách này có thể cũ hơn thực tế tới khi ứng dụng đóng file: chỉ làm dữ liệu bị coi là đã đổi, không ngược lại.
func statLocked(root *os.Root, rel string) (fs.FileInfo, error) {
	info, err := root.Lstat(rel)
	if err == nil || errors.Is(err, fs.ErrNotExist) {
		return info, err
	}
	entries, dirErr := readDir(root, filepath.Dir(rel))
	if dirErr != nil {
		return nil, err
	}
	for _, e := range entries {
		if pathKey(e.Name()) == pathKey(filepath.Base(rel)) {
			return e.Info()
		}
	}
	return nil, fs.ErrNotExist // file tạm của trình duyệt vừa bị xóa
}

// openDir mở thư mục thật (không phải link) và trả định danh của đúng thư mục đã mở.
func openDir(path string) (*os.Root, string, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, "", err
	}
	if !info.IsDir() {
		return nil, "", errLink
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, "", err
	}
	f, err := root.Open(".")
	if err == nil {
		var id string
		id, err = handleID(f)
		f.Close()
		if err == nil {
			return root, id, nil
		}
	}
	root.Close()
	return nil, "", err
}

func readDir(root *os.Root, rel string) ([]fs.DirEntry, error) {
	f, err := root.Open(rel)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	entries, err := f.ReadDir(-1)
	// Thùng rác: xét $R… trước $I… để biết mục nào còn được giữ.
	slices.SortFunc(entries, func(a, b fs.DirEntry) int { return strings.Compare(b.Name(), a.Name()) })
	return entries, err
}
