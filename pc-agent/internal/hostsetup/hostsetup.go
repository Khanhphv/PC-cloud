// Package hostsetup tự cài, cấu hình và theo dõi Sunshine (+ Tailscale khi cần) trên máy host.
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
	"time"

	"pc-agent/internal/proto"
)

const (
	DefaultSunshineMSI  = "https://github.com/LizardByte/Sunshine/releases/latest/download/Sunshine-Windows-AMD64-installer.msi"
	DefaultTailscaleMSI = "https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi"
	defaultPort         = 47989
	credsFile           = "sunshine_creds.dat"
	adminUser           = "pcagent"
)

type Config struct {
	Mode           string // auto (tự cài + cấu hình) | check (chỉ báo cáo) | off
	Dir            string // thư mục của agent: lưu creds, file tải về, log cài đặt
	SunshineMSI    string
	SunshineSHA256 string // để trống = không kiểm tra
	TailscaleMSI   string
	HasNVIDIA      bool
}

type Manager struct {
	cfg   Config
	mu    sync.Mutex
	creds *creds
}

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
	if cfg.TailscaleMSI == "" {
		cfg.TailscaleMSI = DefaultTailscaleMSI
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

	if fileExists(exe) && m.cfg.Mode == "auto" {
		if !st.Elevated {
			if st.Stage == "" {
				st.Stage, st.Error = "need_admin", "cần quyền Administrator để cấu hình Sunshine"
			}
		} else if err := m.configure(ctx, host); err != nil && st.Error == "" {
			st.Stage, st.Error = "error", "cấu hình Sunshine lỗi: "+err.Error()
		}
	}

	st.Sunshine = m.sunshineStatus(ctx)
	st.Tailscale = tailscaleStatus(ctx)
	if st.Stage == "" {
		switch {
		case !st.Sunshine.Installed:
			st.Stage = "not_installed"
		case !st.Sunshine.Running:
			st.Stage, st.Error = "error", "service Sunshine không chạy"
		case !st.Sunshine.APIOK && m.cfg.Mode == "auto":
			st.Stage, st.Error = "error", "không đăng nhập được API Sunshine: "+st.Sunshine.Error
		default:
			st.Stage = "ready"
		}
	}
	return st
}

// ---------- cài đặt ----------

func (m *Manager) installSunshine(ctx context.Context) error {
	log.Printf("sunshine: chưa cài, tải %s", m.cfg.SunshineMSI)
	msi, err := download(ctx, m.cfg.SunshineMSI, filepath.Join(m.cfg.Dir, "downloads", "sunshine.msi"), m.cfg.SunshineSHA256)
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

// configure đảm bảo có tài khoản quản trị do agent giữ và các key cấu hình cần thiết.
func (m *Manager) configure(ctx context.Context, host string) error {
	exe, confDir := sunshinePaths()
	needRestart := false

	// 1) tài khoản quản trị
	if m.creds == nil {
		m.creds = m.loadCreds()
	}
	if m.creds != nil {
		if code, _, _ := m.api(ctx, "GET", "/api/config", nil); code == http.StatusUnauthorized {
			log.Println("sunshine: tài khoản đã lưu không còn đúng, tạo lại")
			m.creds = nil
		}
	}
	if m.creds == nil {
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
		m.creds = c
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
	if m.creds == nil {
		m.creds = m.loadCreds()
	}
	if m.creds == nil {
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
	return t
}

// ---------- lệnh từ server ----------

// Pair nhập PIN do Moonlight hiển thị để ghép nối thiết bị của khách.
func (m *Manager) Pair(ctx context.Context, pin, name string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(pin) != 4 {
		return errors.New("PIN phải có 4 chữ số")
	}
	if name == "" {
		name = "pcagent-client"
	}
	if m.creds == nil {
		m.creds = m.loadCreds()
	}
	if m.creds == nil {
		return errors.New("agent chưa có tài khoản quản trị Sunshine")
	}
	body, _ := json.Marshal(map[string]string{"pin": pin, "name": name})
	code, resp, err := m.api(ctx, "POST", "/api/pin", body)
	if err != nil {
		return err
	}
	if code != 200 {
		return fmt.Errorf("HTTP %d: %s", code, strings.TrimSpace(string(resp)))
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
		msi, err := download(ctx, m.cfg.TailscaleMSI, filepath.Join(m.cfg.Dir, "downloads", "tailscale.msi"), "")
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
	if m.creds == nil {
		return 0, nil, errors.New("chưa có tài khoản")
	}
	do := func(method, path string, body []byte, csrf string) (int, []byte, error) {
		req, err := http.NewRequestWithContext(ctx, method, m.baseURL()+path, bytes.NewReader(body))
		if err != nil {
			return 0, nil, err
		}
		req.SetBasicAuth(m.creds.User, m.creds.Pass)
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
