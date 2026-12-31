// Vòng kiểm tra/cài/cấu hình Sunshine định kỳ, báo trạng thái về server.
package main

import (
	"context"
	"log"
	"time"

	"pc-agent/internal/hostsetup"
	"pc-agent/internal/proto"
)

// hostLoop: kiểm tra/cài/cấu hình Sunshine định kỳ và gửi trạng thái về server.
// recoverPilot: dọn phiên pilot quá hạn còn sót. Thử lại sau mỗi lần kiểm tra vì Sunshine có thể vừa được sửa xong.
func hostLoop(ctx context.Context, agentID string, ob *outbox, mgr *hostsetup.Manager,
	every time.Duration, refresh <-chan struct{}, tray *trayPublisher, recoverPilot func() error) {

	run := func() {
		if mgr.RecoverTailnet(ctx) {
			ob.Push(envelope(agentID, "tailscale.switch-result", newTailnetResult(true, nil)))
		}
		st := mgr.Ensure(ctx)
		log.Printf("host: stage=%s sunshine(installed=%v running=%v api=%v ver=%s upnp=%v paired=%d) tailscale=%s firewall(open=%v rules=%v app=%v block=%d profiles=%v) %s",
			st.Stage, st.Sunshine.Installed, st.Sunshine.Running, st.Sunshine.APIOK, st.Sunshine.Version,
			st.Sunshine.UPnP, st.Sunshine.PairedClients, st.Tailscale.IP,
			st.Firewall.Open, st.Firewall.RulesOK, st.Firewall.AppAllow, len(st.Firewall.Blocking), st.Firewall.Profiles, st.Error)
		if st.Firewall.Error != "" {
			log.Printf("host: firewall: %s", st.Firewall.Error)
		}
		if len(st.SecuritySoftware) > 0 {
			log.Printf("host: phát hiện phần mềm bảo mật bên thứ 3 đang chạy (có thể có firewall riêng, agent không kiểm tra được): %v", st.SecuritySoftware)
		}
		if st.Tailscale.ShieldsUp {
			log.Printf("host: Tailscale \"Block incoming connections\" (shields-up) đang BẬT trên host — chặn Moonlight nối vào qua Tailscale")
		}
		if len(st.Tailscale.SuspiciousRoutes) > 0 {
			log.Printf("host: nghi vấn subnet route lạ trong tailnet (đè lên dải CGNAT 100.64.0.0/10): %v", st.Tailscale.SuspiciousRoutes)
		}
		ob.Push(envelope(agentID, proto.TypeHostStatus, st))
		tray.SetHost(st)
		if err := recoverPilot(); err != nil {
			log.Print("pilot recovery: ", err)
		}
	}
	select {
	case <-time.After(3 * time.Second):
		run()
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
			run()
		case <-refresh:
			run()
		}
	}
}
