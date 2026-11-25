// pc-agent v0: chỉ THU THẬP và GỬI số liệu (không điều khiển máy).
package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"pc-agent/internal/collect"
	"pc-agent/internal/hostsetup"
	"pc-agent/internal/proto"
)

const agentVersion = "0.2.0"

func main() {
	serverURL := flag.String("server", "ws://127.0.0.1:8080/ws", "WebSocket URL của server")
	token := flag.String("token", "", "agent token (phải khớp với server)")
	metricsEvery := flag.Duration("metrics-interval", 15*time.Second, "chu kỳ gửi chỉ số realtime")
	netEvery := flag.Duration("nettest-interval", 2*time.Hour, "chu kỳ test mạng (STUN + speedtest)")
	doSpeedtest := flag.Bool("speedtest", true, "có chạy speedtest không (tốn băng thông vài giây)")
	stunList := flag.String("stun", "stun.l.google.com:19302,stun1.l.google.com:19302,stun.cloudflare.com:3478",
		"danh sách STUN server, cần ít nhất 2 server khác IP để phân loại NAT")
	once := flag.Bool("once", false, "thu thập 1 lần, in JSON ra màn hình rồi thoát (để test)")
	sunMode := flag.String("sunshine", "auto", "auto = tự cài + cấu hình Sunshine | check = chỉ báo cáo | off")
	sunMSI := flag.String("sunshine-msi", hostsetup.DefaultSunshineMSI, "URL file cài Sunshine (MSI)")
	sunSHA := flag.String("sunshine-sha256", "", "SHA256 của file MSI Sunshine (khuyên dùng khi đặt file trên server riêng)")
	tsMSI := flag.String("tailscale-msi", hostsetup.DefaultTailscaleMSI, "URL file cài Tailscale (MSI)")
	hostEvery := flag.Duration("host-interval", 5*time.Minute, "chu kỳ kiểm tra lại Sunshine/Tailscale")
	flag.Parse()

	dir := exeDir()
	setupLog(filepath.Join(dir, "agent.log"))
	stunServers := splitCSV(*stunList)

	if *once {
		printOnce(stunServers, *doSpeedtest)
		return
	}

	agentID := loadOrCreateID(filepath.Join(dir, "agent_id.txt"))
	log.Printf("pc-agent %s, id=%s, server=%s", agentVersion, agentID, *serverURL)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	ob := newOutbox(2000)
	pings := &pingStats{}
	netTrigger := make(chan string, 1)

	hello := buildHello()
	log.Printf("máy: %s | CPU: %s | GPU: %d", hello.Machine.Hostname, hello.Machine.CPUModel, len(hello.GPUs))

	hasNV := false
	for _, g := range hello.GPUs {
		if g.Vendor == "NVIDIA" {
			hasNV = true
		}
	}
	mgr := hostsetup.New(hostsetup.Config{
		Mode: *sunMode, Dir: dir, SunshineMSI: *sunMSI, SunshineSHA256: *sunSHA,
		TailscaleMSI: *tsMSI, HasNVIDIA: hasNV,
	})
	hostRefresh := make(chan struct{}, 1)
	go hostLoop(ctx, agentID, ob, mgr, *hostEvery, hostRefresh)
	cmds := &cmdHandler{agentID: agentID, ob: ob, mgr: mgr, netTrigger: netTrigger, hostRefresh: hostRefresh}

	go metricsLoop(ctx, agentID, ob, pings, *metricsEvery)
	go netLoop(ctx, agentID, ob, *netEvery, stunServers, *doSpeedtest, netTrigger)

	backoff := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := runConn(ctx, *serverURL, *token, agentID, hello, ob, pings, cmds)
		if ctx.Err() != nil {
			break
		}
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

// ---------- kết nối WebSocket ----------

func runConn(ctx context.Context, url, token, agentID string, hello proto.Hello,
	ob *outbox, pings *pingStats, cmds *cmdHandler) error {

	h := http.Header{}
	h.Set("Authorization", "Bearer "+token)
	h.Set("X-Agent-ID", agentID)
	d := websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	conn, _, err := d.DialContext(ctx, url, h)
	if err != nil {
		return err
	}
	defer conn.Close()
	log.Println("đã kết nối server")

	if err := writeEnv(conn, envelope(agentID, proto.TypeHello, hello)); err != nil {
		return err
	}

	// đo RTT bằng ping/pong; payload = số thứ tự ping
	conn.SetPongHandler(func(data string) error {
		if len(data) == 8 {
			pings.recv(binary.BigEndian.Uint64([]byte(data)))
		}
		return nil
	})

	readErr := make(chan error, 1)
	go func() {
		for {
			_, msg, err := conn.ReadMessage()
			if err != nil {
				readErr <- err
				return
			}
			var cmd proto.Command
			if json.Unmarshal(msg, &cmd) == nil {
				cmds.handle(ctx, cmd)
			}
		}
	}()

	pingTick := time.NewTicker(2 * time.Second)
	defer pingTick.Stop()

	for {
		// gửi hết message đang chờ (gồm cả message tích lại khi mất mạng)
		for {
			env, ok := ob.Peek()
			if !ok {
				break
			}
			if err := writeEnv(conn, env); err != nil {
				return err
			}
			ob.Pop()
		}

		select {
		case <-ctx.Done():
			_ = conn.WriteControl(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, "bye"), time.Now().Add(time.Second))
			return nil
		case err := <-readErr:
			return err
		case <-ob.notify:
		case <-pingTick.C:
			b := make([]byte, 8)
			binary.BigEndian.PutUint64(b, pings.next())
			if err := conn.WriteControl(websocket.PingMessage, b, time.Now().Add(5*time.Second)); err != nil {
				return err
			}
		}
	}
}

func writeEnv(conn *websocket.Conn, env proto.Envelope) error {
	_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return conn.WriteJSON(env)
}

func envelope(agentID, typ string, data any) proto.Envelope {
	raw, _ := json.Marshal(data)
	return proto.Envelope{Type: typ, AgentID: agentID, TS: time.Now().Unix(), Data: raw}
}

// ---------- lệnh từ server ----------

type cmdHandler struct {
	agentID     string
	ob          *outbox
	mgr         *hostsetup.Manager
	netTrigger  chan<- string
	hostRefresh chan<- struct{}
}

func (h *cmdHandler) handle(ctx context.Context, cmd proto.Command) {
	switch cmd.Type {
	case proto.CmdNetworkTest:
		log.Println("server yêu cầu test mạng")
		select {
		case h.netTrigger <- "server":
		default:
		}
	case proto.CmdHostRefresh:
		h.refresh()
	case proto.CmdSunshinePair:
		var req proto.PairRequest
		_ = json.Unmarshal(cmd.Data, &req)
		go func() {
			log.Printf("server yêu cầu ghép nối Moonlight (%s)", req.Name)
			res := proto.PairResult{ReqID: req.ReqID, OK: true}
			if err := h.mgr.Pair(ctx, req.PIN, req.Name); err != nil {
				res.OK, res.Error = false, err.Error()
				log.Printf("ghép nối lỗi: %v", err)
			} else {
				log.Println("ghép nối thành công")
			}
			h.ob.Push(envelope(h.agentID, proto.TypePairResult, res))
			h.refresh()
		}()
	case proto.CmdTailscaleSetup:
		var ts proto.TailscaleSetup
		_ = json.Unmarshal(cmd.Data, &ts)
		go func() {
			log.Println("server yêu cầu cài/kết nối Tailscale")
			if err := h.mgr.SetupTailscale(ctx, ts); err != nil {
				log.Printf("tailscale lỗi: %v", err)
			}
			h.refresh()
		}()
	default:
		log.Printf("bỏ qua lệnh không hỗ trợ: %q", cmd.Type)
	}
}

func (h *cmdHandler) refresh() {
	select {
	case h.hostRefresh <- struct{}{}:
	default:
	}
}

// hostLoop: kiểm tra/cài/cấu hình Sunshine định kỳ và gửi trạng thái về server.
func hostLoop(ctx context.Context, agentID string, ob *outbox, mgr *hostsetup.Manager,
	every time.Duration, refresh <-chan struct{}) {

	run := func() {
		st := mgr.Ensure(ctx)
		log.Printf("host: stage=%s sunshine(installed=%v running=%v api=%v ver=%s upnp=%v paired=%d) tailscale=%s %s",
			st.Stage, st.Sunshine.Installed, st.Sunshine.Running, st.Sunshine.APIOK, st.Sunshine.Version,
			st.Sunshine.UPnP, st.Sunshine.PairedClients, st.Tailscale.IP, st.Error)
		ob.Push(envelope(agentID, proto.TypeHostStatus, st))
	}
	select {
	case <-time.After(3 * time.Second):
		run()
	case <-ctx.Done():
		return
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			run()
		case <-refresh:
			run()
		}
	}
}

// ---------- các vòng thu thập ----------

func buildHello() proto.Hello {
	gpus, displays := collect.GPUsAndDisplays()
	return proto.Hello{
		AgentVersion: agentVersion,
		Machine:      collect.Machine(),
		GPUs:         gpus,
		Displays:     displays,
		LocalIPs:     collect.LocalIPs(),
	}
}

func metricsLoop(ctx context.Context, agentID string, ob *outbox, pings *pingStats, every time.Duration) {
	s := collect.NewSampler()
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			m := s.Sample(int(every.Seconds()))
			m.RTTAvgMs, m.RTTMaxMs, m.JitterMs, m.PingLoss, m.PingCount = pings.snapshot()
			ob.Push(envelope(agentID, proto.TypeMetrics, m))
		}
	}
}

func netLoop(ctx context.Context, agentID string, ob *outbox, every time.Duration,
	stunServers []string, doSpeedtest bool, trigger <-chan string) {

	run := func(reason string) {
		log.Printf("test mạng (%s)...", reason)
		nt := collect.RunNetworkTest(ctx, reason, stunServers, doSpeedtest)
		log.Printf("mạng: ip=%s isp=%s nat=%s down=%.1f up=%.1f Mbps ping=%.1fms",
			nt.PublicIP, nt.ISP, nt.NATMapping, nt.DownMbps, nt.UpMbps, nt.PingMs)
		ob.Push(envelope(agentID, proto.TypeNetwork, nt))
	}

	// lần đầu chạy sau 30s để máy ổn định
	select {
	case <-time.After(30 * time.Second):
		run("startup")
	case <-ctx.Done():
		return
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			run("schedule")
		case r := <-trigger:
			run(r)
		}
	}
}

func printOnce(stunServers []string, doSpeedtest bool) {
	out := map[string]any{"hello": buildHello()}
	s := collect.NewSampler()
	time.Sleep(2 * time.Second)
	out["metrics"] = s.Sample(2)
	out["network"] = collect.RunNetworkTest(context.Background(), "once", stunServers, doSpeedtest)
	// chỉ kiểm tra, không cài/sửa gì khi chạy -once
	out["host"] = hostsetup.New(hostsetup.Config{Mode: "check", Dir: exeDir()}).Ensure(context.Background())
	b, _ := json.MarshalIndent(out, "", "  ")
	os.Stdout.Write(append(b, '\n'))
}

// ---------- outbox: hàng đợi có giới hạn, giữ message khi mất mạng ----------

type outbox struct {
	mu     sync.Mutex
	q      []proto.Envelope
	max    int
	notify chan struct{}
}

func newOutbox(max int) *outbox { return &outbox{max: max, notify: make(chan struct{}, 1)} }

func (o *outbox) Push(e proto.Envelope) {
	o.mu.Lock()
	o.q = append(o.q, e)
	if len(o.q) > o.max {
		o.q = o.q[len(o.q)-o.max:] // bỏ message cũ nhất
	}
	o.mu.Unlock()
	select {
	case o.notify <- struct{}{}:
	default:
	}
}

func (o *outbox) Peek() (proto.Envelope, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if len(o.q) == 0 {
		return proto.Envelope{}, false
	}
	return o.q[0], true
}

func (o *outbox) Pop() {
	o.mu.Lock()
	if len(o.q) > 0 {
		o.q = o.q[1:]
	}
	o.mu.Unlock()
}

func (o *outbox) Len() int { o.mu.Lock(); defer o.mu.Unlock(); return len(o.q) }

// ---------- thống kê ping ----------

// pingStats theo dõi từng ping theo số thứ tự. Ping chưa có pong sau pingLostAfter
// mới bị tính là mất (tránh tính nhầm ping vừa gửi sát lúc chốt số liệu).
const pingLostAfter = 3 * time.Second

type pingStats struct {
	mu      sync.Mutex
	seq     uint64
	pending map[uint64]time.Time
	rtts    []float64
	lost    int
}

func (p *pingStats) next() uint64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.pending == nil {
		p.pending = map[uint64]time.Time{}
	}
	p.seq++
	p.pending[p.seq] = time.Now()
	return p.seq
}

func (p *pingStats) recv(seq uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if t, ok := p.pending[seq]; ok {
		p.rtts = append(p.rtts, float64(time.Since(t).Microseconds())/1000)
		delete(p.pending, seq)
	}
}

// snapshot trả về (avg, max, jitter, loss%, count) rồi reset. -1 nếu chưa có dữ liệu.
func (p *pingStats) snapshot() (avg, mx, jitter, loss float64, n int) {
	p.mu.Lock()
	now := time.Now()
	for s, t := range p.pending {
		if now.Sub(t) > pingLostAfter {
			p.lost++
			delete(p.pending, s)
		}
	}
	rtts, lost := p.rtts, p.lost
	p.rtts, p.lost = nil, 0
	p.mu.Unlock()

	n = len(rtts) + lost
	if n == 0 {
		return -1, -1, -1, -1, 0
	}
	loss = float64(lost) / float64(n) * 100
	if len(rtts) == 0 {
		return -1, -1, -1, r1(loss), n
	}
	var sum, jsum float64
	for i, v := range rtts {
		sum += v
		mx = math.Max(mx, v)
		if i > 0 {
			jsum += math.Abs(v - rtts[i-1])
		}
	}
	avg = sum / float64(len(rtts))
	if len(rtts) > 1 {
		jitter = jsum / float64(len(rtts)-1)
	}
	return r1(avg), r1(mx), r1(jitter), r1(loss), n
}

// ---------- tiện ích ----------

func exeDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(exe)
}

func setupLog(path string) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	log.SetOutput(io.MultiWriter(os.Stdout, f))
}

func loadOrCreateID(path string) string {
	if b, err := os.ReadFile(path); err == nil {
		if id := strings.TrimSpace(string(b)); id != "" {
			return id
		}
	}
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	host, _ := os.Hostname()
	id := strings.ToLower(sanitize(host)) + "-" + hex.EncodeToString(buf)
	_ = os.WriteFile(path, []byte(id), 0o644)
	return id
}

func sanitize(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r < 128 && (r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z') {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "pc"
	}
	return b.String()
}

func splitCSV(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func r1(f float64) float64 { return math.Round(f*10) / 10 }
