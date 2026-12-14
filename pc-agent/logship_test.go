package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"pc-agent/internal/proto"
)

func TestSensitiveLogLine(t *testing.T) {
	cases := []struct {
		line string
		want bool
	}{
		{"sunshine: [DEV] tài khoản quản trị: user=pcagent pass=abc123 | web UI: https://localhost:47990", true},
		{"máy: desktop-1 | CPU: Ryzen 5 (6 core) | RAM: 16384MB", false},
		{"mất kết nối: dial tcp: timeout (thử lại sau 1s, đang giữ 3 message)", false},
	}
	for _, c := range cases {
		if got := sensitiveLogLine(c.line); got != c.want {
			t.Errorf("sensitiveLogLine(%q) = %v, muốn %v", c.line, got, c.want)
		}
	}
}

// TestLogShipperFiltersSensitiveLines: dòng chứa mật khẩu quản trị Sunshine không được vào
// hàng đợi gửi lên server — mật khẩu không bao giờ rời máy host (xem CLAUDE.md).
func TestLogShipperFiltersSensitiveLines(t *testing.T) {
	var s logShipper
	_, _ = s.Write([]byte("sunshine: [DEV] tài khoản quản trị: user=pcagent pass=secret\n"))
	_, _ = s.Write([]byte("agent: dòng bình thường\n"))
	got := s.drain()
	if len(got) != 1 || got[0] != "agent: dòng bình thường" {
		t.Fatalf("hàng đợi sau lọc = %v, muốn đúng 1 dòng không nhạy cảm", got)
	}
}

// TestLogShipperDrainEmptiesQueue: drain() 2 lần liên tiếp lần sau phải rỗng.
func TestLogShipperDrainEmptiesQueue(t *testing.T) {
	var s logShipper
	_, _ = s.Write([]byte("dòng 1\n"))
	if got := s.drain(); len(got) != 1 {
		t.Fatalf("drain lần 1 = %v", got)
	}
	if got := s.drain(); len(got) != 0 {
		t.Fatalf("drain lần 2 phải rỗng, được %v", got)
	}
}

// TestLogShipperCapsQueue: mất mạng lâu, dòng log dồn lại không được phép phình vô hạn —
// chỉ giữ các dòng mới nhất.
func TestLogShipperCapsQueue(t *testing.T) {
	var s logShipper
	for i := 0; i < maxShippedLogLines+10; i++ {
		_, _ = s.Write([]byte("dòng\n"))
	}
	got := s.drain()
	if len(got) != maxShippedLogLines {
		t.Fatalf("hàng đợi = %d dòng, muốn tối đa %d", len(got), maxShippedLogLines)
	}
}

// TestLogShipperCapsLineLength: 1 dòng log quá dài (vd output PowerShell/Task Scheduler dồn 1
// khối, xem update.go) không được phép tự mình chiếm hết maxLogEnvelopeBytes.
func TestLogShipperCapsLineLength(t *testing.T) {
	var s logShipper
	long := strings.Repeat("x", maxShippedLogLineLen+500)
	_, _ = s.Write([]byte(long + "\n"))
	got := s.drain()
	if len(got) != 1 || len(got[0]) != maxShippedLogLineLen {
		t.Fatalf("độ dài dòng sau cắt = %d, muốn %d", len(got[0]), maxShippedLogLineLen)
	}
}

// TestSplitLogBatchBoundsSize: lô dòng vượt maxBytes phải được chia nhỏ, không bao giờ để 1
// envelope phình quá to — vượt ngưỡng đọc WebSocket 1MB của pc-server (ws.go: SetReadLimit)
// làm agent rơi vào vòng reconnect vô hạn vì gửi lại đúng envelope quá khổ đó mãi không xong.
func TestSplitLogBatchBoundsSize(t *testing.T) {
	lines := make([]string, 100)
	for i := range lines {
		lines[i] = strings.Repeat("a", 1000) // ~100KB tổng
	}
	var batches [][]string
	rest := lines
	for len(rest) > 0 {
		var batch []string
		batch, rest = splitLogBatch(rest, 30*1024) // ép chia nhỏ để test dễ kiểm tra
		batches = append(batches, batch)
	}
	if len(batches) < 3 {
		t.Fatalf("muốn chia thành nhiều lô (30KB/lô, tổng ~100KB), được %d lô", len(batches))
	}
	var total int
	for _, b := range batches {
		size := 0
		for _, l := range b {
			size += len(l) + 1
		}
		if size > 30*1024 {
			t.Fatalf("1 lô vượt maxBytes: %d byte", size)
		}
		total += len(b)
	}
	if total != len(lines) {
		t.Fatalf("mất dòng khi chia lô: còn %d, muốn %d", total, len(lines))
	}
}

// TestSplitLogBatchSingleOversizedLine: 1 dòng đơn lẻ đã vượt maxBytes vẫn phải đi được (không
// kẹt lại mãi) — splitLogBatch luôn trả ít nhất 1 dòng ở lô đầu.
func TestSplitLogBatchSingleOversizedLine(t *testing.T) {
	huge := strings.Repeat("x", 1000)
	lines := []string{huge, "dòng ngắn"}
	batch, rest := splitLogBatch(lines, 10) // maxBytes nhỏ hơn cả 1 dòng
	if len(batch) != 1 || batch[0] != huge {
		t.Fatalf("lô đầu = %v, muốn đúng 1 dòng quá khổ", batch)
	}
	if len(rest) != 1 || rest[0] != "dòng ngắn" {
		t.Fatalf("phần còn lại = %v", rest)
	}
}

// TestLogShipLoopSplitsOversizedBatch: logShipLoop phải đẩy nhiều envelope khi lô dòng vượt
// maxLogEnvelopeBytes, không gộp vào 1 envelope quá khổ.
func TestLogShipLoopSplitsOversizedBatch(t *testing.T) {
	ship := &logShipper{}
	line := strings.Repeat("a", maxShippedLogLineLen)
	// ~20 dòng x 4096 byte ~ 80KB > maxLogEnvelopeBytes (256KB)? Cần đủ dòng để vượt ngưỡng —
	// dùng số dòng lớn hơn maxLogEnvelopeBytes/maxShippedLogLineLen.
	n := maxLogEnvelopeBytes/maxShippedLogLineLen + 50
	for i := 0; i < n; i++ {
		_, _ = ship.Write([]byte(line + "\n"))
	}

	logOb := newOutbox(1000)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go logShipLoop(ctx, "agent-1", logOb, ship, 10*time.Millisecond)

	deadline := time.After(2 * time.Second)
	envelopes := 0
	totalLines := 0
	for {
		env, ok := logOb.Peek()
		if !ok {
			select {
			case <-deadline:
				t.Fatalf("chưa đủ envelope sau 2s (đã có %d)", envelopes)
			case <-time.After(5 * time.Millisecond):
			}
			continue
		}
		logOb.Pop()
		if len(env.Data) > maxLogEnvelopeBytes+4096 { // dư chút cho JSON overhead
			t.Fatalf("envelope %d vượt maxLogEnvelopeBytes: %d byte", envelopes, len(env.Data))
		}
		var al proto.AgentLog
		if err := json.Unmarshal(env.Data, &al); err != nil {
			t.Fatal(err)
		}
		envelopes++
		totalLines += len(al.Lines)
		if totalLines == n {
			if envelopes < 2 {
				t.Fatalf("muốn chia thành nhiều envelope, chỉ có %d", envelopes)
			}
			return
		}
	}
}

// TestLogShipLoopPushesBatch: logShipLoop gom các dòng đã ghi rồi đẩy đúng 1 envelope agent.log
// vào logOb (không chung với ob chính) khi tick.
func TestLogShipLoopPushesBatch(t *testing.T) {
	ship := &logShipper{}
	_, _ = ship.Write([]byte("dòng a\n"))
	_, _ = ship.Write([]byte("dòng b\n"))

	logOb := newOutbox(10)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go logShipLoop(ctx, "agent-1", logOb, ship, 10*time.Millisecond)

	deadline := time.After(time.Second)
	for {
		if env, ok := logOb.Peek(); ok {
			if env.Type != proto.TypeAgentLog || env.AgentID != "agent-1" {
				t.Fatalf("envelope sai: %+v", env)
			}
			var al proto.AgentLog
			if err := json.Unmarshal(env.Data, &al); err != nil {
				t.Fatal(err)
			}
			if len(al.Lines) != 2 || al.Lines[0] != "dòng a" || al.Lines[1] != "dòng b" {
				t.Fatalf("lines sai: %v", al.Lines)
			}
			return
		}
		select {
		case <-deadline:
			t.Fatal("logShipLoop không đẩy envelope sau 1s")
		case <-time.After(5 * time.Millisecond):
		}
	}
}
