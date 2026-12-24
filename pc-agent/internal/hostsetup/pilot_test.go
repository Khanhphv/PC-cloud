package hostsetup

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"pc-agent/internal/proto"
)

// pairedSunshine giữ danh sách client đã ghép nối và ghi lại thứ tự các lệnh ghi.
type pairedSunshine struct {
	clients  []map[string]string // name, uuid
	reject   string              // lệnh ghi bị Sunshine từ chối
	unlisted bool                // Sunshine không trả được danh sách client
	pending  bool                // đã có yêu cầu ghép nối đang chờ PIN
	commands []string
}

func (f *pairedSunshine) RoundTrip(r *http.Request) (*http.Response, error) {
	code, body := http.StatusOK, `{"status":true}`
	command := r.Method + " " + r.URL.Path
	switch command {
	case "GET /api/csrf-token":
		code = http.StatusNotFound
	case "GET /api/pin":
		body = `{"pairings":[]}`
		if f.pending {
			body = `{"pairings":[{"id":"0123456789abcdef0123456789abcdef","name":"pc-cloud-pair-1"}]}`
		}
	case "GET /api/clients/list":
		b, _ := json.Marshal(map[string]any{"named_certs": f.clients})
		body = string(b)
		if f.unlisted {
			body = `{"status":true}`
		}
	default:
		var input struct {
			UUID    string `json:"uuid"`
			Enabled *bool  `json:"enabled"`
		}
		_ = json.NewDecoder(r.Body).Decode(&input)
		entry := strings.TrimPrefix(command, "POST /api/")
		if input.UUID != "" {
			entry += " " + input.UUID
		}
		if input.Enabled != nil {
			entry += fmt.Sprintf(" enabled=%v", *input.Enabled)
		}
		f.commands = append(f.commands, entry)
		if f.reject != "" && strings.HasPrefix(entry, f.reject) {
			body = `{"status":false}`
		}
	}
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func (f *pairedSunshine) manager(t *testing.T) *Manager {
	old := insecureClient
	t.Cleanup(func() { insecureClient = old })
	insecureClient = &http.Client{Transport: f}
	m := &Manager{}
	m.creds.Store(&creds{User: "user", Pass: "password"})
	return m
}

func TestPilotPairReplacesPreviousDevice(t *testing.T) {
	const attempt = "0123456789abcdef0123456789abcdef"
	paired := []map[string]string{
		{"name": "pc-cloud-" + attempt, "uuid": "old-device"},
		{"name": "pc-cloud-ffffffffffffffffffffffffffffffff", "uuid": "other-session"},
		{"name": "Living room", "uuid": "owner-device"},
	}
	for _, tc := range []struct {
		name, clientName, reject string
		pending, wantErr         bool
		want                     []string
	}{
		{"disconnects the old device before accepting the new one", "pc-cloud-" + attempt, "", true, false,
			[]string{"clients/update old-device enabled=false", "clients/unpair old-device", "pin"}},
		{"keeps the old device until the new one reaches the host", "pc-cloud-" + attempt, "", false, true, nil},
		{"refuses the PIN when the old stream cannot be stopped", "pc-cloud-" + attempt, "clients/update", true, true,
			[]string{"clients/update old-device enabled=false"}},
		{"refuses the PIN when the old device stays paired", "pc-cloud-" + attempt, "clients/unpair", true, true,
			[]string{"clients/update old-device enabled=false", "clients/unpair old-device"}},
		{"leaves pairings alone outside a pilot session", "Living room", "", true, false, []string{"pin"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &pairedSunshine{clients: paired, reject: tc.reject, pending: tc.pending}
			err := f.manager(t).Pair(context.Background(), proto.PairRequest{AttemptID: "pair-1", PIN: "0123", Name: tc.clientName})
			if (err != nil) != tc.wantErr {
				t.Fatalf("error = %v, want error %v", err, tc.wantErr)
			}
			if !slices.Equal(f.commands, tc.want) {
				t.Fatalf("commands = %q, want %q", f.commands, tc.want)
			}
		})
	}
}

func TestPilotPairStopsEveryPreviousDevice(t *testing.T) {
	const name = "pc-cloud-0123456789abcdef0123456789abcdef"
	f := &pairedSunshine{pending: true, clients: []map[string]string{{"name": name, "uuid": "one"}, {"name": name, "uuid": "two"}}}
	m := f.manager(t)
	if err := m.Pair(context.Background(), proto.PairRequest{AttemptID: "pair-1", PIN: "0123", Name: name}); err != nil {
		t.Fatal(err)
	}
	want := []string{"clients/update one enabled=false", "clients/unpair one", "clients/update two enabled=false", "clients/unpair two", "pin"}
	if !slices.Equal(f.commands, want) {
		t.Fatalf("commands = %q, want %q", f.commands, want)
	}

	// Không đọc được danh sách thì không biết còn ai trong máy: từ chối thay vì để hai thiết bị cùng vào.
	f.commands, f.unlisted = nil, true
	if err := m.Pair(context.Background(), proto.PairRequest{AttemptID: "pair-1", PIN: "0123", Name: name}); err == nil || len(f.commands) > 0 {
		t.Fatalf("error %v, commands %q", err, f.commands)
	}
}

// Server bỏ cuộc sau 20 giây. Agent phải dừng trước đó, không thì PIN vẫn được gửi khi người thuê đã thấy báo lỗi.
func TestPairGivesUpBeforeTheServerDoes(t *testing.T) {
	f := &pairedSunshine{pending: true}
	m := f.manager(t)
	next := insecureClient.Transport
	var limit time.Duration
	insecureClient = &http.Client{Transport: pairTestTransport(func(r *http.Request) (*http.Response, error) {
		if end, ok := r.Context().Deadline(); ok && r.Method+r.URL.Path == "POST/api/pin" {
			limit = time.Until(end)
		}
		return next.RoundTrip(r)
	})}
	if err := m.Pair(context.Background(), proto.PairRequest{AttemptID: "pair-1", PIN: "0123", Name: "Living room"}); err != nil {
		t.Fatal(err)
	}
	if limit <= 0 || limit >= 20*time.Second {
		t.Fatalf("PIN request may run for %v", limit)
	}
}

func TestEndPilotDesktopRemovesOnlyThisSession(t *testing.T) {
	const attempt = "0123456789abcdef0123456789abcdef"
	f := &pairedSunshine{clients: []map[string]string{
		{"name": "pc-cloud-" + attempt, "uuid": "renter"},
		{"name": "Living room", "uuid": "owner-device"},
	}}
	if err := f.manager(t).EndPilotDesktop(context.Background(), attempt); err != nil {
		t.Fatal(err)
	}
	if want := []string{"clients/unpair renter", "apps/close"}; !slices.Equal(f.commands, want) {
		t.Fatalf("commands = %q, want %q", f.commands, want)
	}
}
