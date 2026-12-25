// Package hostsetup tự cài, cấu hình và theo dõi Sunshine (+ Tailscale, Windows Firewall khi cần) trên máy host.
//
// Nguyên tắc:
//   - Tài khoản quản trị Sunshine do agent tự tạo, lưu mã hóa (DPAPI) trên máy, KHÔNG gửi lên server.
//   - Server chỉ ra lệnh ở mức cao (pair PIN, cài Tailscale), agent tự gọi API nội bộ của Sunshine.
//   - Chỉ chỉnh các key cấu hình cần thiết, giữ nguyên các thiết lập khác của người dùng.
package hostsetup

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"pc-agent/internal/proto"
)

const (
	// Sunshine là bản vá pilot TỰ BUILD (cổng kiểm hạn PcCloudLeaseGate), không phải MSI chính
	// hãng: upstream SunshineStream/Sunshine + pc-agent/sunshine/apply-pilot.py, build bởi
	// .github/workflows/sunshine-pilot-build.yml và phát hành ở Release của repo này (upstream hay
	// xóa tag prerelease cũ nên không tải thẳng từ upstream được). Nâng bản: sửa
	// pc-agent/sunshine/upstream.env, push tag sunshine-pilot-v<ver>-pc<N>, rồi đổi
	// SunshineReleaseTag + PinnedSunshineVersion + DefaultSunshineSHA256 (lấy từ file .sha256 của
	// release). Xem pc-agent/sunshine/README.md.
	PinnedSunshineVersion = "2026.1216.54335"
	SunshineReleaseTag    = "sunshine-pilot-v" + PinnedSunshineVersion + "-pc1"
	SunshineMSIName       = "Sunshine-pc-cloud-pilot-Windows-AMD64.msi"
	DefaultSunshineMSI    = "https://github.com/Khanhphv/PC-cloud/releases/download/" + SunshineReleaseTag + "/" + SunshineMSIName
	// SHA256 của MSI trong release SunshineReleaseTag (file .sha256 của release, KHÔNG phải digest
	// của zip artifact Actions). Để trống thì agent từ chối cài MSI mặc định, xem sunshineInstaller.
	DefaultSunshineSHA256 = "8d887da344df7c2c6d6c8e37aecf2955eee197a81c406476942f9bcde4d7cc97"
	// MinSunshineVersion: bản thấp hơn sẽ bị agent tự nâng cấp. v2026.906/v2026.914 có lỗi: mỗi lần pair
	// lại Sunshine thêm 1 bản ghi trùng cert, rồi từ chối client ("Client certificate identity is not
	// enabled", Moonlight báo 401) -> pair mãi không xong. Sửa ở #5737, có từ v2026.1202.204451.
	MinSunshineVersion = "2026.1202.204451"

	// Ghim Tailscale theo 1 phiên bản cụ thể (kèm SHA256), cùng lý do như Sunshine ở trên:
	// tránh vô tình kéo về bản mới chưa kiểm chứng qua URL "-latest-". Đổi phiên bản thì cập
	// nhật cả 2 hằng số dưới đây (lấy SHA256 từ https://pkgs.tailscale.com/stable/<file>.sha256).
	PinnedTailscaleVersion = "1.106.3"
	DefaultTailscaleMSI    = "https://pkgs.tailscale.com/stable/tailscale-setup-" + PinnedTailscaleVersion + "-amd64.msi"
	DefaultTailscaleSHA256 = "e395695f0dda1d6cbf50331f497c64de67afa2033d5f23bcb80c17e5d84e8f2f"
	defaultPort            = 47989
	credsFile              = "sunshine_creds.dat"
	adminUser              = "pcagent"
)

type Config struct {
	Mode            string // auto (tự cài + cấu hình) | check (chỉ báo cáo) | off
	Dir             string // thư mục của agent: lưu creds, file tải về, log cài đặt
	SunshineMSI     string
	SunshineSHA256  string // để trống = không kiểm tra
	TailscaleMSI    string
	TailscaleSHA256 string // để trống = không kiểm tra
	HasNVIDIA       bool
	// ShowCreds: in user/mật khẩu quản trị Sunshine ra console + agent.log (CHỈ ở máy host,
	// không gửi lên server). Mặc định tắt (từ 2026-12-23); bật khi debug bằng -show-creds=true.
	ShowCreds bool
	// CredsLog: logger riêng cho logCreds, KHÔNG được gắn vào log tập trung gửi lên server
	// (khác log.Default() dùng cho log thường) — cô lập theo đường ghi, không dựa vào lọc theo
	// chuỗi ký tự (dễ bỏ sót/lọc nhầm). Nil thì dùng log.Default() (vd trong test).
	CredsLog *log.Logger
}

type Manager struct {
	cfg Config
	mu  sync.Mutex
	// creds: chỉ ghi khi giữ m.mu. Atomic để Health đọc được trong lúc Ensure giữ m.mu lâu.
	creds       atomic.Pointer[creds]
	credsLogged *creds    // creds đã in ra log gần nhất, để chỉ in lại khi đổi
	upgradeAt   time.Time // lần gần nhất thử nâng cấp Sunshine, để không cài lại liên tục khi lỗi
	// pilotLinked: server báo PC đã liên kết tài khoản chủ máy (pilot.status có account). Chỉ
	// khi đó agent mới cài đè Sunshine bản vá: bản vá từ chối mọi client không có lease pilot,
	// kể cả Moonlight của chính chủ máy. Atomic vì Ensure giữ m.mu lâu.
	pilotLinked atomic.Bool
	pilotTries  int   // số lần đã thử cài đè bản vá trong tiến trình này
	pilotErr    error // lỗi lần cài đè gần nhất, báo lại tới lần thử sau
	// pilotFirewall: xem PilotFirewallError. Atomic vì vòng health đọc trong lúc Ensure giữ m.mu.
	pilotFirewall atomic.Pointer[string]
}

// SetPilotLinked: gọi khi nhận pilot.status từ server (account khác rỗng = đã liên kết chủ máy).
func (m *Manager) SetPilotLinked(linked bool) { m.pilotLinked.Store(linked) }

type creds struct {
	User string `json:"user"`
	Pass string `json:"pass"`
}

func New(cfg Config) *Manager {
	if cfg.Mode == "" {
		cfg.Mode = "auto"
	}
	if cfg.SunshineMSI == "" {
		cfg.SunshineMSI = DefaultSunshineMSI
	}
	// Chỉ tự gắn SHA256 mặc định khi dùng đúng URL mặc định; URL tự đặt thì để người dùng truyền SHA riêng.
	if cfg.SunshineSHA256 == "" && cfg.SunshineMSI == DefaultSunshineMSI {
		cfg.SunshineSHA256 = DefaultSunshineSHA256
	}
	if cfg.TailscaleMSI == "" {
		cfg.TailscaleMSI = DefaultTailscaleMSI
	}
	if cfg.TailscaleSHA256 == "" && cfg.TailscaleMSI == DefaultTailscaleMSI {
		cfg.TailscaleSHA256 = DefaultTailscaleSHA256
	}
	if cfg.CredsLog == nil {
		cfg.CredsLog = log.Default()
	}
	return &Manager{cfg: cfg}
}

// Ensure: kiểm tra -> (cài nếu thiếu) -> cấu hình -> trả về trạng thái hiện tại.
func (m *Manager) Ensure(ctx context.Context) proto.HostStatus {
	m.mu.Lock()
	defer m.mu.Unlock()

	host, _ := os.Hostname()
	st := proto.HostStatus{Supported: platSupported(), Elevated: isElevated(), Hostname: host, LanIPs: lanIPs()}
	if !st.Supported {
		st.Stage = "unsupported"
		st.Error = "hiện chỉ hỗ trợ Windows"
		return st
	}
	if m.cfg.Mode == "off" {
		st.Stage = "disabled"
		return st
	}

	exe, _ := sunshinePaths()
	if !fileExists(exe) && m.cfg.Mode == "auto" {
		if !st.Elevated {
			st.Stage, st.Error = "need_admin", "cần chạy agent bằng quyền Administrator để cài Sunshine"
		} else if err := m.installSunshine(ctx); err != nil {
			st.Stage, st.Error = "error", "cài Sunshine lỗi: "+err.Error()
		}
	}

	if fileExists(exe) && m.cfg.Mode == "auto" && st.Elevated && st.Stage == "" {
		if err := m.upgradeIfOld(ctx, exe); err != nil {
			st.Stage, st.Error = "error", "nâng cấp Sunshine lỗi: "+err.Error()
		}
	}

	if fileExists(exe) && m.cfg.Mode == "auto" {
		if !st.Elevated {
			if st.Stage == "" {
				st.Stage, st.Error = "need_admin", "cần quyền Administrator để cấu hình Sunshine"
			}
		} else if err := m.configure(ctx, host); err != nil && st.Error == "" {
			st.Stage, st.Error = "error", "cấu hình Sunshine lỗi: "+err.Error()
		}
	}

	// Sau configure (cần tài khoản quản trị để biết API OK): đổi bản chưa vá sang bản vá pilot.
	if fileExists(exe) && m.cfg.Mode == "auto" && st.Elevated && st.Stage == "" {
		if err := m.upgradeIfUnpatched(ctx); err != nil {
			st.Stage, st.Error = "error", "cài Sunshine bản vá pilot lỗi: "+err.Error()
		}
	}

	st.Sunshine = m.sunshineStatus(ctx)
	st.Tailscale = tailscaleStatus(ctx)
	// Chỉ cảnh báo, agent không chặn/sửa được antivirus bên thứ 3 — lỗi đọc tiến trình thì bỏ qua,
	// không tính vào st.Error (không phải nguyên nhân cấu hình Sunshine thất bại).
	if procs, err := runningProcessNames(ctx); err == nil {
		st.SecuritySoftware = detectSecuritySoftware(procs)
	}
	m.logCreds(st.Sunshine.Port)
	if st.Sunshine.Installed {
		// Chỉ sửa firewall ở mode auto và khi có quyền admin; còn lại chỉ đọc để báo cáo.
		fix := m.cfg.Mode == "auto" && st.Elevated
		st.Firewall = firewall(ctx, st.Sunshine.Port, fix)
		st.Firewall = enablePilotFirewall(st.Firewall, fix && m.pilotLinked.Load(),
			func() error { return fwEnable(ctx) },
			func() proto.FirewallStatus { return firewall(ctx, st.Sunshine.Port, false) })
	}
	pilotFirewall := ""
	if st.Sunshine.Installed {
		pilotFirewall = pilotFirewallError(st.Firewall)
	}
	m.pilotFirewall.Store(&pilotFirewall)
	if st.Stage == "" {
		switch {
		case !st.Sunshine.Installed:
			st.Stage = "not_installed"
		case !st.Sunshine.Running:
			st.Stage, st.Error = "error", "service Sunshine không chạy"
		case isOldSunshine(st.Sunshine.Version):
			st.Stage, st.Error = "error", fmt.Sprintf("Sunshine %s cũ hơn %s: lỗi pair (Moonlight báo 401), cần nâng cấp", st.Sunshine.Version, MinSunshineVersion)
			if !st.Elevated || m.cfg.Mode != "auto" {
				st.Error += " (agent chỉ tự nâng cấp ở mode auto + quyền Administrator)"
			}
		case !st.Sunshine.APIOK && m.cfg.Mode == "auto":
			st.Stage, st.Error = "error", "không đăng nhập được API Sunshine: "+st.Sunshine.Error
		case st.Firewall.Checked && !st.Firewall.Open:
			st.Stage, st.Error = "error", "Windows Firewall đang chặn port stream của Sunshine"
			if !st.Elevated {
				st.Error += " (cần quyền Administrator để agent tự mở)"
			}
		case pilotFirewall != "" && m.pilotLinked.Load():
			// Chỉ là lỗi với máy cho thuê; máy thường tắt firewall vẫn chơi được.
			st.Stage, st.Error = "error", pilotFirewall
		default:
			st.Stage = "ready"
		}
	}
	return st
}

// ---------- cài đặt ----------

func (m *Manager) sunshineInstaller(ctx context.Context) (string, error) {
	if m.cfg.SunshineMSI == DefaultSunshineMSI {
		if !validSHA256(m.cfg.SunshineSHA256) {
			return "", errors.New("chưa ghim SHA256 cho MSI Sunshine bản vá pilot (DefaultSunshineSHA256)")
		}
		// File cục bộ do bộ cài (install-agent.bat) chép kèm. Tên riêng cho bản vá để MSI chính hãng
		// cũ còn sót trong thư mục agent không bị dùng nhầm.
		path := filepath.Join(m.cfg.Dir, SunshineMSIName)
		file, err := os.Open(path)
		if err == nil {
			defer file.Close()
			hash := sha256.New()
			if _, err := io.Copy(hash, file); err != nil {
				return "", err
			}
			if !strings.EqualFold(hex.EncodeToString(hash.Sum(nil)), m.cfg.SunshineSHA256) {
				return "", fmt.Errorf("SHA256 không khớp: %s", path)
			}
			log.Printf("sunshine: dùng MSI cục bộ %s", path)
			return path, nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
	}
	log.Printf("sunshine: tải %s", m.cfg.SunshineMSI)
	return download(ctx, m.cfg.SunshineMSI, filepath.Join(m.cfg.Dir, "downloads", "sunshine.msi"), m.cfg.SunshineSHA256)
}

func (m *Manager) installSunshine(ctx context.Context) error {
	msi, err := m.sunshineInstaller(ctx)
	if err != nil {
		return err
	}
	log.Println("sunshine: đang cài (msiexec /quiet)...")
	if err := runMSI(ctx, msi, filepath.Join(m.cfg.Dir, "sunshine-install.log")); err != nil {
		return err
	}
	exe, _ := sunshinePaths()
	for i := 0; i < 30 && !fileExists(exe); i++ {
		time.Sleep(time.Second)
	}
	if !fileExists(exe) {
		return errors.New("cài xong nhưng không thấy sunshine.exe")
	}
	log.Println("sunshine: cài xong")
	return nil
}

// DownloadPinnedSunshine tải MSI Sunshine bản vá đã ghim vào dir và kiểm SHA256 (dùng khi đóng
// gói bundle: build.sh, CI), để bundle và agent dùng chung 1 nguồn hằng số.
func DownloadPinnedSunshine(ctx context.Context, dir string) (string, error) {
	if !validSHA256(DefaultSunshineSHA256) {
		return "", errors.New("chưa ghim SHA256 cho MSI Sunshine bản vá pilot (DefaultSunshineSHA256)")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return download(ctx, DefaultSunshineMSI, filepath.Join(dir, SunshineMSIName), DefaultSunshineSHA256)
}

func validSHA256(s string) bool {
	b, err := hex.DecodeString(s)
	return err == nil && len(b) == sha256.Size
}

// maxPilotTries: số lần tối đa cài đè bản vá trong 1 tiến trình agent. Hết lượt thì báo lỗi ổn
// định (không cài lại mỗi giờ mãi mãi, vd khi antivirus chặn sunshine.exe chưa ký).
const maxPilotTries = 3

type pilotAction int

const (
	pilotNone     pilotAction = iota // không cần làm gì
	pilotInstall                     // cài đè bản vá ngay
	pilotWait                        // đã thử và lỗi, chờ đủ 1 giờ mới thử lại
	pilotGiveUp                      // hết lượt thử
	pilotNoDigest                    // chưa ghim SHA256 nên không cài được
)

// pilotUpgradeAction: Sunshine đang chạy (API OK) mà /serverinfo không quảng bá PcCloudLeaseGate
// (bản chính hãng/chưa vá) trên PC đã liên kết chủ máy pilot -> cài đè bản vá. Thử lại tối đa
// 1 lần/giờ (dùng chung mốc với upgradeIfOld) và tối đa maxPilotTries lần.
func pilotUpgradeAction(apiOK, gate, linked, digestPinned bool, tries int, last, now time.Time) pilotAction {
	switch {
	case !apiOK || gate || !linked:
		return pilotNone
	case !digestPinned:
		return pilotNoDigest
	case tries >= maxPilotTries:
		return pilotGiveUp
	case now.Sub(last) < time.Hour:
		if tries == 0 {
			return pilotNone // upgradeIfOld vừa cài trong giờ này, lần Ensure sau mới xét
		}
		return pilotWait
	default:
		return pilotInstall
	}
}

// upgradeIfUnpatched cài đè Sunshine bản vá pilot khi bản đang chạy không có cổng kiểm hạn.
// Không có cổng thì server không cấp lượt pilot cho máy này (PilotLeaseGate=false). Cài đè
// restart service nên stream đang chạy (nếu có) bị ngắt.
func (m *Manager) upgradeIfUnpatched(ctx context.Context) error {
	_, gate, _, ok := m.serverInfo(ctx, m.creds.Load())
	switch pilotUpgradeAction(ok, gate, m.pilotLinked.Load(), m.cfg.SunshineMSI != DefaultSunshineMSI || validSHA256(m.cfg.SunshineSHA256),
		m.pilotTries, m.lastUpgrade(), time.Now()) {
	case pilotNone:
		if ok && gate {
			m.pilotTries, m.pilotErr = 0, nil
		}
		return nil
	case pilotNoDigest:
		return errors.New("Sunshine chưa có cổng kiểm hạn pilot và agent chưa ghim SHA256 MSI bản vá (DefaultSunshineSHA256)")
	case pilotGiveUp:
		return fmt.Errorf("đã thử cài Sunshine bản vá %d lần không thành công, cần xử lý tay (lỗi cuối: %v)", m.pilotTries, m.pilotErr)
	case pilotWait:
		return fmt.Errorf("sẽ thử lại sau (lỗi lần trước: %v)", m.pilotErr)
	}
	m.markUpgrade()
	m.pilotTries++
	log.Printf("sunshine: bản đang chạy không có cổng kiểm hạn pilot (PcCloudLeaseGate), cài đè bản vá %s (lần %d/%d)", PinnedSunshineVersion, m.pilotTries, maxPilotTries)
	m.pilotErr = m.installSunshine(ctx)
	if m.pilotErr == nil {
		m.waitAPI(ctx, 40*time.Second)
		if _, gate, _, ok := m.serverInfo(ctx, m.creds.Load()); !ok || !gate {
			m.pilotErr = errors.New("cài xong nhưng Sunshine vẫn chưa quảng bá PcCloudLeaseGate, xem sunshine-install.log")
		}
	}
	if m.pilotErr != nil {
		return m.pilotErr
	}
	m.pilotTries = 0
	log.Println("sunshine: đã cài bản vá pilot, cổng kiểm hạn hoạt động")
	return nil
}

// upgradeIfOld cài đè bản Sunshine đã ghim khi bản đang có thấp hơn MinSunshineVersion.
// Không đọc được phiên bản thì bỏ qua (tránh cài lại vô hạn); lỗi thì chờ 1 giờ mới thử lại.
func (m *Manager) upgradeIfOld(ctx context.Context, exe string) error {
	v := fileVersion(exe)
	if !isOldSunshine(v) || time.Since(m.lastUpgrade()) < time.Hour {
		return nil
	}
	m.markUpgrade()
	log.Printf("sunshine: phiên bản %s cũ hơn %s (lỗi pair Moonlight 401), cài đè bản %s", v, MinSunshineVersion, PinnedSunshineVersion)
	if err := m.installSunshine(ctx); err != nil {
		return err
	}
	if nv := fileVersion(exe); isOldSunshine(nv) {
		return fmt.Errorf("cài xong nhưng sunshine.exe vẫn là %s, xem sunshine-install.log", nv)
	} else {
		log.Printf("sunshine: đã nâng cấp %s -> %s. Khách cần pair lại 1 lần (Moonlight: Delete PC rồi add lại)", v, nv)
	}
	return nil
}

// isOldSunshine: true khi đọc được phiên bản và nó thấp hơn MinSunshineVersion.
func isOldSunshine(v string) bool {
	cur, ok := parseVersion(v)
	if !ok {
		return false
	}
	min, _ := parseVersion(MinSunshineVersion)
	for i := 0; i < len(cur) || i < len(min); i++ {
		var a, b int
		if i < len(cur) {
			a = cur[i]
		}
		if i < len(min) {
			b = min[i]
		}
		if a != b {
			return a < b
		}
	}
	return false
}

// parseVersion đọc "v2026.914.233613" / "2026.914.233613.0" thành dãy số; bỏ phần đuôi không phải số.
func parseVersion(v string) ([]int, bool) {
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	var out []int
	for _, part := range strings.Split(v, ".") {
		end := 0
		for end < len(part) && part[end] >= '0' && part[end] <= '9' {
			end++
		}
		if end == 0 {
			break
		}
		n, err := strconv.Atoi(part[:end])
		if err != nil {
			break
		}
		out = append(out, n)
		if end < len(part) {
			break
		}
	}
	return out, len(out) > 0
}

// configure đảm bảo có tài khoản quản trị do agent giữ và các key cấu hình cần thiết.
func (m *Manager) configure(ctx context.Context, host string) error {
	exe, confDir := sunshinePaths()
	needRestart := false

	// 1) tài khoản quản trị
	if m.currentCreds() != nil {
		if code, _, _ := m.api(ctx, "GET", "/api/config", nil); code == http.StatusUnauthorized {
			log.Println("sunshine: tài khoản đã lưu không còn đúng, tạo lại")
			m.creds.Store(nil)
		}
	}
	if m.creds.Load() == nil {
		c := &creds{User: adminUser, Pass: randomPass(24)}
		cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		cmd := exec.CommandContext(cctx, exe, "--creds", c.User, c.Pass)
		cmd.Dir = filepath.Dir(exe)
		hideWindow(cmd)
		out, err := cmd.CombinedOutput()
		cancel()
		if err != nil {
			return fmt.Errorf("đặt tài khoản (--creds): %v %s", err, strings.TrimSpace(string(out)))
		}
		if err := m.saveCreds(c); err != nil {
			return fmt.Errorf("lưu tài khoản: %w", err)
		}
		m.creds.Store(c)
		needRestart = true
		log.Println("sunshine: đã tạo tài khoản quản trị cho agent")
	}

	// 2) cấu hình
	want := map[string]confRule{
		"upnp":                  {"enabled", true}, // thử mở port qua router
		"origin_web_ui_allowed": {"pc", false},     // web UI chỉ truy cập từ chính máy này
		"sunshine_name":         {host, false},     // tên hiện trên Moonlight
	}
	if m.cfg.HasNVIDIA {
		want["encoder"] = confRule{"nvenc", false}
	}
	changed, err := ensureConf(filepath.Join(confDir, "sunshine.conf"), want)
	if err != nil {
		return err
	}
	if changed {
		log.Println("sunshine: đã cập nhật sunshine.conf")
		needRestart = true
	}

	svc, running, found := sunshineService()
	if !found {
		return errors.New("không tìm thấy service Sunshine")
	}
	if needRestart || !running {
		log.Printf("sunshine: khởi động lại service %s", svc)
		if err := restartService(ctx, svc); err != nil {
			return fmt.Errorf("restart service: %w", err)
		}
		m.waitAPI(ctx, 40*time.Second)
	}
	return nil
}

// logCreds in tài khoản quản trị Sunshine 1 lần mỗi khi agent khởi động hoặc khi tạo tài khoản mới.
// Ghi qua m.cfg.CredsLog (console/agent.log cục bộ, KHÔNG qua log.Default() nên không lọt vào
// log tập trung gửi lên server — cô lập theo đường ghi, xem Config.CredsLog) trên máy host, không
// nằm trong HostStatus gửi lên server.
func (m *Manager) logCreds(port int) {
	c := m.creds.Load()
	if !m.cfg.ShowCreds || c == nil || m.credsLogged == c {
		return
	}
	if port <= 0 {
		port = defaultPort
	}
	m.cfg.CredsLog.Printf("sunshine: [DEV] tài khoản quản trị: user=%s pass=%s | web UI: https://localhost:%d (file mã hóa: %s)",
		c.User, c.Pass, port+1, filepath.Join(m.cfg.Dir, credsFile))
	m.credsLogged = c
}

func (m *Manager) waitAPI(ctx context.Context, max time.Duration) {
	deadline := time.Now().Add(max)
	for time.Now().Before(deadline) && ctx.Err() == nil {
		if code, _, err := m.api(ctx, "GET", "/api/config", nil); err == nil && code == 200 {
			return
		}
		time.Sleep(2 * time.Second)
	}
}

// ---------- trạng thái ----------

func (m *Manager) sunshineStatus(ctx context.Context) proto.SunshineStatus {
	exe, confDir := sunshinePaths()
	s := proto.SunshineStatus{Installed: fileExists(exe), Port: defaultPort}
	if !s.Installed {
		return s
	}
	conf := readConf(filepath.Join(confDir, "sunshine.conf"))
	if p, err := strconv.Atoi(conf["port"]); err == nil && p > 0 {
		s.Port = p
	}
	s.UPnP = conf["upnp"] == "enabled" || conf["upnp"] == "on" || conf["upnp"] == "true"
	s.Encoder = conf["encoder"]
	s.Version = fileVersion(exe)
	var found bool
	s.Service, s.Running, found = sunshineService()
	if !found {
		s.Error = "không tìm thấy service"
		return s
	}
	if m.currentCreds() == nil {
		s.Error = "agent chưa có tài khoản quản trị Sunshine"
		return s
	}
	code, body, err := m.api(ctx, "GET", "/api/config", nil)
	switch {
	case err != nil:
		s.Error = err.Error()
	case code == http.StatusUnauthorized:
		s.Error = "sai tài khoản"
	case code != 200:
		s.Error = fmt.Sprintf("HTTP %d", code)
	default:
		s.APIOK = true
		var cfg map[string]any
		if json.Unmarshal(body, &cfg) == nil {
			if v, ok := cfg["version"].(string); ok && v != "" {
				s.Version = v
			}
		}
	}
	if s.APIOK {
		if code, body, err := m.api(ctx, "GET", "/api/clients/list", nil); err == nil && code == 200 {
			var cl struct {
				NamedCerts []json.RawMessage `json:"named_certs"`
			}
			if json.Unmarshal(body, &cl) == nil {
				s.PairedClients = len(cl.NamedCerts)
			}
		}
	}
	return s
}

// ---------- lệnh từ server ----------

// Pair nhập PIN do Moonlight hiển thị để ghép nối thiết bị của khách.
func (m *Manager) Pair(ctx context.Context, req proto.PairRequest) error {
	// Server chờ 20 giây rồi báo lỗi cho người thuê (agent-socket.ts): dừng trước đó để hai bên cùng một kết quả.
	ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	m.mu.Lock()
	defer m.mu.Unlock()
	pin, name := req.PIN, req.Name
	if len(pin) != 4 {
		return errors.New("PIN phải có 4 chữ số")
	}
	if name == "" {
		name = "pcagent-client"
	}
	if m.currentCreds() == nil {
		return errors.New("agent chưa có tài khoản quản trị Sunshine")
	}
	payload := map[string]string{"pin": pin, "name": name}
	if req.AttemptID != "" {
		id, err := m.waitForSunshinePairing(ctx, "pc-cloud-"+req.AttemptID)
		if err != nil {
			return err
		}
		if id != "" {
			payload["pairing_id"] = id
		}
	}
	// Thiết bị mới đã tới được host: giờ mới ngắt thiết bị cũ của phiên thuê. Không ngắt được thì không nhận thêm.
	if err := m.replacePilotDevice(ctx, name); err != nil {
		return err
	}
	body, _ := json.Marshal(payload)
	code, resp, err := m.api(ctx, "POST", "/api/pin", body)
	if err != nil {
		return err
	}
	if code != 200 {
		return fmt.Errorf("Sunshine PIN API: HTTP %d", code)
	}
	var r map[string]any
	if json.Unmarshal(resp, &r) == nil {
		if ok, isBool := r["status"].(bool); isBool && !ok {
			return errors.New("Sunshine từ chối PIN (sai PIN hoặc Moonlight chưa ở bước ghép nối)")
		}
		if s, isStr := r["status"].(string); isStr && s != "true" {
			return errors.New("Sunshine từ chối PIN")
		}
	}
	return nil
}

// waitForSunshinePairing matches the name sent in the client's getservercert request.
// The relay can arrive before Sunshine has registered that request.
func (m *Manager) waitForSunshinePairing(ctx context.Context, name string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()

	for {
		code, body, err := m.api(ctx, http.MethodGet, "/api/pin", nil)
		if err != nil {
			return "", err
		}
		switch code {
		case http.StatusNotFound, http.StatusMethodNotAllowed:
			// Older versions only support POST /api/pin with no pairing ID.
			return "", nil
		case http.StatusOK:
		default:
			return "", fmt.Errorf("Sunshine pending pairing API: HTTP %d", code)
		}

		var pending struct {
			Pairings []struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"pairings"`
		}
		if err := json.Unmarshal(body, &pending); err != nil || pending.Pairings == nil {
			return "", errors.New("Sunshine trả về danh sách ghép nối không hợp lệ")
		}
		var id string
		for _, pairing := range pending.Pairings {
			if pairing.Name != name {
				continue
			}
			if id != "" {
				return "", errors.New("Sunshine có nhiều phiên ghép nối cùng tên")
			}
			if decoded, err := hex.DecodeString(pairing.ID); err != nil || len(decoded) != 16 {
				return "", errors.New("Sunshine trả về mã phiên ghép nối không hợp lệ")
			}
			id = pairing.ID
		}
		if id != "" {
			return id, nil
		}
		select {
		case <-ctx.Done():
			return "", fmt.Errorf("không thấy phiên ghép nối trên Sunshine: %w", ctx.Err())
		case <-ticker.C:
		}
	}
}

// ---------- API nội bộ Sunshine ----------

var insecureClient = &http.Client{
	Timeout: 10 * time.Second,
	// Sunshine dùng chứng chỉ tự ký; chỉ gọi tới 127.0.0.1 nên bỏ kiểm tra chứng chỉ là chấp nhận được.
	Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},
}

func (m *Manager) baseURL() string {
	_, confDir := sunshinePaths()
	port := defaultPort
	if p, err := strconv.Atoi(readConf(filepath.Join(confDir, "sunshine.conf"))["port"]); err == nil && p > 0 {
		port = p
	}
	return "https://127.0.0.1:" + strconv.Itoa(port+1)
}

func (m *Manager) api(ctx context.Context, method, path string, body []byte) (int, []byte, error) {
	return m.apiAs(ctx, m.creds.Load(), method, path, body)
}

// apiAs gọi API bằng đúng tài khoản c, không đọc trạng thái có thể đổi của Manager.
func (m *Manager) apiAs(ctx context.Context, c *creds, method, path string, body []byte) (int, []byte, error) {
	if c == nil {
		return 0, nil, errors.New("chưa có tài khoản")
	}
	do := func(method, path string, body []byte, csrf string) (int, []byte, error) {
		req, err := http.NewRequestWithContext(ctx, method, m.baseURL()+path, bytes.NewReader(body))
		if err != nil {
			return 0, nil, err
		}
		req.SetBasicAuth(c.User, c.Pass)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if csrf != "" {
			req.Header.Set("X-CSRF-Token", csrf)
		}
		resp, err := insecureClient.Do(req)
		if err != nil {
			return 0, nil, err
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		return resp.StatusCode, b, nil
	}
	if method == "GET" {
		return do(method, path, nil, "")
	}
	// Bản Sunshine mới yêu cầu CSRF token cho request ghi; bản cũ không có endpoint này.
	csrf := ""
	if code, b, err := do("GET", "/api/csrf-token", nil, ""); err == nil && code == 200 {
		var r map[string]any
		if json.Unmarshal(b, &r) == nil {
			for _, k := range []string{"csrf_token", "token", "csrfToken"} {
				if v, ok := r[k].(string); ok {
					csrf = v
					break
				}
			}
		}
	}
	return do(method, path, body, csrf)
}

// ---------- sunshine.conf ----------

type confRule struct {
	value string
	force bool // true: luôn ghi đè; false: chỉ đặt khi người dùng chưa cấu hình
}

func readConf(path string) map[string]string {
	out := map[string]string{}
	f, err := os.Open(path)
	if err != nil {
		return out
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if k, v, ok := strings.Cut(line, "="); ok {
			out[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return out
}

// ensureConf sửa đúng các dòng cần thiết, giữ nguyên phần còn lại của file.
func ensureConf(path string, want map[string]confRule) (bool, error) {
	data, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return false, err
	}
	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	seen := map[string]bool{}
	changed := false
	for i, line := range lines {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		k, v, ok := strings.Cut(t, "=")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		r, ok := want[k]
		if !ok {
			continue
		}
		seen[k] = true
		if r.force && v != r.value {
			lines[i] = k + " = " + r.value
			changed = true
		}
	}
	for k, r := range want {
		if !seen[k] {
			// bỏ dòng trống cuối để không chèn lệch
			for len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) == "" {
				lines = lines[:len(lines)-1]
			}
			lines = append(lines, k+" = "+r.value)
			changed = true
		}
	}
	if !changed {
		return false, nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return false, err
	}
	if len(data) > 0 {
		_ = os.WriteFile(path+".pcagent.bak", data, 0o644) // sao lưu bản trước khi sửa
	}
	out := strings.Join(lines, "\r\n") + "\r\n"
	return true, os.WriteFile(path, []byte(out), 0o644)
}

// ---------- lưu tài khoản (mã hóa DPAPI trên Windows) ----------

// currentCreds: tài khoản đang dùng, chưa có trong bộ nhớ thì nạp từ file. Gọi khi đã giữ m.mu.
func (m *Manager) currentCreds() *creds {
	if m.creds.Load() == nil {
		m.creds.Store(m.loadCreds())
	}
	return m.creds.Load()
}

func (m *Manager) loadCreds() *creds {
	b, err := os.ReadFile(filepath.Join(m.cfg.Dir, credsFile))
	if err != nil {
		return nil
	}
	plain, err := unprotect(b)
	if err != nil {
		return nil
	}
	var c creds
	if json.Unmarshal(plain, &c) != nil || c.User == "" {
		return nil
	}
	return &c
}

func (m *Manager) saveCreds(c *creds) error {
	b, _ := json.Marshal(c)
	enc, err := protect(b)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(m.cfg.Dir, credsFile), enc, 0o600)
}

// ---------- tiện ích ----------

func download(ctx context.Context, url, dst, wantSHA string) (string, error) {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return "", err
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, "GET", url, nil)
	if err != nil {
		return "", err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("tải file: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", fmt.Errorf("tải file: HTTP %d", resp.StatusCode)
	}
	tmp := dst + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), resp.Body)
	f.Close()
	if err != nil {
		os.Remove(tmp)
		return "", fmt.Errorf("tải file: %w", err)
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if wantSHA != "" && !strings.EqualFold(sum, wantSHA) {
		os.Remove(tmp)
		return "", fmt.Errorf("SHA256 không khớp: %s", sum)
	}
	if err := os.Rename(tmp, dst); err != nil {
		return "", err
	}
	log.Printf("đã tải %s (%.1f MB, sha256=%s)", filepath.Base(dst), float64(n)/1e6, sum)
	return dst, nil
}

func fileExists(p string) bool {
	if p == "" {
		return false
	}
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func randomPass(n int) string {
	const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, n)
	for i := range b {
		x, _ := rand.Int(rand.Reader, big.NewInt(int64(len(chars))))
		b[i] = chars[x.Int64()]
	}
	return string(b)
}

func sanitizeHost(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "pcagent-host"
	}
	return b.String()
}

func lanIPs() []string {
	var out []string
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok && ipn.IP.To4() != nil && !ipn.IP.IsLinkLocalUnicast() {
				// bỏ IP Tailscale (100.64.0.0/10) khỏi danh sách LAN
				if ip4 := ipn.IP.To4(); ip4[0] == 100 && ip4[1]&0xC0 == 64 {
					continue
				}
				out = append(out, ipn.IP.String())
			}
		}
	}
	return out
}
