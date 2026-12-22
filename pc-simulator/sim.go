// Vòng đời 1 máy giả lập: kết nối, backfill lịch sử, rồi gửi realtime.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"time"

	"github.com/gorilla/websocket"

	"pc-simulator/internal/proto"
)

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
			metrics := m.metrics(t, live, loc)
			if err := m.send(conn, proto.TypeMetrics, t, metrics); err != nil {
				return err
			}
			// Log giả lập — để test trang Log thiết bị (/app/admin/device-logs) trên pc-server mà không cần
			// máy Windows thật chạy pc-agent (xem CLAUDE.md § log tập trung giai đoạn dev).
			logLines := proto.AgentLog{Lines: []string{simLogLine(t, m, metrics)}}
			if err := m.send(conn, proto.TypeAgentLog, t, logLines); err != nil {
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

// simLogLine: dòng log giả theo đúng khuôn log.Printf (giờ + nội dung) của pc-agent thật, chỉ
// đủ để thấy luồng agent.log -> device_logs -> trang Log thiết bị hoạt động khi test.
func simLogLine(t time.Time, m *machine, x proto.Metrics) string {
	status := "idle"
	if m.busy {
		status = "busy"
	}
	return fmt.Sprintf("%s [giả lập] %s cpu=%.1f%% ram=%.1f%% idle=%ds (không phải agent thật)",
		t.Format("2006/01/02 15:04:05"), status, x.CPUPct, x.RAMPct, x.IdleSec)
}

func (m *machine) send(conn *websocket.Conn, typ string, t time.Time, data any) error {
	m.wmu.Lock()
	defer m.wmu.Unlock()
	raw, _ := json.Marshal(data)
	_ = conn.SetWriteDeadline(time.Now().Add(30 * time.Second))
	return conn.WriteJSON(proto.Envelope{Type: typ, AgentID: m.id, TS: t.Unix(), Data: raw})
}
