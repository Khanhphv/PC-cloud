package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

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

type trayState struct {
	LoginResult  string `json:"login_result"`
	LoginUpdated int64  `json:"login_updated"`
	Account      string `json:"account"`
	Name         string `json:"name"`
	Status       string `json:"status"`
	Advice       string `json:"advice"`
	Manage       string `json:"manage"`
	Login        string `json:"login"`
	Updated      int64  `json:"updated"`
}

func publishTray(dir, server, proof string, state trayState) error {
	u, err := url.Parse(server)
	if err != nil || u.Scheme != "wss" || u.Host == "" || u.User != nil {
		return errors.New("pilot requires WSS")
	}
	base := "https://" + u.Host
	state.Login = base + "/pilot/connect#" + proof
	state.Manage = base + "/owner"
	state.Updated = time.Now().Unix()
	b, err := json.Marshal(state)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "pilot-status", "state.json")
	tmp, err := os.CreateTemp(filepath.Dir(path), "state-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.Write(b); err != nil {
		tmp.Close()
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
func claimDigest(proof string) string {
	data, _ := hex.DecodeString(strings.TrimSpace(proof))
	h := sha256.Sum256(data)
	return hex.EncodeToString(h[:])
}
