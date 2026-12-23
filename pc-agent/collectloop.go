// Các vòng thu thập (hello/metrics/network) và chế độ -once (chỉ in ra, không gửi).
package main

import (
	"context"
	"encoding/json"
	"log"
	"os"
	"time"

	"pc-agent/internal/collect"
	"pc-agent/internal/hostsetup"
	"pc-agent/internal/proto"
)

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
			log.Printf("metrics: cpu=%.1f%% ram=%.1f%%(%dMB) idle=%ds net=%.0f/%.0fKbps rtt_server=%.1fms(jitter %.1fms, loss %.0f%%)",
				m.CPUPct, m.RAMPct, m.RAMUsedMB, m.IdleSec, m.NetRxKbps, m.NetTxKbps, m.RTTAvgMs, m.JitterMs, m.PingLoss)
			for _, g := range m.GPUs {
				log.Printf("gpu[%d]: util=%.0f%% temp=%.0fC vram_used=%dMB enc_sessions=%d", g.Index, g.UtilPct, g.TempC, g.VRAMUsedMB, g.EncSessions)
			}
			ob.Push(envelope(agentID, proto.TypeMetrics, m))
		}
	}
}

// startupNetTestGap: vừa đo mạng trong khoảng này thì bỏ lần đo lúc khởi động.
const startupNetTestGap = 10 * time.Minute

func netLoop(ctx context.Context, agentID string, ob *outbox, every time.Duration,
	stunServers []string, doSpeedtest bool, trigger <-chan string, stamp string) {

	run := func(reason string) {
		touch(stamp)
		log.Printf("test mạng (%s)...", reason)
		nt := collect.RunNetworkTest(ctx, reason, stunServers, doSpeedtest)
		log.Printf("mạng: ip=%s isp=%s nat=%s down=%.1f up=%.1f Mbps ping=%.1fms",
			nt.PublicIP, nt.ISP, nt.NATMapping, nt.DownMbps, nt.UpMbps, nt.PingMs)
		ob.Push(envelope(agentID, proto.TypeNetwork, nt))
	}

	// lần đầu chạy sau 30s để máy ổn định
	select {
	case <-time.After(30 * time.Second):
		// Agent crash liên tục được Windows mở lại mỗi phút: không để mỗi lần mở lại là một speedtest.
		if !recent(stamp, startupNetTestGap, time.Now()) {
			run("startup")
		}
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

func printOnce(stunServers []string, doSpeedtest bool, showCreds bool) {
	out := map[string]any{"hello": buildHello()}
	s := collect.NewSampler()
	time.Sleep(2 * time.Second)
	out["metrics"] = s.Sample(2)
	out["network"] = collect.RunNetworkTest(context.Background(), "once", stunServers, doSpeedtest)
	// chỉ kiểm tra, không cài/sửa gì khi chạy -once
	out["host"] = hostsetup.New(hostsetup.Config{Mode: "check", Dir: exeDir(), ShowCreds: showCreds}).Ensure(context.Background())
	b, _ := json.MarshalIndent(out, "", "  ")
	os.Stdout.Write(append(b, '\n'))
}
