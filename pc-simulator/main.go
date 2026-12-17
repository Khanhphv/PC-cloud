// pc-simulator: giả lập nhiều máy ở nhiều tiệm net gửi số liệu về server.
//
//   - Sinh dữ liệu lịch sử N ngày (backfill) để có ngay báo cáo theo giờ.
//   - Sau đó tiếp tục gửi realtime như agent thật.
//
// Mô hình: mỗi tiệm có nhà mạng, kiểu NAT, upload riêng. Mỗi máy chuyển đổi
// giữa "có khách" và "rảnh" theo xác suất phụ thuộc giờ trong ngày (tối đông, sáng vắng).
//
// Code chia theo file cùng package main (xem CLAUDE.md § Tổ chức code):
//   - main.go:  flag, tạo tiệm/máy, chạy song song.
//   - model.go: dữ liệu mẫu (GPU/CPU/ISP) + type venue, machine.
//   - sim.go:   vòng đời 1 máy (kết nối, backfill, realtime).
//   - tokens.go: token riêng từng máy (-tokens).
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"math/rand"
	"os"
	"os/signal"
	"sync"
	"time"
)

func main() {
	serverURL := flag.String("server", "ws://127.0.0.1:8080/ws", "WebSocket URL của server")
	token := flag.String("token", "", "token agent dùng cho máy không có trong -tokens")
	tokensFile := flag.String("tokens", "", "file JSON {agent_id: token}, mỗi máy một token (pc-server-nest issue-agent-token.js)")
	nVenues := flag.Int("venues", 3, "số tiệm giả lập")
	perVenue := flag.Int("machines", 10, "số máy mỗi tiệm")
	backfill := flag.Duration("backfill", 14*24*time.Hour, "sinh dữ liệu lịch sử bao lâu (0 = không)")
	backStep := flag.Duration("backfill-step", 5*time.Minute, "bước thời gian khi sinh lịch sử")
	live := flag.Duration("interval", 15*time.Second, "chu kỳ gửi realtime sau khi backfill xong (0 = thoát)")
	tz := flag.Int("tz", 7, "múi giờ dùng cho mô hình giờ cao điểm")
	seed := flag.Int64("seed", 42, "seed ngẫu nhiên (cùng seed = cùng bộ máy)")
	flag.Parse()

	tokens, err := loadTokens(*tokensFile)
	if err != nil {
		log.Fatal(err)
	}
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
			if err := m.run(ctx, *serverURL, tokenFor(tokens, m.id, *token), *backfill, *backStep, *live, loc, sem); err != nil && ctx.Err() == nil {
				log.Printf("[%s] lỗi: %v", m.id, err)
			}
		}(m)
	}
	wg.Wait()
	log.Println("simulator dừng")
}
