// Đo RTT/jitter/loss qua ping-pong WebSocket với server.
package main

import (
	"math"
	"sync"
	"time"
)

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
