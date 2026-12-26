// pc-agent: thu thập số liệu, quản lý Sunshine và nhận cập nhật PC Cloud.
//
// Code chia theo file cùng package main (xem CLAUDE.md § Tổ chức code):
//   - main.go:         flag, khởi động các vòng lặp, loop kết nối lại server.
//   - conn.go:         kết nối WebSocket tới server + xử lý lệnh server gửi xuống.
//   - hostloop.go:      vòng kiểm tra/cài/cấu hình Sunshine định kỳ.
//   - collectloop.go:   các vòng thu thập (hello/metrics/network) + chế độ -once.
//   - outbox.go:        hàng đợi message có giới hạn, giữ lại khi mất mạng.
//   - pingstats.go:     đo RTT/jitter/loss qua ping-pong WebSocket.
//   - util.go:          tiện ích nhỏ (log file, agent id, chuỗi, làm tròn số).
//   - logship.go:       gửi log agent lên server theo lô (giám sát tập trung, giai đoạn dev).
//   - console_*.go:     console khi build GUI (-H windowsgui), ẩn cửa sổ lệnh con.
//   - restarttrigger*.go: thêm trigger tự chạy lại sau crash cho máy cài từ bản cũ.
//   - crashreport.go:   gửi stack trace của lần crash trước lên server.
//   - uninstall*.go:    ghi uninstall.ps1 và mục trong Settings > Apps.
//   - traypub.go:       ghi trạng thái cho tray (pilot-status/state.json, định dạng ở internal/traystate).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"time"

	"pc-agent/internal/hostsetup"
)

var agentVersion = "0.3.0"

// defaultServer: server mặc định, ghi đè được lúc build (-ldflags "-X main.defaultServer=...")
// hoặc bằng agent-config.json/-server. Không còn token dùng chung: agent tự xin token riêng sau
// khi chủ máy kích hoạt PC (enroll.go).
var defaultServer = "wss://server.pc-gaming.cloud/ws"

// defaultShowCreds: mặc định của -show-creds. Phải là false: ai có Discord cũng kích hoạt được PC
// (host không phải của operator), nên không in user/mật khẩu quản trị Sunshine ra agent.log nếu
// không bật tay khi debug. Có test giữ giá trị này (defaults_test.go).
const defaultShowCreds = false

func main() {
	console := setupConsole() // trước mọi output: agent build -H windowsgui không có console sẵn
	dir := exeDir()
	// Mở agent.log sớm nhất có thể: bản GUI chạy nền không có console, log.Fatal/panic trước đó
	// sẽ mất hẳn (setupLog cũng chuyển stack trace khi crash vào agent.log).
	ship := &logShipper{}
	localLog := setupLog(filepath.Join(dir, "agent.log"), console, ship)
	config, err := os.ReadFile(filepath.Join(dir, "agent-config.json"))
	if err == nil {
		// Field "token" của bộ cài cũ (token dùng chung) bị bỏ qua.
		var settings struct {
			Server string `json:"server"`
		}
		if err := json.Unmarshal(config, &settings); err != nil {
			log.Fatal("cấu hình agent không hợp lệ: ", err)
		}
		if settings.Server != "" {
			defaultServer = settings.Server
		}
	} else if !os.IsNotExist(err) {
		log.Fatal("đọc cấu hình agent: ", err)
	}
	version := flag.Bool("version", false, "in phiên bản agent")
	streamPort := flag.Int("sunshine-stream-port", 47989, "cổng HTTP GameStream của Sunshine")
	serverURL := flag.String("server", defaultServer, "WebSocket URL của server")
	metricsEvery := flag.Duration("metrics-interval", 15*time.Second, "chu kỳ gửi chỉ số realtime")
	netEvery := flag.Duration("nettest-interval", 2*time.Hour, "chu kỳ test mạng (STUN + speedtest)")
	doSpeedtest := flag.Bool("speedtest", true, "có chạy speedtest không (tốn băng thông vài giây)")
	stunList := flag.String("stun", "stun.l.google.com:19302,stun1.l.google.com:19302,stun.cloudflare.com:3478",
		"danh sách STUN server, cần ít nhất 2 server khác IP để phân loại NAT")
	once := flag.Bool("once", false, "thu thập 1 lần, in JSON ra màn hình rồi thoát (để test)")
	sunMode := flag.String("sunshine", "auto", "auto = tự cài + cấu hình Sunshine | check = chỉ báo cáo | off")
	sunMSI := flag.String("sunshine-msi", hostsetup.DefaultSunshineMSI, "URL file cài Sunshine (MSI)")
	sunSHA := flag.String("sunshine-sha256", "", "SHA256 của file MSI Sunshine; để trống + dùng URL mặc định thì tự kiểm tra bằng SHA đã ghim")
	tsMSI := flag.String("tailscale-msi", hostsetup.DefaultTailscaleMSI, "URL file cài Tailscale (MSI)")
	tsSHA := flag.String("tailscale-sha256", "", "SHA256 của file MSI Tailscale; để trống + dùng URL mặc định thì tự kiểm tra bằng SHA đã ghim")
	hostEvery := flag.Duration("host-interval", 5*time.Minute, "chu kỳ kiểm tra lại Sunshine/Tailscale")
	showCreds := flag.Bool("show-creds", defaultShowCreds, "[DEV] in user/mật khẩu quản trị Sunshine ra console + agent.log (không gửi lên server); mặc định tắt")
	expire := flag.Bool("pilot-expire", false, "thực thi hạn phiên đã lưu")
	fetchSunshine := flag.String("download-sunshine", "", "tải MSI Sunshine bản vá đã ghim (kiểm SHA256) vào thư mục này rồi thoát (đóng gói bundle)")
	flag.Parse()
	if *fetchSunshine != "" {
		path, err := hostsetup.DownloadPinnedSunshine(context.Background(), *fetchSunshine)
		if err != nil {
			log.Fatal(err)
		}
		fmt.Println(path)
		return
	}
	if *expire {
		if err := expirePilotGuard(context.Background(), dir, hostsetup.New(hostsetup.Config{Dir: dir})); err != nil {
			log.Fatal(err)
		}
		return
	}

	if *version {
		fmt.Println(agentVersion)
		return
	}
	stunServers := splitCSV(*stunList)

	if *once {
		printOnce(stunServers, *doSpeedtest, *showCreds)
		return
	}

	captureCrashes(dir, localLog)
	agentID, err := loadOrCreateID(filepath.Join(dir, "agent_id.txt"))
	if err != nil {
		log.Fatal("Không thể lưu định danh PC: ", err)
	}
	log.Printf("pc-agent %s, id=%s, server=%s", agentVersion, agentID, *serverURL)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	// Tray: tạo trước buildHello (nvidia-smi/WMI có thể mất 10-20s) để state.json có ngay lúc
	// khởi động, tray không tưởng agent đã chết.
	// Bộ cài tạo pilot-private với ACL chỉ admin đọc; chạy tay (go run) thì tự tạo.
	if err := os.MkdirAll(filepath.Join(dir, "pilot-private"), 0o700); err != nil {
		log.Fatal(err)
	}
	installKey, claim, err := installationSecrets(dir)
	if err != nil {
		log.Fatal(err)
	}
	tray, err := newTrayPublisher(dir, *serverURL, claim, agentID)
	if err != nil {
		log.Printf("tray: %v (tray vẫn hiện trạng thái, không có link đăng nhập/quản lý)", err)
	}
	go tray.run(ctx)
	go updateTray(dir)
	go registerUninstaller(dir)
	go ensureRestartTrigger(dir)
	enroll, err := newEnroller(dir, *serverURL, agentID, installKey, claim, tray)
	if err != nil {
		log.Fatal(err)
	}

	reportCrash(ctx, dir, agentID, enroll, 5*time.Second)

	ob := newOutbox(2000)
	logOb := newOutbox(300) // riêng cho agent.log, xem logship.go
	go logShipLoop(ctx, agentID, logOb, ship, 2*time.Second)
	pings := &pingStats{}
	netTrigger := make(chan string, 1)

	hello := buildHello()
	cleaner := newPilotCleaner(dir, func(r cleanResult) { ob.Push(envelope(agentID, "pilot.clean-result", r)) })
	updater := newAgentUpdater(dir, *serverURL, agentID, ob, stop, *streamPort)
	if updater != nil {
		updater.cleaner = cleaner
		hello.CanUpdate = true
		go updater.run(ctx)
	}
	log.Printf("máy: %s | CPU: %s (%d core) | RAM: %dMB", hello.Machine.Hostname, hello.Machine.CPUModel, hello.Machine.CPUCores, hello.Machine.RAMTotalMB)
	for _, g := range hello.GPUs {
		log.Printf("gpu[%d]: %s (%s, driver %s, %dMB VRAM, encoder %s)", g.Index, g.Name, g.Vendor, g.DriverVersion, g.VRAMMB, g.Encoder)
	}
	for _, d := range hello.Displays {
		log.Printf("display: %s %dx%d@%dHz", d.Adapter, d.Width, d.Height, d.RefreshHz)
	}

	hasNV := false
	for _, g := range hello.GPUs {
		if g.Vendor == "NVIDIA" {
			hasNV = true
		}
	}
	mgr := hostsetup.New(hostsetup.Config{
		Mode: *sunMode, Dir: dir, SunshineMSI: *sunMSI, SunshineSHA256: *sunSHA,
		TailscaleMSI: *tsMSI, TailscaleSHA256: *tsSHA, HasNVIDIA: hasNV, ShowCreds: *showCreds,
		CredsLog: localLog,
	})
	// Lỗi ở đây không được dừng agent: Sunshine hỏng thì phải để hostLoop sửa rồi dọn lại. Trong lúc đó
	// applyPilotGuard từ chối phiên khác vì guard chưa 'cleaned'.
	recoverPilot := func() error { return expirePilotGuard(ctx, dir, mgr) }
	if err := recoverPilot(); err != nil {
		log.Print("pilot recovery: ", err)
	}
	hostRefresh := make(chan struct{}, 1)
	go hostLoop(ctx, agentID, ob, mgr, *hostEvery, hostRefresh, tray, recoverPilot)
	cmds := &cmdHandler{installKey: installKey, agentID: agentID, ob: ob, mgr: mgr, netTrigger: netTrigger, hostRefresh: hostRefresh, updater: updater, tray: tray, cleaner: cleaner}

	go metricsLoop(ctx, agentID, ob, pings, *metricsEvery)
	go netLoop(ctx, agentID, ob, *netEvery, stunServers, *doSpeedtest, netTrigger, filepath.Join(dir, "last-nettest"))

	backoff := time.Second
	rejected := false
	for ctx.Err() == nil {
		token, err := enroll.Token(ctx, rejected)
		if err != nil {
			break // chỉ lỗi khi ctx bị hủy
		}
		started := time.Now()
		err = runConn(ctx, *serverURL, token, agentID, hello, ob, logOb, pings, cmds)
		if ctx.Err() != nil {
			break
		}
		// 401: token bị thu hồi (máy bị gỡ) hoặc hết hạn → xin lại, có thể phải kích hoạt lại.
		rejected = errors.Is(err, errUnauthorized)
		if time.Since(started) > time.Minute {
			backoff = time.Second // kết nối trước đó ổn định -> thử lại nhanh
		}
		log.Printf("mất kết nối: %v (thử lại sau %s, đang giữ %d message)", err, backoff, ob.Len())
		select {
		case <-time.After(backoff):
		case <-ctx.Done():
		}
		backoff = min(backoff*2, time.Minute)
	}
	log.Println("agent dừng")
}
