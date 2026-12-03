// Dữ liệu mẫu (GPU/CPU/ISP/NAT) và type cho tiệm/máy giả lập.
package main

import (
	"math/rand"
	"sync"
	"time"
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
