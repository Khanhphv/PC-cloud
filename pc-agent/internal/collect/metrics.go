package collect

import (
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/mem"
	gnet "github.com/shirou/gopsutil/v4/net"

	"pc-agent/internal/proto"
)

// Sampler giữ trạng thái giữa các lần lấy mẫu (để tính tốc độ mạng).
type Sampler struct {
	lastRx, lastTx uint64
	lastAt         time.Time
}

func NewSampler() *Sampler {
	s := &Sampler{}
	s.netRate() // lấy mốc ban đầu
	_, _ = cpu.Percent(0, false)
	return s
}

// Sample lấy CPU/RAM/GPU/mạng/idle. CPU% là trung bình từ lần gọi trước.
func (s *Sampler) Sample(intervalSec int) proto.Metrics {
	m := proto.Metrics{IntervalSec: intervalSec}
	if p, err := cpu.Percent(0, false); err == nil && len(p) > 0 {
		m.CPUPct = round1(p[0])
	}
	if v, err := mem.VirtualMemory(); err == nil {
		m.RAMPct = round1(v.UsedPercent)
		m.RAMUsedMB = v.Used / 1024 / 1024
	}
	m.GPUs = GPUMetrics()
	m.IdleSec = IdleSeconds()
	m.NetRxKbps, m.NetTxKbps = s.netRate()
	return m
}

func (s *Sampler) netRate() (rxKbps, txKbps float64) {
	c, err := gnet.IOCounters(false)
	if err != nil || len(c) == 0 {
		return 0, 0
	}
	now := time.Now()
	rx, tx := c[0].BytesRecv, c[0].BytesSent
	if !s.lastAt.IsZero() && rx >= s.lastRx && tx >= s.lastTx {
		sec := now.Sub(s.lastAt).Seconds()
		if sec > 0 {
			rxKbps = round1(float64(rx-s.lastRx) * 8 / 1000 / sec)
			txKbps = round1(float64(tx-s.lastTx) * 8 / 1000 / sec)
		}
	}
	s.lastRx, s.lastTx, s.lastAt = rx, tx, now
	return
}
