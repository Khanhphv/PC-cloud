package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"pc-agent/internal/traystate"
)

func TestEnrollEndpoint(t *testing.T) {
	cases := map[string]string{
		"wss://server.example:8443/ws": "https://server.example:8443/api/v1/agents/enroll",
		"ws://127.0.0.1:8081/ws?x=1":   "http://127.0.0.1:8081/api/v1/agents/enroll",
	}
	for in, want := range cases {
		if got, err := enrollEndpoint(in); err != nil || got != want {
			t.Errorf("enrollEndpoint(%q) = %q, %v", in, got, err)
		}
	}
	for _, bad := range []string{"ws://server.example/ws", "https://server.example/ws", "wss://user@server.example/ws", "::"} {
		if _, err := enrollEndpoint(bad); err == nil {
			t.Errorf("enrollEndpoint(%q) phải lỗi", bad)
		}
	}
}

// fakeEnrollServer: trả "pending" pendingFor lần đầu, sau đó cấp token mới mỗi lần.
func fakeEnrollServer(t *testing.T, pendingFor int32, status int) (*httptest.Server, *atomic.Int32) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		if r.URL.Path != "/api/v1/agents/enroll" || r.Method != http.MethodPost {
			t.Errorf("request lạ: %s %s", r.Method, r.URL.Path)
		}
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["agent_id"] != "pc-1" || len(body["install"]) != 64 || len(body["claim"]) != 64 {
			t.Errorf("body kích hoạt sai: %v", body)
		}
		if status != http.StatusOK {
			w.WriteHeader(status)
			return
		}
		if n <= pendingFor {
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "pending", "login_result": "cancelled", "login_updated": 5})
			return
		}
		token := strings.Repeat(string(rune('a'+n%6)), 64)
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "active", "token": token, "expires": time.Now().Add(24 * time.Hour).Unix()})
	}))
	t.Cleanup(srv.Close)
	return srv, &calls
}

func testEnroller(t *testing.T, srv *httptest.Server) (*enroller, string) {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "pilot-private"), 0o700); err != nil {
		t.Fatal(err)
	}
	server := strings.Replace(srv.URL, "http://", "ws://", 1) + "/ws"
	tray, _ := newTrayPublisher(dir, server, strings.Repeat("cd", 32), "pc-1")
	e, err := newEnroller(dir, server, "pc-1", strings.Repeat("ab", 32), strings.Repeat("cd", 32), tray)
	if err != nil {
		t.Fatal(err)
	}
	e.sleep = func(ctx context.Context, _ time.Duration) error { return ctx.Err() }
	return e, dir
}

func TestEnrollerWaitsForActivationThenCachesAndRenews(t *testing.T) {
	srv, calls := fakeEnrollServer(t, 2, http.StatusOK)
	e, dir := testEnroller(t, srv)
	var sawPending bool
	e.sleep = func(ctx context.Context, _ time.Duration) error {
		st := readState(t, dir)
		sawPending = sawPending || (st.NeedsLogin && st.Level == traystate.LevelAttention && st.LoginResult == "cancelled")
		return ctx.Err()
	}
	token, err := e.Token(t.Context(), false)
	if err != nil || len(token) != 64 || calls.Load() != 3 {
		t.Fatalf("token=%q err=%v calls=%d", token, err, calls.Load())
	}
	if !sawPending {
		t.Fatal("lúc chờ kích hoạt tray phải thấy needs_login + kết quả đăng nhập")
	}
	if st := readState(t, dir); st.NeedsLogin {
		t.Fatalf("đã kích hoạt mà tray vẫn mời đăng nhập: %+v", st)
	}

	// Token còn hạn dài: dùng lại, không gọi server; agent khởi động lại cũng đọc được từ file.
	if again, _ := e.Token(t.Context(), false); again != token || calls.Load() != 3 {
		t.Fatalf("phải dùng token đã lưu: %q calls=%d", again, calls.Load())
	}
	reloaded, err := newEnroller(dir, strings.Replace(srv.URL, "http://", "ws://", 1)+"/ws", "pc-1", e.installKey, strings.Repeat("cd", 32), nil)
	if err != nil || reloaded.cached.Token != token {
		t.Fatalf("khởi động lại phải đọc token đã lưu: %+v %v", reloaded, err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "pilot-private", "agent-token"))
	if err != nil || !strings.Contains(string(data), token) {
		t.Fatalf("token phải được lưu: %s %v", data, err)
	}

	// Còn dưới 12h → xin token mới.
	e.cached.Expires = time.Now().Add(time.Hour).Unix()
	renewed, _ := e.Token(t.Context(), false)
	if renewed == token || calls.Load() != 4 {
		t.Fatalf("phải gia hạn token: %q calls=%d", renewed, calls.Load())
	}
	// Server từ chối (401) → bỏ token, xin lại.
	forced, _ := e.Token(t.Context(), true)
	if forced == renewed || calls.Load() != 5 {
		t.Fatalf("force phải xin token mới: %q calls=%d", forced, calls.Load())
	}
}

func TestEnrollerFallsBackToValidTokenWhenServerFails(t *testing.T) {
	srv, _ := fakeEnrollServer(t, 0, http.StatusServiceUnavailable)
	e, _ := testEnroller(t, srv)
	e.cached = agentToken{Token: strings.Repeat("f", 64), Expires: time.Now().Add(time.Hour).Unix()}
	if token, err := e.Token(t.Context(), false); err != nil || token != e.cached.Token {
		t.Fatalf("server lỗi mà token cũ còn hạn thì dùng tạm: %q %v", token, err)
	}

	// Không có token và server từ chối định danh: thử lại tới khi ctx bị hủy, không trả token rỗng.
	forbidden, calls := fakeEnrollServer(t, 0, http.StatusForbidden)
	e2, _ := testEnroller(t, forbidden)
	ctx, cancel := context.WithCancel(t.Context())
	e2.sleep = func(context.Context, time.Duration) error {
		if calls.Load() >= 2 {
			cancel()
		}
		return ctx.Err()
	}
	if token, err := e2.Token(ctx, false); err == nil || token != "" {
		t.Fatalf("bị từ chối phải chờ, được %q %v", token, err)
	}
}

func TestTrayAutoOpensActivationOnce(t *testing.T) {
	now := time.Now()
	st := &traystate.State{NeedsLogin: true, Login: "https://server.example/pilot/connect#ab", Updated: now.Unix()}
	var tr traystate.Tracker
	if !tr.AutoLogin(st, now) {
		t.Fatal("lần đầu thấy PC chưa kích hoạt phải tự mở trang đăng nhập")
	}
	if tr.AutoLogin(st, now) {
		t.Fatal("chỉ tự mở một lần")
	}
	if v := tr.Present(st, now); !strings.Contains(v.Detail, "Đang chờ đăng nhập Discord") {
		t.Fatalf("sau khi tự mở phải báo đang chờ: %+v", v)
	}
	var other traystate.Tracker
	if other.AutoLogin(&traystate.State{NeedsLogin: true, Login: "file:///c:/x", Updated: now.Unix()}, now) {
		t.Fatal("không mở link không an toàn")
	}
	if other.AutoLogin(&traystate.State{NeedsLogin: false, Login: st.Login, Updated: now.Unix()}, now) {
		t.Fatal("PC đã kích hoạt thì không tự mở")
	}
}

func TestEnrollerRotatesClaimOnceItHadToken(t *testing.T) {
	srv, _ := fakeEnrollServer(t, 0, http.StatusOK)
	e, dir := testEnroller(t, srv)
	install, proof, err := installationSecrets(dir)
	if err != nil {
		t.Fatal(err)
	}
	e.rotate = func() (string, error) { return rotateClaim(dir) }
	e.claim = claimDigest(proof)
	e.tray, _ = newTrayPublisher(dir, "wss://pc.example/ws", proof, "pc-1")

	// Chưa từng có token (đang chờ kích hoạt): giữ claim để link trên trình duyệt còn đúng.
	if _, err := e.Token(t.Context(), false); err != nil || e.claim != claimDigest(proof) {
		t.Fatalf("lần kích hoạt đầu không được đổi claim: %v", err)
	}
	// Bị từ chối token (gỡ máy/thu hồi): đổi claim, giữ khóa cài đặt; tray nhận link mới.
	if _, err := e.Token(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	install2, proof2, err := installationSecrets(dir)
	if err != nil || install2 != install || proof2 == proof || e.claim != claimDigest(proof2) {
		t.Fatalf("phải đổi claim, giữ install: %v", err)
	}
	if st := readState(t, dir); !strings.HasSuffix(st.Login, "#"+proof2) {
		t.Fatalf("tray phải có link claim mới: %q", st.Login)
	}
}

func TestEnrollerHonoursRetryAfter(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			w.Header().Set("Retry-After", "42")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "active", "token": strings.Repeat("a", 64), "expires": time.Now().Add(24 * time.Hour).Unix()})
	}))
	t.Cleanup(srv.Close)
	e, _ := testEnroller(t, srv)
	var waits []time.Duration
	e.sleep = func(ctx context.Context, d time.Duration) error { waits = append(waits, d); return ctx.Err() }
	if _, err := e.Token(t.Context(), false); err != nil || len(waits) != 1 || waits[0] != 42*time.Second {
		t.Fatalf("phải chờ đúng Retry-After: %v %v", waits, err)
	}
	if retryAfter("") != time.Minute || retryAfter("99999") != 10*time.Minute {
		t.Fatal("Retry-After thiếu/quá lớn phải về mặc định/giới hạn")
	}
}
