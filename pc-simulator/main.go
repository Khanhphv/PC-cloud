// pc-simulator: giả lập nhiều máy ở nhiều tiệm net gửi số liệu về server.
//
//   - Sinh dữ liệu lịch sử N ngày (backfill) để có ngay báo cáo theo giờ.
//   - Sau đó tiếp tục gửi realtime như agent thật.
//
// Mô hình: mỗi tiệm có nhà mạng, kiểu NAT, upload riêng. Mỗi máy chuyển đổi
// giữa "có khách" và "rảnh" theo xác suất phụ thuộc giờ trong ngày (tối đông, sáng vắng).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math"
	"math/rand"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"pc-simulator/internal/proto"
)

// Tỉ lệ máy có khách theo giờ (giờ VN), kiểu tiệm net thông thường.
var occupancyByHour = [24]float64{
	0.35, 0.25, 0.15, 0.10, 0.08, 0.06, // 0-5h
	0.08, 0.10, 0.15, 0.20, 0.25, 0.35, // 6-11h
	0.45, 0.45, 0.50, 0.55, 0.60, 0.70, // 12-17h
	0.85, 0.90, 0.95, 0.90, 0.75, 0.55, // 18-23h
}

var gpuModels = []struct {
	name string
	vram uint64
}{
	{"NVIDIA GeForce RTX 3060", 12288},
	{"NVIDIA GeForce RTX 4060", 8188},
	{"NVIDIA GeForce GTX 1660 SUPER", 6144},
	{"NVIDIA GeForce RTX 2060", 6144},
	{"NVIDIA GeForce RTX 3070", 8192},
}

var cpuModels = []string{
	"Intel(R) Core(TM) i5-12400F", "Intel(R) Core(TM) i5-10400F", "AMD Ryzen 5 5600", "Intel(R) Core(TM) i3-12100F",
}

var isps = []string{"Viettel", "FPT Telecom", "VNPT"}

var natTypes = []string{"endpoint-independent", "endpoint-independent", "endpoint-dependent", "multiple-ip"}

type venue struct {
	name     string
	publicIP string
	isp      string
	nat      string
	upMbps   float64
	downMbps float64
	basePing float64
}

type machine struct {
	id       string
	venue    *venue
	gpu      int
	cpu      string
	busy     bool
	idleFrom time.Time // thời điểm bắt đầu rảnh
	rng      *rand.Rand
	wmu      sync.Mutex // gorilla/websocket không cho ghi đồng thời
}

func main() {
	serverURL := flag.String("server", "ws://127.0.0.1:8080/ws", "WebSocket URL của server")
	token := flag.String("token", "", "agent token")
	nVenues := flag.Int("venues", 3, "số tiệm giả lập")
	perVenue := flag.Int("machines", 10, "số máy mỗi tiệm")
	backfill := flag.Duration("backfill", 14*24*time.Hour, "sinh dữ liệu lịch sử bao lâu (0 = không)")
	backStep := flag.Duration("backfill-step", 5*time.Minute, "bước thời gian khi sinh lịch sử")
	live := flag.Duration("interval", 15*time.Second, "chu kỳ gửi realtime sau khi backfill xong (0 = thoát)")
	tz := flag.Int("tz", 7, "múi giờ dùng cho mô hình giờ cao điểm")
	seed := flag.Int64("seed", 42, "seed ngẫu nhiên (cùng seed = cùng bộ máy)")
	flag.Parse()

	loc := time.FixedZone("local", *tz*3600)
	rng := rand.New(rand.NewSource(*seed))

	var machines []*machine
	for v := 0; v < *nVenues; v++ {
		ven := &venue{
			name:     fmt.Sprintf("tiem%d", v+1),
			publicIP: fmt.Sprintf("203.0.113.%d", 10+v), // dải IP dành cho tài liệu/test
			isp:      isps[rng.Intn(len(isps))],
			nat:      natTypes[rng.Intn(len(natTypes))],
			upMbps:   []float64{40, 80, 100, 150, 200, 300}[rng.Intn(6)],
			basePing: 8 + rng.Float64()*25,
		}
		ven.downMbps = ven.upMbps * (1 + rng.Float64()*2)
		log.Printf("%s: ip=%s isp=%s nat=%s up=%.0fMbps", ven.name, ven.publicIP, ven.isp, ven.nat, ven.upMbps)
		for i := 0; i < *perVenue; i++ {
			machines = append(machines, &machine{
				id:    fmt.Sprintf("sim-%s-pc%02d", ven.name, i+1),
				venue: ven,
				gpu:   rng.Intn(len(gpuModels)),
				cpu:   cpuModels[rng.Intn(len(cpuModels))],
				rng:   rand.New(rand.NewSource(rng.Int63())),
			})
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	var wg sync.WaitGroup
	sem := make(chan struct{}, 8) // giới hạn số máy backfill cùng lúc để SQLite không nghẽn
	for _, m := range machines {
		wg.Add(1)
		go func(m *machine) {
			defer wg.Done()
			if err := m.run(ctx, *serverURL, *token, *backfill, *backStep, *live, loc, sem); err != nil && ctx.Err() == nil {
				log.Printf("[%s] lỗi: %v", m.id, err)
			}
		}(m)
	}
	wg.Wait()
	log.Println("simulator dừng")
}

func (m *machine) run(ctx context.Context, url, token string, backfill, step, live time.Duration,
	loc *time.Location, sem chan struct{}) error {

	h := http.Header{}
	h.Set("Authorization", "Bearer "+token)
	h.Set("X-Agent-ID", m.id)
	conn, _, err := websocket.DefaultDialer.DialContext(ctx, url, h)
	if err != nil {
		return err
	}
	defer conn.Close()
	go func() { // đọc để nhận lệnh từ server (vd network.test)
		for {
			_, msg, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var c proto.Command
			if json.Unmarshal(msg, &c) == nil && c.Type == proto.CmdNetworkTest {
				_ = m.send(conn, proto.TypeNetwork, time.Now(), m.networkTest(time.Now(), loc, "server"))
			}
		}
	}()

	now := time.Now()
	if err := m.send(conn, proto.TypeHello, now, m.hello()); err != nil {
		return err
	}

	// ---- backfill ----
	if backfill > 0 {
		sem <- struct{}{}
		start := now.Add(-backfill)
		m.idleFrom = start
		lastNet := time.Time{}
		for t := start; t.Before(now) && ctx.Err() == nil; t = t.Add(step) {
			m.step(t, step, loc)
			if err := m.send(conn, proto.TypeMetrics, t, m.metrics(t, step, loc)); err != nil {
				<-sem
				return err
			}
			if t.Sub(lastNet) >= 2*time.Hour {
				_ = m.send(conn, proto.TypeNetwork, t, m.networkTest(t, loc, "schedule"))
				lastNet = t
			}
		}
		<-sem
		log.Printf("[%s] backfill xong", m.id)
	}

	if live <= 0 {
		return nil
	}

	// ---- realtime ----
	tick := time.NewTicker(live)
	defer tick.Stop()
	lastNet := time.Now()
	for {
		select {
		case <-ctx.Done():
			return nil
		case t := <-tick.C:
			m.step(t, live, loc)
			if err := m.send(conn, proto.TypeMetrics, t, m.metrics(t, live, loc)); err != nil {
				return err
			}
			if t.Sub(lastNet) >= 2*time.Hour {
				_ = m.send(conn, proto.TypeNetwork, t, m.networkTest(t, loc, "schedule"))
				lastNet = t
			}
		}
	}
}

// step: cập nhật trạng thái có khách/rảnh theo chuỗi Markov.
// Xác suất dừng ổn định = occupancy của giờ đó; phiên trung bình ~1h.
func (m *machine) step(t time.Time, dt time.Duration, loc *time.Location) {
	occ := occupancyByHour[t.In(loc).Hour()]
	pOff := dt.Hours() / 1.0 // phiên trung bình 1 giờ
	pOn := pOff * occ / math.Max(1-occ, 0.02)
	if m.busy {
		if m.rng.Float64() < pOff {
			m.busy = false
			m.idleFrom = t
		}
	} else if m.rng.Float64() < pOn {
		m.busy = true
	}
}

func (m *machine) hello() proto.Hello {
	g := gpuModels[m.gpu]
	return proto.Hello{
		AgentVersion: "sim-0.1.0",
		Machine: proto.MachineInfo{
			Hostname: m.id, OS: "windows", Platform: "Microsoft Windows 10 Pro", PlatformVersion: "10.0.19045",
			Arch: "amd64", CPUModel: m.cpu, CPUCores: 6, CPUThreads: 12, RAMTotalMB: 16384,
			Disks: []proto.DiskInfo{{Mount: "C:", TotalGB: 480, FreeGB: 120 + m.rng.Float64()*100}},
		},
		GPUs:     []proto.GPUInfo{{Name: g.name, Vendor: "NVIDIA", DriverVersion: "566.36", VRAMMB: g.vram, Encoder: "NVENC", Source: "simulator"}},
		Displays: []proto.DisplayInfo{{Adapter: g.name, Width: 1920, Height: 1080, RefreshHz: []int{75, 144, 165}[m.rng.Intn(3)]}},
		LocalIPs: []string{fmt.Sprintf("Ethernet=192.168.1.%d", 100+m.rng.Intn(100))},
	}
}

func (m *machine) metrics(t time.Time, dt time.Duration, loc *time.Location) proto.Metrics {
	r := m.rng
	x := proto.Metrics{IntervalSec: int(dt.Seconds()), RAMPct: 0, PingCount: int(dt.Seconds() / 2)}
	g := gpuModels[m.gpu]
	var gm proto.GPUMetric
	if m.busy {
		x.IdleSec = int64(r.Intn(20))
		x.CPUPct = 30 + r.Float64()*40
		x.RAMPct = 50 + r.Float64()*30
		gm = proto.GPUMetric{UtilPct: 55 + r.Float64()*44, TempC: 62 + r.Float64()*18, VRAMUsedMB: g.vram * uint64(40+r.Intn(50)) / 100}
		x.NetRxKbps = 500 + r.Float64()*4000
		x.NetTxKbps = 200 + r.Float64()*800
	} else {
		x.IdleSec = int64(t.Sub(m.idleFrom).Seconds())
		x.CPUPct = 1 + r.Float64()*4
		x.RAMPct = 20 + r.Float64()*5
		gm = proto.GPUMetric{UtilPct: r.Float64() * 3, TempC: 35 + r.Float64()*8, VRAMUsedMB: 300 + uint64(r.Intn(200))}
		x.NetRxKbps = r.Float64() * 20
		x.NetTxKbps = r.Float64() * 10
	}
	x.GPUs = []proto.GPUMetric{gm}
	x.RAMUsedMB = uint64(x.RAMPct / 100 * 16384)

	// mạng tiệm càng đông, ping và jitter càng tăng
	load := occupancyByHour[t.In(loc).Hour()]
	x.RTTAvgMs = m.venue.basePing*(1+load*0.6) + r.Float64()*4
	x.RTTMaxMs = x.RTTAvgMs + r.Float64()*20*load
	x.JitterMs = 0.5 + r.Float64()*6*load
	if r.Float64() < 0.03*load {
		x.PingLoss = 5 + r.Float64()*15
	}
	for _, p := range []*float64{&x.CPUPct, &x.RAMPct, &x.NetRxKbps, &x.NetTxKbps, &x.RTTAvgMs, &x.RTTMaxMs, &x.JitterMs, &x.PingLoss, &x.GPUs[0].UtilPct, &x.GPUs[0].TempC} {
		*p = math.Round(*p*10) / 10
	}
	return x
}

func (m *machine) networkTest(t time.Time, loc *time.Location, trigger string) proto.NetworkTest {
	r := m.rng
	load := occupancyByHour[t.In(loc).Hour()]
	v := m.venue
	nt := proto.NetworkTest{
		Trigger:    trigger,
		LocalIPs:   []string{"Ethernet=192.168.1.x"},
		PublicIP:   v.publicIP,
		NATMapping: v.nat,
		ISP:        v.isp,
		PortKept:   v.nat == "endpoint-independent" && r.Intn(2) == 0,
		// tiệm đông thì băng thông đo được còn lại ít hơn
		UpMbps:        math.Round(v.upMbps*(1-0.6*load)*(0.85+r.Float64()*0.3)*10) / 10,
		DownMbps:      math.Round(v.downMbps*(1-0.5*load)*(0.85+r.Float64()*0.3)*10) / 10,
		PingMs:        math.Round((v.basePing+r.Float64()*5)*10) / 10,
		JitterMs:      math.Round((1+r.Float64()*5*load)*10) / 10,
		SpeedtestHost: "Hanoi (simulated)",
		DurationSec:   25,
	}
	nt.MappedAddrs = []string{v.publicIP + ":" + fmt.Sprint(40000+r.Intn(20000))}
	return nt
}

func (m *machine) send(conn *websocket.Conn, typ string, t time.Time, data any) error {
	m.wmu.Lock()
	defer m.wmu.Unlock()
	raw, _ := json.Marshal(data)
	_ = conn.SetWriteDeadline(time.Now().Add(30 * time.Second))
	return conn.WriteJSON(proto.Envelope{Type: typ, AgentID: m.id, TS: t.Unix(), Data: raw})
}
