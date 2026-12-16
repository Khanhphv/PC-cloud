package main

import (
	"context"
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
