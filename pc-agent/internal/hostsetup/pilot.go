package hostsetup

import (
	"context"
	"encoding/json"
	"errors"
)

func (m *Manager) EndPilotDesktop(ctx context.Context, attempt string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.creds == nil {
		m.creds = m.loadCreds()
	}
	action := func(path string, body []byte) error {
		code, b, err := m.api(ctx, "POST", path, body)
		var result struct{ Status bool }
		if err != nil || code != 200 || json.Unmarshal(b, &result) != nil || !result.Status {
			return errors.New("Sunshine did not confirm " + path)
		}
		return nil
	}
	code, b, err := m.api(ctx, "GET", "/api/clients/list", nil)
	var clients struct {
		Named []struct{ Name, UUID string } `json:"named_certs"`
	}
	if err != nil || code != 200 || json.Unmarshal(b, &clients) != nil || clients.Named == nil {
		return errors.New("cannot verify Sunshine pairings")
	}
	for _, c := range clients.Named {
		if c.Name != "pc-cloud-"+attempt {
			continue
		}
		data, _ := json.Marshal(map[string]string{"uuid": c.UUID})
		if err = action("/api/clients/unpair", data); err != nil {
			return err
		}
	}
	return action("/api/apps/close", []byte("{}"))
}
