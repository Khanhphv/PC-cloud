package hostsetup

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"pc-agent/internal/proto"
)

type pairTestTransport func(*http.Request) (*http.Response, error)

func (f pairTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestPairSubmitsSunshinePairingID(t *testing.T) {
	const attempt = "12345678-1234-4123-8123-123456789012"
	const id = "0123456789abcdef0123456789abcdef"
	old := insecureClient
	t.Cleanup(func() { insecureClient = old })
	var polls, posts int
	insecureClient = &http.Client{Transport: pairTestTransport(func(r *http.Request) (*http.Response, error) {
		var body string
		code := http.StatusOK
		switch r.Method + " " + r.URL.Path {
		case "GET /api/pin":
			polls++
			body = `{"pairings":[{"id":"11111111111111111111111111111111","name":"another client"}]}`
			if polls > 1 {
				body = `{"pairings":[{"id":"11111111111111111111111111111111","name":"another client"},{"id":"` + id + `","name":"pc-cloud-` + attempt + `"}]}`
			}
		case "GET /api/csrf-token":
			body = `{"csrf_token":"test-token"}`
		case "POST /api/pin":
			posts++
			var payload map[string]string
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatal(err)
			}
			if payload["pairing_id"] != id {
				code = http.StatusBadRequest
				body = `{"status":false}`
			} else {
				body = `{"status":true}`
			}
			if payload["name"] != "Client PC" || payload["pin"] != "0123" || r.Header.Get("X-CSRF-Token") != "test-token" {
				t.Errorf("invalid PIN request: %#v", payload)
			}
		default:
			t.Fatalf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	manager := &Manager{}
	manager.creds.Store(&creds{User: "user", Pass: "password"})
	if err := manager.Pair(context.Background(), proto.PairRequest{AttemptID: attempt, PIN: "0123", Name: "Client PC"}); err != nil {
		t.Fatal(err)
	}
	if polls != 2 || posts != 1 {
		t.Fatalf("got %d polls and %d PIN submissions", polls, posts)
	}
}

func TestPairPendingRequestErrorsAndLegacyFallback(t *testing.T) {
	const attempt = "12345678-1234-4123-8123-123456789012"
	const name = "pc-cloud-" + attempt
	for _, tc := range []struct {
		name        string
		pendingCode int
		pending     string
		wantError   string
	}{
		{"older Sunshine", http.StatusNotFound, "", ""},
		{"malformed list", http.StatusOK, `{}`, "danh sách ghép nối không hợp lệ"},
		{"invalid id", http.StatusOK, `{"pairings":[{"name":"` + name + `","id":"short"}]}`, "mã phiên ghép nối không hợp lệ"},
		{"ambiguous session", http.StatusOK, `{"pairings":[
			{"name":"` + name + `","id":"0123456789abcdef0123456789abcdef"},
			{"name":"` + name + `","id":"abcdef0123456789abcdef0123456789"}]}`, "nhiều phiên ghép nối cùng tên"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			old := insecureClient
			t.Cleanup(func() { insecureClient = old })
			var posts int
			insecureClient = &http.Client{Transport: pairTestTransport(func(r *http.Request) (*http.Response, error) {
				code, body := http.StatusOK, `{"status":true}`
				switch r.Method + " " + r.URL.Path {
				case "GET /api/pin":
					code, body = tc.pendingCode, tc.pending
				case "GET /api/csrf-token":
					code = http.StatusNotFound
				case "POST /api/pin":
					posts++
					var payload map[string]string
					if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
						t.Fatal(err)
					}
					if _, exists := payload["pairing_id"]; exists {
						t.Fatal("legacy request contained a pairing_id")
					}
				default:
					t.Fatalf("unexpected request: %s %s", r.Method, r.URL.Path)
				}
				return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}
			manager := &Manager{}
			manager.creds.Store(&creds{User: "user", Pass: "password"})
			err := manager.Pair(context.Background(), proto.PairRequest{AttemptID: attempt, PIN: "0123"})
			if tc.wantError == "" {
				if err != nil || posts != 1 {
					t.Fatalf("legacy submission: %d POSTs, error %v", posts, err)
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.wantError) || posts != 0 {
				t.Fatalf("expected %q and no PIN submission, got %v with %d POSTs", tc.wantError, err, posts)
			}
		})
	}
}
