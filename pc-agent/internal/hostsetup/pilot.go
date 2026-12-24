package hostsetup

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

// pilotClientPrefix đứng trước mã phiên trong tên client Sunshine của người thuê.
const pilotClientPrefix = "pc-cloud-"

func (m *Manager) EndPilotDesktop(ctx context.Context, attempt string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.currentCreds()
	clients, err := m.pilotClients(ctx, pilotClientPrefix+attempt)
	if err != nil {
		return err
	}
	for _, uuid := range clients {
		if err := m.sunshineAction(ctx, "/api/clients/unpair", map[string]any{"uuid": uuid}); err != nil {
			return err
		}
	}
	return m.sunshineAction(ctx, "/api/apps/close", map[string]any{})
}

// replacePilotDevice ngắt stream và xóa ghép nối của mọi thiết bị đang giữ phiên name, để mỗi phiên thuê chỉ có
// một thiết bị vào được máy. Chỉ unpair thì stream đang chạy vẫn sống: Sunshine ngắt nó khi client bị tắt.
func (m *Manager) replacePilotDevice(ctx context.Context, name string) error {
	if !strings.HasPrefix(name, pilotClientPrefix) {
		return nil
	}
	clients, err := m.pilotClients(ctx, name)
	if err != nil {
		return err
	}
	for _, uuid := range clients {
		if err := m.sunshineAction(ctx, "/api/clients/update", map[string]any{"uuid": uuid, "enabled": false}); err != nil {
			return err
		}
		if err := m.sunshineAction(ctx, "/api/clients/unpair", map[string]any{"uuid": uuid}); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) pilotClients(ctx context.Context, name string) ([]string, error) {
	code, b, err := m.api(ctx, "GET", "/api/clients/list", nil)
	var clients struct {
		Named []struct{ Name, UUID string } `json:"named_certs"`
	}
	if err != nil || code != 200 || json.Unmarshal(b, &clients) != nil || clients.Named == nil {
		return nil, errors.New("cannot verify Sunshine pairings")
	}
	var uuids []string
	for _, c := range clients.Named {
		if c.Name == name {
			uuids = append(uuids, c.UUID)
		}
	}
	return uuids, nil
}

func (m *Manager) sunshineAction(ctx context.Context, path string, input map[string]any) error {
	body, _ := json.Marshal(input)
	code, b, err := m.api(ctx, "POST", path, body)
	var result struct{ Status bool }
	if err != nil || code != 200 || json.Unmarshal(b, &result) != nil || !result.Status {
		return errors.New("Sunshine did not confirm " + path)
	}
	return nil
}
