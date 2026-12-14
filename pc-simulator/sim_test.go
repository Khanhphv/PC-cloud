package main

import (
	"strings"
	"testing"
	"time"

	"pc-simulator/internal/proto"
)

// TestSimLogLineReflectsBusyState: dòng log giả phải phân biệt được busy/idle và không bị
// nhầm là log của agent thật (test /admin/logs/devices không được hiểu sai dữ liệu giả lập).
func TestSimLogLineReflectsBusyState(t *testing.T) {
	ts := time.Date(2026, 1, 2, 15, 4, 5, 0, time.UTC)
	m := &machine{busy: true}
	line := simLogLine(ts, m, proto.Metrics{CPUPct: 42.3, RAMPct: 55.1, IdleSec: 0})
	if !strings.Contains(line, "busy") {
		t.Fatalf("thiếu trạng thái busy: %q", line)
	}
	if !strings.Contains(line, "giả lập") {
		t.Fatalf("thiếu nhãn giả lập: %q", line)
	}

	m.busy = false
	line = simLogLine(ts, m, proto.Metrics{IdleSec: 30})
	if !strings.Contains(line, "idle") {
		t.Fatalf("thiếu trạng thái idle: %q", line)
	}
}
