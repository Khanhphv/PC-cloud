//go:build !windows

package cleanup

import (
	"errors"
	"fmt"
	"os"
	"syscall"
	"time"
)

func newSystem() system { return nil }

func pathKey(rel string) string { return rel }

func samePath(a, b string) bool { return a == b }

// fileID trả định danh và giờ tạo. Ngoài Windows chỉ dùng cho test nên lấy giờ sửa thay giờ tạo.
func fileID(path string) (string, time.Time, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return "", time.Time{}, err
	}
	id, err := infoID(info)
	return id, info.ModTime(), err
}

func handleID(f *os.File) (string, error) {
	info, err := f.Stat()
	if err != nil {
		return "", err
	}
	return infoID(info)
}

func infoID(info os.FileInfo) (string, error) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return "", errors.New("không đọc được định danh file")
	}
	return fmt.Sprintf("%d-%d", st.Dev, st.Ino), nil
}
