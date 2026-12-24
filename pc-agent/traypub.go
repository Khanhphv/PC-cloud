// Ghi trạng thái agent ra pilot-status/state.json cho tray (pc-cloud-tray.exe) đọc.
// Định dạng + logic tổng hợp nằm ở internal/traystate (dùng chung với tray).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"time"

	"pc-agent/internal/proto"
	"pc-agent/internal/traystate"
)

// trayStatusDir: thư mục chứa state.json. Bộ cài (install-release.ps1) tạo sẵn với ACL chỉ
// cho user desktop đọc; bộ cài cũ (install-agent.bat) không tạo → agent tự tạo, kế thừa ACL
// của thư mục agent.
const trayStatusDir = "pilot-status"

type trayPublisher struct {
	path           string
	login, manage  string // chỉ có ở chế độ pilot
	terms          string // trang Điều khoản sử dụng, cùng host
	loginBase      string
	mu             sync.Mutex
	in             traystate.Inputs
	now            func() time.Time
	lastWriteError string
}

// newTrayPublisher: claim rỗng = không phải pilot (không có link đăng nhập/quản lý). Luôn trả
// publisher dùng được; lỗi chỉ báo là không tạo được link (URL server không phải wss://) —
// không được làm agent dừng vì phần hiển thị.
func newTrayPublisher(dir, server, claim, agentID string) (*trayPublisher, error) {
	p := &trayPublisher{
		path: filepath.Join(dir, trayStatusDir, "state.json"),
		now:  time.Now,
		in: traystate.Inputs{AgentVersion: agentVersion, AgentID: agentID, Pilot: claim != "",
			Conn: traystate.ConnConnecting},
	}
	if claim != "" {
		u, err := url.Parse(server)
		if err != nil || u.Scheme != "wss" || u.Host == "" || u.User != nil {
			return p, errors.New("pilot requires WSS")
		}
		base := "https://" + u.Host
		p.login = base + "/pilot/connect#" + claim
		p.loginBase = base + "/pilot/connect#"
		p.manage = base + "/owner"
		p.terms = base + "/terms"
	}
	return p, nil
}

func (p *trayPublisher) update(f func(in *traystate.Inputs)) {
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	f(&p.in)
	p.writeLocked()
}

func (p *trayPublisher) SetConn(state string, err error) {
	p.update(func(in *traystate.Inputs) {
		// Đang thử kết nối lại sau khi mất: giữ "mất kết nối" tới khi nối được, tránh icon
		// nhấp nháy theo nhịp backoff.
		if state == traystate.ConnConnecting && in.Conn == traystate.ConnDisconnected {
			return
		}
		in.Conn, in.ConnError = state, ""
		if err != nil {
			in.ConnError = err.Error()
		}
	})
}

func (p *trayPublisher) SetHost(st proto.HostStatus) {
	p.update(func(in *traystate.Inputs) { in.Host = &st })
}

// SetClaim: agent vừa đổi claim mới (claim cũ có thể đã lộ: state.json, lịch sử trình duyệt).
func (p *trayPublisher) SetClaim(claim string) {
	if p == nil || p.loginBase == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.login = p.loginBase + claim
	p.writeLocked()
}

// SetActivation: pending = server báo PC chưa có chủ. login: kết quả đăng nhập Discord gần
// nhất từ tray (server trả kèm phản hồi kích hoạt) để tray báo hủy/bị từ chối.
func (p *trayPublisher) SetActivation(pending bool, login *traystate.ServerStatus) {
	p.update(func(in *traystate.Inputs) {
		in.Pending = pending
		if pending && login != nil {
			in.Server = login
		}
	})
}

func (p *trayPublisher) SetServer(s traystate.ServerStatus) {
	p.update(func(in *traystate.Inputs) { in.Server = &s })
}

// run ghi lại file định kỳ (heartbeat) để tray phân biệt "agent đang chạy" với "agent đã tắt".
func (p *trayPublisher) run(ctx context.Context) {
	if p == nil {
		return
	}
	p.update(func(*traystate.Inputs) {}) // ghi ngay, không đợi nhịp đầu
	t := time.NewTicker(traystate.HeartbeatEvery * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			p.update(func(*traystate.Inputs) {})
		}
	}
}

func (p *trayPublisher) writeLocked() {
	st := traystate.Compose(p.in)
	st.Login, st.Manage, st.Terms, st.Updated = p.login, p.manage, p.terms, p.now().Unix()
	err := writeTrayState(p.path, st)
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	if msg != p.lastWriteError && msg != "" {
		log.Printf("tray: không ghi được %s: %v", p.path, err)
	}
	p.lastWriteError = msg
}

func writeTrayState(path string, st traystate.State) error {
	b, err := json.Marshal(st)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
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
	// Windows: thay file thất bại nếu tray đang mở đọc đúng lúc đó (Go os.Open không có
	// FILE_SHARE_DELETE) → thử lại vài lần.
	for i := 0; ; i++ {
		if err = os.Rename(tmp.Name(), path); err == nil || i == 3 {
			return err
		}
		time.Sleep(50 * time.Millisecond)
	}
}
