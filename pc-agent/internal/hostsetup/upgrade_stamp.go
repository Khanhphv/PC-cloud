package hostsetup

import (
	"os"
	"path/filepath"
	"time"
)

// Mốc cài đè Sunshine được ghi ra file: agent crash liên tục được Windows mở lại mỗi phút, chỉ nhớ trong
// RAM thì giới hạn 1 lần/giờ mất tác dụng, và mỗi lần cài đè lại ngắt stream.
func (m *Manager) upgradeStamp() string { return filepath.Join(m.cfg.Dir, "sunshine-upgrade.stamp") }

func (m *Manager) markUpgrade() {
	m.upgradeAt = time.Now()
	_ = os.WriteFile(m.upgradeStamp(), nil, 0o644)
}

func (m *Manager) lastUpgrade() time.Time {
	if m.upgradeAt.IsZero() {
		// Mốc ở tương lai (đồng hồ vừa bị chỉnh lùi) coi như không có, nếu không sẽ chờ rất lâu.
		if info, err := os.Stat(m.upgradeStamp()); err == nil && !info.ModTime().After(time.Now().Add(time.Minute)) {
			m.upgradeAt = info.ModTime()
		}
	}
	return m.upgradeAt
}
