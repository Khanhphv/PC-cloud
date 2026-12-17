package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// Định danh cài đặt pilot. Trạng thái cho tray: xem traypub.go.
//
// The installer creates pilot-private with an administrator-only ACL and
// pilot-status with read access for the interactive tray user.
func installationSecrets(dir string) (string, string, error) {
	path := filepath.Join(dir, "pilot-private", "installation")
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		data = make([]byte, 64)
		rand.Read(data)
		f, e := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e != nil {
			return "", "", e
		}
		if _, e = f.Write(data); e == nil {
			e = f.Sync()
		}
		closeErr := f.Close()
		if e != nil {
			return "", "", e
		}
		if closeErr != nil {
			return "", "", closeErr
		}
	} else if err != nil {
		return "", "", err
	}
	if len(data) != 64 {
		return "", "", errors.New("invalid persistent pilot identity")
	}
	return hex.EncodeToString(data[:32]), hex.EncodeToString(data[32:]), nil
}

func claimDigest(proof string) string {
	data, _ := hex.DecodeString(strings.TrimSpace(proof))
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}
