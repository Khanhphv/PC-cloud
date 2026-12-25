// Cài, đăng nhập và theo dõi Tailscale trên máy host: đường Moonlight dự phòng khi
// không vào thẳng được IP public (xem CLAUDE.md § Kiến trúc).
package hostsetup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"pc-agent/internal/proto"
)

func tailscaleStatus(ctx context.Context) proto.TailscaleStatus {
	exe := tailscaleExe()
	t := proto.TailscaleStatus{Installed: exe != "" && fileExists(exe)}
	if !t.Installed {
		return t
	}
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, exe, "ip", "-4")
	hideWindow(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Error = strings.TrimSpace(string(out))
		return t
	}
	t.IP = strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
	// Các mục dưới chỉ để cảnh báo/log (riêng ControlURL: server dùng để ẩn PC đang ở mạng Tailscale khác) (xem docs/moonlight-connectivity-checklist.md mục 2):
	// không chặn/sửa gì, lỗi đọc thì bỏ qua lặng lẽ, không tính vào t.Error.
	t.SuspiciousRoutes = tsSubnetRouteWarnings(ctx, exe)
	if prefs, ok := tsReadPrefs(ctx, exe); ok {
		t.ShieldsUp, t.ControlURL = prefs.ShieldsUp, prefs.ControlURL
	}
	return t
}

// SetupTailscale cài Tailscale (nếu chưa có) và đăng nhập bằng auth key do server cấp.
func (m *Manager) SetupTailscale(ctx context.Context, ts proto.TailscaleSetup) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !platSupported() {
		return errors.New("không hỗ trợ trên hệ điều hành này")
	}
	if ts.AuthKey == "" {
		return errors.New("thiếu auth key")
	}
	exe := tailscaleExe()
	if !fileExists(exe) {
		if !isElevated() {
			return errors.New("cần quyền Administrator để cài Tailscale")
		}
		log.Printf("tailscale: tải %s", m.cfg.TailscaleMSI)
		msi, err := download(ctx, m.cfg.TailscaleMSI, filepath.Join(m.cfg.Dir, "downloads", "tailscale.msi"), m.cfg.TailscaleSHA256)
		if err != nil {
			return err
		}
		log.Println("tailscale: đang cài...")
		if err := runMSI(ctx, msi, filepath.Join(m.cfg.Dir, "tailscale-install.log"), "TS_UNATTENDEDMODE=always"); err != nil {
			return err
		}
		for i := 0; i < 30 && !fileExists(exe); i++ {
			time.Sleep(time.Second)
		}
	}
	host, _ := os.Hostname()
	args := []string{"up", "--authkey=" + ts.AuthKey, "--unattended", "--hostname=" + sanitizeHost(host), "--reset"}
	if ts.LoginServer != "" {
		args = append(args, "--login-server="+ts.LoginServer)
	}
	var lastErr error
	for i := 0; i < 5; i++ { // service Tailscale có thể chưa sẵn sàng ngay sau khi cài
		cctx, cancel := context.WithTimeout(ctx, 60*time.Second)
		cmd := exec.CommandContext(cctx, exe, args...)
		hideWindow(cmd)
		out, err := cmd.CombinedOutput()
		cancel()
		if err == nil {
			log.Println("tailscale: đã kết nối")
			return nil
		}
		lastErr = fmt.Errorf("%v: %s", err, strings.ReplaceAll(strings.TrimSpace(string(out)), ts.AuthKey, "***"))
		time.Sleep(3 * time.Second)
	}
	return lastErr
}

// ---------- shields-up + subnet route lạ ----------

// cgnat: dải CGNAT Tailscale/Headscale dùng cho IP ảo trong tailnet (xem CLAUDE.md § Kiến trúc).
var cgnat = netip.MustParsePrefix("100.64.0.0/10")

// tsPeerInfo: phần cần từ 1 peer trong `tailscale status --json`.
type tsPeerInfo struct {
	HostName     string   `json:"HostName"`
	TailscaleIPs []string `json:"TailscaleIPs"`
	AllowedIPs   []string `json:"AllowedIPs"`
}

// suspiciousRoutes: peer nào advertise route (CIDR rộng hơn chính IP /32 hoặc /128 của nó) đè
// lên dải CGNAT của Tailscale -> nghi vấn subnet route lạ (checklist mục 2, "Use subnet
// routers"). Node khác trong tailnet cấu hình sai (hoặc cố ý) có thể khiến traffic của host/
// client đi lạc qua nó. Không phải lỗi của chính host này, chỉ cảnh báo.
func suspiciousRoutes(peers map[string]tsPeerInfo) []string {
	var out []string
	for _, p := range peers {
		own := map[string]bool{}
		for _, ip := range p.TailscaleIPs {
			own[ip] = true
		}
		for _, cidr := range p.AllowedIPs {
			pfx, err := netip.ParsePrefix(cidr)
			if err != nil {
				continue
			}
			if pfx.Bits() == 0 {
				continue // exit node: 0.0.0.0/0 hoặc ::/0 (route toàn bộ traffic), không phải subnet route lạ
			}
			if pfx.Bits() == pfx.Addr().BitLen() && own[pfx.Addr().String()] {
				continue // route đúng bằng chính IP của peer, không phải subnet route
			}
			if pfx.Overlaps(cgnat) {
				name := p.HostName
				if name == "" {
					name = "?"
				}
				out = append(out, name+" advertise route "+cidr)
			}
		}
	}
	sort.Strings(out) // map không giữ thứ tự, sort để kết quả ổn định
	return out
}

// tsSubnetRouteWarnings gọi `tailscale status --json` và áp suspiciousRoutes. Lỗi (binary cũ,
// timeout...) thì bỏ qua lặng lẽ.
func tsSubnetRouteWarnings(ctx context.Context, exe string) []string {
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, exe, "status", "--json")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	var st struct {
		Peer map[string]tsPeerInfo `json:"Peer"`
	}
	if json.Unmarshal(out, &st) != nil {
		return nil
	}
	return suspiciousRoutes(st.Peer)
}

// tsPrefs: phần cần từ `tailscale debug prefs`.
type tsPrefs struct {
	ShieldsUp  bool   // "Block incoming connections"
	ControlURL string // server điều phối đang đăng nhập
}

// tsReadPrefs đọc cấu hình Tailscale của chính host. CHƯA KIỂM CHỨNG: tên subcommand/field JSON có đúng với bản
// Tailscale ghim không (xem docs/unverified-on-windows.md) — lỗi hoặc không parse được thì ok=false, KHÔNG coi là
// lỗi của agent (t.Error ở tailscaleStatus không bị ảnh hưởng).
func tsReadPrefs(ctx context.Context, exe string) (tsPrefs, bool) {
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, exe, "debug", "prefs")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return tsPrefs{}, false
	}
	return parseTSPrefs(out)
}

func parseTSPrefs(out []byte) (tsPrefs, bool) {
	var prefs tsPrefs
	if json.Unmarshal(out, &prefs) != nil {
		return tsPrefs{}, false
	}
	return prefs, true
}
