// Kích hoạt agent và giữ token WebSocket riêng của máy (thay AGENT_TOKEN dùng chung, 2026-12-18).
//
// Agent gửi agent_id + khóa cài đặt (bí mật của máy, pilot-private/installation) + sha256 của
// claim tới POST /api/v1/agents/enroll. Chưa có chủ máy → server trả "pending": tray mời chủ máy
// đăng nhập Discord (/pilot/connect#<claim>), agent hỏi lại vài giây một lần. Có chủ → server cấp
// token 24h; agent lưu vào pilot-private/agent-token và xin token mới khi còn dưới nửa hạn
// hoặc khi WebSocket bị từ chối (401: máy bị gỡ, token bị thu hồi).
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"pc-agent/internal/traystate"
)

// errUnauthorized: server từ chối token khi mở WebSocket.
var errUnauthorized = errors.New("server từ chối token agent")

// errRetryAfter: server giới hạn tần suất (429), chờ đúng Retry-After thay vì lùi theo cấp số nhân.
type errRetryAfter struct{ wait time.Duration }

func (e errRetryAfter) Error() string { return "server bận, thử lại sau " + e.wait.String() }

// retryAfter đọc Retry-After dạng số giây, giới hạn 1 giây – 10 phút.
func retryAfter(value string) time.Duration {
	seconds, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil || seconds < 1 {
		return time.Minute
	}
	return min(time.Duration(seconds)*time.Second, 10*time.Minute)
}

const (
	tokenRenewBefore = 12 * time.Hour
	// Hỏi lại nhanh trong lúc chủ máy có thể đang đăng nhập trên trình duyệt, sau đó thưa dần.
	pendingFastPoll  = 3 * time.Second
	pendingFastFor   = 15 * time.Minute
	pendingSlowPoll  = 30 * time.Second
	enrollRetryLimit = 5 * time.Minute
)

type agentToken struct {
	Token   string `json:"token"`
	Expires int64  `json:"expires"` // Unix giây
}

type enrollReply struct {
	Status       string `json:"status"`
	Token        string `json:"token"`
	Expires      int64  `json:"expires"`
	LoginResult  string `json:"login_result"`
	LoginUpdated int64  `json:"login_updated"`
}

type enroller struct {
	endpoint   string
	agentID    string
	installKey string
	claim      string // sha256(claim proof), hex
	path       string // file lưu token
	client     *http.Client
	tray       *trayPublisher
	now        func() time.Time
	sleep      func(context.Context, time.Duration) error
	rotate     func() (string, error) // đổi claim mới (rotateClaim)

	mu     sync.Mutex
	cached agentToken
}

// enrollEndpoint: wss://host:port/ws → https://host:port/api/v1/agents/enroll. ws:// chỉ cho
// phép tới máy local (chạy thử): token và khóa cài đặt là bí mật, không gửi qua mạng không mã hóa.
func enrollEndpoint(server string) (string, error) {
	u, err := url.Parse(server)
	if err != nil || u.Host == "" || u.User != nil {
		return "", fmt.Errorf("địa chỉ server không hợp lệ: %q", server)
	}
	switch u.Scheme {
	case "wss":
		u.Scheme = "https"
	case "ws":
		if h := u.Hostname(); h != "127.0.0.1" && h != "localhost" && h != "::1" {
			return "", errors.New("server phải dùng wss:// (chỉ máy local mới được dùng ws://)")
		}
		u.Scheme = "http"
	default:
		return "", fmt.Errorf("địa chỉ server phải là wss://: %q", server)
	}
	u.Path, u.RawQuery, u.Fragment = "/api/v1/agents/enroll", "", ""
	return u.String(), nil
}

func newEnroller(dir, server, agentID, installKey, claim string, tray *trayPublisher) (*enroller, error) {
	endpoint, err := enrollEndpoint(server)
	if err != nil {
		return nil, err
	}
	e := &enroller{
		endpoint: endpoint, agentID: agentID, installKey: installKey, claim: claimDigest(claim),
		path:   filepath.Join(dir, "pilot-private", "agent-token"),
		client: &http.Client{Timeout: 20 * time.Second},
		tray:   tray, now: time.Now, sleep: sleepCtx,
		rotate: func() (string, error) { return rotateClaim(dir) },
	}
	if data, err := os.ReadFile(e.path); err == nil {
		_ = json.Unmarshal(data, &e.cached)
	}
	return e, nil
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// Token trả token dùng được để mở WebSocket, chờ tới khi PC được kích hoạt nếu cần.
// force: bỏ token đang giữ (server vừa từ chối).
func (e *enroller) Token(ctx context.Context, force bool) (string, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	// Đã từng có token (đang gia hạn, hoặc vừa bị gỡ máy/thu hồi): đổi claim trước khi hỏi server.
	// PC chưa kích hoạt lần nào giữ claim cũ để link kích hoạt trên trình duyệt vẫn đúng.
	hadToken := e.cached.Token != ""
	if force {
		e.cached = agentToken{}
		_ = os.Remove(e.path)
	}
	if e.cached.Token != "" && time.Unix(e.cached.Expires, 0).Sub(e.now()) > tokenRenewBefore {
		return e.cached.Token, nil
	}
	if hadToken {
		e.rotateClaim()
	}
	pendingSince := time.Time{}
	retry := 5 * time.Second
	for {
		reply, err := e.request(ctx)
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		switch {
		case err != nil:
			// Token cũ còn hạn thì dùng tạm, lần kết nối sau xin lại.
			if e.cached.Token != "" && time.Unix(e.cached.Expires, 0).After(e.now().Add(time.Minute)) {
				log.Printf("chưa gia hạn được token agent: %v (dùng token hiện tại)", err)
				return e.cached.Token, nil
			}
			wait := retry
			var limited errRetryAfter
			if errors.As(err, &limited) {
				wait = limited.wait
			} else {
				retry = min(retry*2, enrollRetryLimit)
			}
			log.Printf("kích hoạt agent: %v (thử lại sau %s)", err, wait)
			e.tray.SetConn(traystate.ConnDisconnected, err)
			if err := e.sleep(ctx, wait); err != nil {
				return "", err
			}
			continue
		case reply.Status == "active":
			e.cached = agentToken{Token: reply.Token, Expires: reply.Expires}
			if err := e.save(); err != nil {
				log.Printf("không lưu được token agent: %v", err)
			}
			if !pendingSince.IsZero() {
				log.Println("PC đã được kích hoạt")
			}
			e.tray.SetActivation(false, nil)
			return reply.Token, nil
		default: // pending
			if pendingSince.IsZero() {
				pendingSince = e.now()
				log.Println("PC chưa kích hoạt: chờ chủ máy đăng nhập Discord trên tray")
			}
			e.cached = agentToken{}
			e.tray.SetActivation(true, &traystate.ServerStatus{LoginResult: reply.LoginResult, LoginUpdated: reply.LoginUpdated})
			wait := pendingFastPoll
			if e.now().Sub(pendingSince) > pendingFastFor {
				wait = pendingSlowPoll
			}
			if err := e.sleep(ctx, wait); err != nil {
				return "", err
			}
			retry = 5 * time.Second
		}
	}
}

func (e *enroller) rotateClaim() {
	if e.rotate == nil {
		return
	}
	proof, err := e.rotate()
	if err != nil {
		log.Printf("không đổi được claim: %v", err)
		return
	}
	e.claim = claimDigest(proof)
	e.tray.SetClaim(proof)
}

func (e *enroller) request(ctx context.Context) (enrollReply, error) {
	body, _ := json.Marshal(map[string]string{"agent_id": e.agentID, "install": e.installKey, "claim": e.claim})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.endpoint, bytes.NewReader(body))
	if err != nil {
		return enrollReply{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.client.Do(req)
	if err != nil {
		return enrollReply{}, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		switch {
		case resp.StatusCode == http.StatusTooManyRequests:
			return enrollReply{}, errRetryAfter{retryAfter(resp.Header.Get("Retry-After"))}
		case resp.StatusCode == http.StatusForbidden && bytes.Contains(data, []byte("HTTPS")):
			return enrollReply{}, errors.New("server đòi HTTPS: kiểm tra reverse proxy (Caddy) trước server")
		case resp.StatusCode == http.StatusForbidden:
			return enrollReply{}, errors.New("server từ chối định danh máy này (agent_id đã thuộc máy khác)")
		}
		return enrollReply{}, errors.New("server trả " + strconv.Itoa(resp.StatusCode))
	}
	var reply enrollReply
	if err := json.Unmarshal(data, &reply); err != nil {
		return enrollReply{}, fmt.Errorf("phản hồi kích hoạt không hợp lệ: %w", err)
	}
	if reply.Status == "active" && (len(reply.Token) != 64 || reply.Expires <= e.now().Unix()) {
		return enrollReply{}, errors.New("server trả token không hợp lệ")
	}
	if reply.Status != "active" && reply.Status != "pending" {
		return enrollReply{}, fmt.Errorf("trạng thái kích hoạt lạ: %q", reply.Status)
	}
	return reply, nil
}

func (e *enroller) save() error {
	data, err := json.Marshal(e.cached)
	if err != nil {
		return err
	}
	tmp := e.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, e.path)
}
