// Tray tự cập nhật cùng agent (2026-12-18): bản release nhúng pc-cloud-tray.exe vào pc-agent.exe
// (build tag embedtray), nên chữ ký Ed25519 của gói agent phủ luôn tray. Agent mới khởi động thấy
// pc-cloud-tray.exe đã cài khác bản nhúng thì dừng tray, thay file, chạy lại tray.
package main

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"path/filepath"
	"time"
)

const trayFile = "pc-cloud-tray.exe"

type trayControl struct {
	stop  func() error
	start func() error
	sleep func(time.Duration)
}

// syncTray trả true nếu đã thay tray. Chỉ cập nhật tray đã cài (bộ cài tạo task pc-cloud-tray);
// chạy tay/dev không có tray thì bỏ qua.
func syncTray(dir string, embedded []byte, ctl trayControl) (bool, error) {
	path := filepath.Join(dir, trayFile)
	if len(embedded) == 0 {
		return false, nil
	}
	current, err := fileDigest(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	want := sha256.Sum256(embedded)
	if bytes.Equal(current, want[:]) {
		return false, nil
	}
	staged := path + ".new"
	if err := os.WriteFile(staged, embedded, 0o755); err != nil {
		return false, err
	}
	defer os.Remove(staged)
	_ = ctl.stop()
	// Tray vừa bị dừng có thể còn giữ file vài giây.
	for attempt := 0; ; attempt++ {
		if err = os.Rename(staged, path); err == nil {
			break
		}
		if attempt >= 9 {
			_ = ctl.start()
			return false, err
		}
		ctl.sleep(time.Second)
	}
	return true, ctl.start()
}

func fileDigest(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return nil, err
	}
	return h.Sum(nil), nil
}
