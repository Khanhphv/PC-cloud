// Chuyển Tailscale của máy host từ mạng khác sang mạng PC Cloud (lệnh tailscale.switch).
package hostsetup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"pc-agent/internal/proto"
)

// Chờ máy thật sự lên mạng sau khi đăng nhập. Test đặt ngắn lại.
var (
	tailnetOnlineWait = 30 * time.Second
	tailnetOnlinePoll = time.Second
)

// CanSwitchTailnet: báo server là agent này hiểu lệnh tailscale.switch.
func (m *Manager) CanSwitchTailnet() bool { return platSupported() && m.cfg.Mode == "auto" }

// ErrTailnetBusy: có người vừa chạm chuột phím, để lúc khác.
var ErrTailnetBusy = errors.New("đang có người dùng máy, chưa chuyển mạng Tailscale")

const tailnetIdleSeconds = 60

// SwitchTailscale đưa máy đang ở mạng Tailscale khác sang mạng PC Cloud. Tài khoản cũ vẫn còn trong Tailscale để chủ
// máy chuyển lại được; vào mạng PC Cloud không xong thì tự quay về tài khoản cũ. switched=false và không lỗi: máy đã ở
// mạng PC Cloud từ trước. idle: số giây từ lần chạm chuột phím cuối.
func (m *Manager) SwitchTailscale(ctx context.Context, ts proto.TailscaleSetup, idle func() int64) (switched bool, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	exe := tailscaleExe()
	if !m.CanSwitchTailnet() || !fileExists(exe) {
		return false, errors.New("máy này không chuyển mạng Tailscale được")
	}
	// Server đã kiểm, nhưng lệnh có thể phải chờ m.mu khá lâu.
	if idle() < tailnetIdleSeconds {
		return false, ErrTailnetBusy
	}
	host, _ := os.Hostname()
	return switchTailnet(ctx, tailscaleCLI(exe), m.tailnetJournal(), ts, host)
}

// RecoverTailnet hoàn tất lần chuyển mạng bị ngắt giữa chừng (agent bị tắt, mất điện). Trả về true nếu máy đã vào được
// mạng PC Cloud mà lần đó chưa kịp báo. Không có gì dở dang thì không chạy lệnh nào.
func (m *Manager) RecoverTailnet(ctx context.Context) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	exe := tailscaleExe()
	if !fileExists(exe) {
		return false
	}
	return recoverTailnet(ctx, tailscaleCLI(exe), m.tailnetJournal())
}

func (m *Manager) tailnetJournal() string { return filepath.Join(m.cfg.Dir, "tailnet-switch.json") }

// tailnetMove: ghi ra đĩa trước khi rời mạng cũ, xóa khi máy đã yên ở một mạng.
type tailnetMove struct {
	Old    string `json:"old"`    // ID tài khoản Tailscale đang dùng trước khi chuyển
	Server string `json:"server"` // mạng muốn vào
}

type tsRunner func(ctx context.Context, args ...string) ([]byte, error)

func tailscaleCLI(exe string) tsRunner {
	return func(ctx context.Context, args ...string) ([]byte, error) {
		cmd := exec.CommandContext(ctx, exe, args...)
		hideWindow(cmd)
		out, err := cmd.Output()
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			err = fmt.Errorf("%w: %s", err, strings.TrimSpace(string(exit.Stderr)))
		}
		return out, err
	}
}

func switchTailnet(ctx context.Context, run tsRunner, journal string, ts proto.TailscaleSetup, host string) (bool, error) {
	if ts.AuthKey == "" || ts.LoginServer == "" {
		return false, errors.New("thiếu auth key hoặc địa chỉ mạng PC Cloud")
	}
	if tsOnServer(ctx, run, ts.LoginServer) {
		return false, nil // chủ máy vừa tự chuyển
	}
	// Không biết tài khoản đang dùng thì không quay lại được, nên không đụng vào.
	profiles, err := tsProfiles(ctx, run)
	if err != nil {
		return false, err
	}
	old := selectedProfile(profiles)
	if old == "" {
		return false, errors.New("Tailscale không có tài khoản nào đang dùng")
	}
	raw, err := json.Marshal(tailnetMove{Old: old, Server: ts.LoginServer})
	if err != nil {
		return false, err
	}
	if err := os.WriteFile(journal, raw, 0o600); err != nil {
		return false, err
	}

	// `login` tạo hồ sơ mới, giữ hồ sơ cũ. Không dùng `up`: lệnh đó từ chối đổi --login-server khi đang đăng nhập.
	args := []string{"login", "--login-server=" + ts.LoginServer, "--auth-key=" + ts.AuthKey, "--hostname=" + sanitizeHost(host), "--timeout=45s"}
	if runtime.GOOS == "windows" {
		args = append(args, "--unattended") // cờ này chỉ có trên Windows: không cần ai đăng nhập vào máy
	}
	log.Printf("tailscale: chuyển từ tài khoản %s sang mạng PC Cloud", old)
	_, err = tsRun(ctx, run, time.Minute, args...)
	if err == nil {
		err = tsWaitOnline(ctx, run, ts.LoginServer)
	}
	if err == nil {
		log.Println("tailscale: đã vào mạng PC Cloud, tài khoản cũ vẫn còn trong Tailscale")
		return true, os.Remove(journal)
	}
	err = errors.New(strings.ReplaceAll(err.Error(), ts.AuthKey, "***"))
	// ctx hủy khi agent dừng: vẫn cố trả máy về mạng cũ, không kịp thì RecoverTailnet làm ở lần chạy sau.
	if _, back := tsRun(context.WithoutCancel(ctx), run, time.Minute, "switch", old); back != nil {
		return false, fmt.Errorf("không vào được mạng PC Cloud (%w) và chưa quay lại được tài khoản cũ: %v", err, back)
	}
	_ = os.Remove(journal)
	return false, fmt.Errorf("không vào được mạng PC Cloud, đã quay lại tài khoản cũ: %w", err)
}

func recoverTailnet(ctx context.Context, run tsRunner, journal string) bool {
	raw, err := os.ReadFile(journal)
	if err != nil {
		return false
	}
	var move tailnetMove
	if json.Unmarshal(raw, &move) != nil || move.Old == "" || move.Server == "" {
		_ = os.Remove(journal)
		return false
	}
	profiles, err := tsProfiles(ctx, run)
	if err != nil {
		log.Printf("tailscale: lần chuyển mạng trước còn dở, sẽ thử lại: %v", err)
		return false
	}
	if selectedProfile(profiles) != "" {
		if !tsOnServer(ctx, run, move.Server) {
			_ = os.Remove(journal) // máy đang ở mạng cũ hoặc mạng chủ máy tự chọn
			return false
		}
		if tsWaitOnline(ctx, run, move.Server) == nil {
			_ = os.Remove(journal)
			log.Println("tailscale: đã vào mạng PC Cloud ở lần chuyển trước")
			return true
		}
	}
	known := false
	for _, p := range profiles {
		known = known || p.ID == move.Old
	}
	if known {
		if _, err := tsRun(ctx, run, time.Minute, "switch", move.Old); err != nil {
			log.Printf("tailscale: chưa quay lại được tài khoản cũ, sẽ thử lại: %v", err)
			return false
		}
		log.Println("tailscale: lần chuyển mạng trước bị ngắt, đã quay lại tài khoản cũ")
	}
	_ = os.Remove(journal)
	return false
}

func tsOnServer(ctx context.Context, run tsRunner, server string) bool {
	out, err := tsRun(ctx, run, 10*time.Second, "debug", "prefs")
	if err != nil {
		return false
	}
	prefs, ok := parseTSPrefs(out)
	return ok && sameHost(prefs.ControlURL, server)
}

func tsRun(ctx context.Context, run tsRunner, limit time.Duration, args ...string) ([]byte, error) {
	cctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	return run(cctx, args...)
}

type tsProfile struct {
	ID       string `json:"id"`
	Selected bool   `json:"selected"`
}

func selectedProfile(profiles []tsProfile) string {
	for _, p := range profiles {
		if p.Selected {
			return p.ID
		}
	}
	return ""
}

// tsProfiles: các tài khoản Tailscale trên máy. Chủ máy thường tự cài Tailscale từ trước; bản dưới 1.96 chưa có --json
// nên đọc bảng: cột đầu là ID, tài khoản đang dùng có dấu * ở cuối dòng.
func tsProfiles(ctx context.Context, run tsRunner) ([]tsProfile, error) {
	var profiles []tsProfile
	if out, err := tsRun(ctx, run, 10*time.Second, "switch", "--list", "--json"); err == nil && json.Unmarshal(out, &profiles) == nil {
		return profiles, nil
	}
	out, err := tsRun(ctx, run, 10*time.Second, "switch", "--list")
	if err != nil {
		return nil, fmt.Errorf("không đọc được tài khoản Tailscale đang dùng: %w", err)
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if header := strings.Fields(lines[0]); len(header) == 0 || header[0] != "ID" {
		return nil, errors.New("không đọc được danh sách tài khoản Tailscale")
	}
	profiles = nil
	for _, line := range lines[1:] {
		if fields := strings.Fields(line); len(fields) > 0 {
			profiles = append(profiles, tsProfile{ID: fields[0], Selected: strings.HasSuffix(fields[len(fields)-1], "*")})
		}
	}
	return profiles, nil
}

// tsWaitOnline: `login` báo xong chưa chắc máy đã lên mạng; Self.Online chỉ bật khi Headscale đã nhận máy.
func tsWaitOnline(ctx context.Context, run tsRunner, server string) error {
	for deadline := time.Now().Add(tailnetOnlineWait); ; {
		var st struct {
			BackendState string
			Self         struct{ Online bool }
		}
		out, err := tsRun(ctx, run, 10*time.Second, "status", "--json")
		if err == nil && json.Unmarshal(out, &st) == nil && st.BackendState == "Running" && st.Self.Online {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("đăng nhập %s xong nhưng máy chưa lên mạng (%s)", server, st.BackendState)
		}
		time.Sleep(tailnetOnlinePoll)
	}
}

func sameHost(a, b string) bool {
	x, errX := url.Parse(a)
	y, errY := url.Parse(b)
	return errX == nil && errY == nil && x.Hostname() != "" && x.Hostname() == y.Hostname()
}
