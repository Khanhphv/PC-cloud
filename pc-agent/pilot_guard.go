package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"pc-agent/internal/hostsetup"
	"regexp"
	"strings"
	"time"
)

type pilotGuard struct {
	Attempt   string `json:"attempt"`
	Phase     string `json:"phase"`
	Until     int64  `json:"until"`
	Committed int64  `json:"committed,omitempty"`
}

// pilotLeaseTimeout: hạn cho cả một lệnh phiên thuê. Dài hơn tổng hạn của các bước bên trong (mở/đóng cổng
// firewall 2×20s, đặt lịch 30s, khởi động Sunshine 45s) để bước nào lỗi thì báo đúng lỗi của bước đó.
const pilotLeaseTimeout = 2 * time.Minute

// pilotRefusal: message pilot.lease-error, báo server là host không thực hiện được lệnh. Server dừng giữ máy và
// trả lượt cho khách thay vì để khách chờ hết hạn (pc-server-nest/src/agent-socket.ts).
type pilotRefusal struct {
	Attempt string `json:"attempt"`
	Phase   string `json:"phase"`
	Until   int64  `json:"until"`
	Error   string `json:"error"`
}

func newPilotRefusal(g pilotGuard, err error) pilotRefusal {
	return pilotRefusal{Attempt: g.Attempt, Phase: g.Phase, Until: g.Until, Error: err.Error()}
}

var attemptID = regexp.MustCompile("^[a-f0-9]{32}$")

func readGuard(dir string) (pilotGuard, error) {
	var old pilotGuard
	b, err := os.ReadFile(filepath.Join(dir, "pilot-guard.json"))
	if errors.Is(err, os.ErrNotExist) {
		return old, nil
	}
	if err == nil {
		err = json.Unmarshal(b, &old)
	}
	return old, err
}
func saveGuard(dir string, g pilotGuard) error {
	b, err := json.Marshal(g)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".pilot-guard-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	e := f.Close()
	if err != nil {
		return err
	}
	if e != nil {
		return e
	}
	return os.Rename(f.Name(), filepath.Join(dir, "pilot-guard.json"))
}
func applyPilotGuard(ctx context.Context, dir string, g pilotGuard, mgr *hostsetup.Manager) error {
	if !attemptID.MatchString(g.Attempt) || g.Until <= 0 {
		return errors.New("invalid pilot lease")
	}
	return withPilotLock(func() error {
		old, err := readGuard(dir)
		if err != nil {
			return err
		}
		if old.Attempt != "" && old.Attempt != g.Attempt && old.Phase != "cleaned" {
			return errors.New("previous lease has not been cleaned")
		}
		switch g.Phase {
		case "cleanup":
			if old.Attempt == g.Attempt && old.Phase == "cleaned" {
				return nil
			}
			g.Committed = old.Committed
			if err = saveGuard(dir, g); err != nil {
				return err
			}
			if err = recoverPilotDesktop(ctx, mgr, g.Attempt); err != nil {
				return err
			}
			g.Phase = "cleaned"
			return saveGuard(dir, g)
		case "arming", "committing":
			if mgr != nil && (!isPilotInstallDir(dir) || !mgr.Health(ctx).PilotLeaseGate) {
				return errors.New("Sunshine does not provide the pilot admission gate")
			}
			if g.Until <= time.Now().UnixMilli() {
				return errors.New("pilot deadline passed")
			}
			if old.Attempt == g.Attempt && old.Phase == g.Phase && old.Until == g.Until {
				if g.Phase == "arming" && mgr != nil {
					return hostsetup.PilotNetworkGate(ctx, g.Until)
				}
				return nil
			}
			if old.Attempt == g.Attempt && (old.Phase != "arming" || g.Phase != "committing" || old.Until <= time.Now().UnixMilli()) {
				return errors.New("stale lease transition")
			}
			if g.Phase == "committing" && old.Attempt != g.Attempt {
				return errors.New("missing waiting guard")
			}
			if g.Phase == "arming" {
				if err = hostsetup.PilotNetworkGate(ctx, 0); err != nil {
					return err
				}
			}
			// Keep the original task installed when extending; it rechecks the durable deadline.
			if err = schedulePilotExpiry(ctx, g); err != nil {
				return err
			}
			if g.Phase == "committing" {
				g.Committed = g.Until
			}
			if err = saveGuard(dir, g); err != nil {
				return err
			}
			if g.Phase == "arming" {
				return hostsetup.PilotNetworkGate(ctx, g.Until)
			}
			return nil
		default:
			return errors.New("unknown pilot lease phase")
		}
	})
}
func expirePilotGuard(ctx context.Context, dir string, mgr *hostsetup.Manager) error {
	return withPilotLock(func() error {
		g, err := readGuard(dir)
		if err != nil {
			return err
		}
		if !pilotNeedsRecovery(g, time.Now().UnixMilli()) {
			return nil
		}
		if err = recoverPilotDesktop(ctx, mgr, g.Attempt); err != nil {
			return err
		}
		g.Phase = "cleaned"
		return saveGuard(dir, g)
	})
}

// Startup and the independent expiry task use the same closed-gate sequence.
func pilotNeedsRecovery(g pilotGuard, now int64) bool {
	return g.Attempt != "" && g.Phase != "cleaned" && g.Until <= now
}

// hideBlockedHost báo Desktop=false khi firewall chắc chắn làm lượt thuê thất bại, để server không
// cho khách giữ máy. Đang có phiên còn hạn thì giữ nguyên: server cũng dùng health khi khách nối lại.
func hideBlockedHost(h hostsetup.Health, firewallErr string, g pilotGuard, now int64) hostsetup.Health {
	live := (g.Phase == "arming" || g.Phase == "committing") && g.Until > now
	if firewallErr != "" && !live {
		h.Desktop = false
	}
	return h
}

func recoverPilotDesktop(ctx context.Context, mgr *hostsetup.Manager, attempt string) error {
	if err := hostsetup.PilotNetworkGate(ctx, 0); err != nil {
		return err
	}
	if err := hostsetup.StartPilotRecoveryService(ctx); err != nil {
		return err
	}
	return mgr.EndPilotDesktop(ctx, attempt)
}

func isPilotInstallDir(dir string) bool {
	programFiles := os.Getenv("ProgramFiles")
	return programFiles != "" && strings.EqualFold(filepath.Clean(dir), filepath.Join(programFiles, "PC Cloud Agent"))
}
