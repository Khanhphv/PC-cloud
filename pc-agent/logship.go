// Gửi log agent (đã ghi ra console/agent.log qua setupLog) lên server theo lô, để giám sát tập
// trung trong giai đoạn phát triển — xem CLAUDE.md. Mật khẩu quản trị Sunshine không lọt vào đây:
// hostsetup.Manager.logCreds ghi qua logger riêng (Config.CredsLog), không qua log.Default() nên
// không đi qua logShipper — cô lập theo đường ghi, không dựa vào lọc chuỗi ký tự (dễ bỏ
// sót/lọc nhầm, xem sensitiveLogLine dưới, chỉ còn là lớp chặn phụ).
package main

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"time"

	"pc-agent/internal/proto"
)

// maxShippedLogLines: hàng đợi cục bộ (logShipper) chờ logShipLoop gom mỗi "every" — dòng cũ
// nhất bị bỏ nếu đầy (logShipLoop không chạy được, vd ctx đã Done).
const maxShippedLogLines = 2000

// maxShippedLogLineLen: cắt dòng quá dài trước khi xếp hàng — khớp maxDeviceLogLineLen phía
// pc-server, và để 1 dòng không bao giờ một mình vượt maxLogEnvelopeBytes dưới.
const maxShippedLogLineLen = 4096

// maxLogEnvelopeBytes: 1 envelope agent.log không được vượt ngưỡng này — pc-server giới hạn
// đọc 1 message WebSocket ở 1MB (ws.go: SetReadLimit(1<<20)); vượt ngưỡng đó thì ReadMessage lỗi,
// server đóng kết nối, mà envelope chỉ bị Pop khỏi logOb sau khi ghi thành công — agent sẽ
// reconnect rồi lại gửi đúng envelope quá khổ đó, lặp vô hạn ("poison message"). Để dư nhiều so
// với 1MB (log dồn dập vẫn chia đều, không cần sát ngưỡng).
const maxLogEnvelopeBytes = 256 * 1024

// logShipper là io.Writer gắn thêm vào log.SetOutput: mỗi dòng log ghi ra được giữ lại
// (trừ dòng nhạy cảm, cắt bớt nếu quá dài) để logShipLoop gửi lên server theo lô.
type logShipper struct {
	mu    sync.Mutex
	lines []string
}

// sensitiveLogLine: lớp chặn phụ (xem comment đầu file) — chỉ còn tác dụng nếu có log nào khác
// lọt chứa "pass=" ngoài dự kiến.
func sensitiveLogLine(line string) bool {
	return strings.Contains(line, "pass=")
}

func (s *logShipper) Write(p []byte) (int, error) {
	line := strings.TrimRight(string(p), "\n")
	if len(line) > maxShippedLogLineLen {
		line = line[:maxShippedLogLineLen]
	}
	if line != "" && !sensitiveLogLine(line) {
		s.mu.Lock()
		s.lines = append(s.lines, line)
		if len(s.lines) > maxShippedLogLines {
			s.lines = s.lines[len(s.lines)-maxShippedLogLines:]
		}
		s.mu.Unlock()
	}
	return len(p), nil
}

// drain trả về các dòng đang chờ rồi xóa khỏi hàng đợi.
func (s *logShipper) drain() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.lines) == 0 {
		return nil
	}
	out := s.lines
	s.lines = nil
	return out
}

// splitLogBatch cắt "lines" thành lô đầu không vượt maxBytes (tính cả dấu phân dòng) và phần
// còn lại — luôn trả về ít nhất 1 dòng ở lô đầu dù dòng đó một mình đã vượt maxBytes, để
// logShipLoop không bao giờ kẹt lại ở 1 dòng không chia được.
func splitLogBatch(lines []string, maxBytes int) (batch, rest []string) {
	size := 0
	for i, l := range lines {
		lb := len(l) + 1
		if i > 0 && size+lb > maxBytes {
			return lines[:i], lines[i:]
		}
		size += lb
	}
	return lines, nil
}

// logShipLoop: gom dòng log mới mỗi "every" rồi đẩy vào logOb (hàng đợi riêng, không chung với
// ob của metrics/hello/host-status — log dồn dập lúc lỗi không được phép làm trôi mất các
// message quan trọng hơn cho việc kết nối lại/pairing). Chia thành nhiều envelope nếu lô dòng
// vượt maxLogEnvelopeBytes (xem comment hằng số).
func logShipLoop(ctx context.Context, agentID string, logOb *outbox, ship *logShipper, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			lines := ship.drain()
			for len(lines) > 0 {
				var batch []string
				batch, lines = splitLogBatch(lines, maxLogEnvelopeBytes)
				data, err := json.Marshal(proto.AgentLog{Lines: batch})
				if err != nil {
					break
				}
				logOb.Push(proto.Envelope{Type: proto.TypeAgentLog, AgentID: agentID, TS: time.Now().Unix(), Data: data})
			}
		}
	}
}
