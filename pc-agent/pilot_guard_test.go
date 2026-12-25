package main

import (
	"context"
	"pc-agent/internal/hostsetup"
	"strings"
	"testing"
	"time"
)

func TestPilotGuardRejectsStaleAttempt(t *testing.T) {
	dir := t.TempDir()
	current := pilotGuard{Attempt: strings.Repeat("a", 32), Phase: "arming", Until: time.Now().Add(time.Minute).UnixMilli()}
	if err := saveGuard(dir, current); err != nil {
		t.Fatal(err)
	}
	got, err := readGuard(dir)
	if err != nil || got != current {
		t.Fatal(got, err)
	}
	if err := applyPilotGuard(context.Background(), dir, current, nil); err != nil {
		t.Fatal(err)
	}
	other := current
	other.Attempt = strings.Repeat("b", 32)
	if err := applyPilotGuard(context.Background(), dir, other, nil); err == nil {
		t.Fatal("changed live lease")
	}
	other = current
	other.Until = 1
	if err := applyPilotGuard(context.Background(), dir, other, nil); err == nil {
		t.Fatal("accepted expired lease")
	}
}

func TestPilotRecoveryAtDeadline(t *testing.T) {
	g := pilotGuard{Attempt: strings.Repeat("a", 32), Phase: "committing", Until: 1000}
	if pilotNeedsRecovery(g, 999) || !pilotNeedsRecovery(g, 1000) {
		t.Fatal("incorrect deadline boundary")
	}
	g.Phase = "cleaned"
	if pilotNeedsRecovery(g, 1001) || pilotNeedsRecovery(pilotGuard{}, 1001) {
		t.Fatal("unnecessary startup recovery")
	}
}

func TestHideBlockedHost(t *testing.T) {
	ok := hostsetup.Health{UUID: "pc", APIOK: true, Desktop: true, PilotLeaseGate: true}
	const off = "Windows Firewall đang tắt"
	cases := []struct {
		name    string
		err     string
		guard   pilotGuard
		desktop bool
	}{
		{"firewall bật", "", pilotGuard{}, true},
		{"firewall tắt, máy trống", off, pilotGuard{}, false},
		{"firewall tắt giữa phiên: khách vẫn nối lại được", off, pilotGuard{Phase: "committing", Until: 1001}, true},
		{"phiên đã hết hạn", off, pilotGuard{Phase: "committing", Until: 1000}, false},
		{"đang dọn", off, pilotGuard{Phase: "cleanup", Until: 1001}, false},
		{"đã dọn", off, pilotGuard{Phase: "cleaned", Until: 1001}, false},
	}
	for _, c := range cases {
		got := hideBlockedHost(ok, c.err, c.guard, 1000)
		if got.Desktop != c.desktop || !got.PilotLeaseGate || !got.APIOK {
			t.Errorf("%s: %+v, muốn desktop=%v", c.name, got, c.desktop)
		}
	}
}
