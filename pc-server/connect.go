// Xác định đường Moonlight của khách ngoài Internet vào Sunshine trên host.
package main

import (
	"encoding/json"
	"log"
	"net"
	"strconv"
	"time"

	"pc-server/internal/proto"
)

// checkConnect xác định khách ngoài Internet vào Sunshine bằng đường nào:
//   - public: vào thẳng IP public (UPnP hoặc port forward đã mở port)
//   - tailscale: qua IP Tailscale của host
//   - none: chưa có đường nào
//
// Lưu ý: chỉ chính xác khi server chạy ngoài mạng nhà của host (VPS). Nếu server
// cùng mạng LAN, phép thử IP public phụ thuộc router có hỗ trợ NAT loopback hay không.
func checkConnect(agentID, remote string, h proto.HostStatus) {
	mode, addr := "none", ""
	detail := map[string]any{}
	port := h.Sunshine.Port
	if port == 0 {
		port = 47989
	}

	fwBlocked := h.Firewall.Checked && !h.Firewall.Open
	if fwBlocked {
		// Firewall chặn thì cả đường public lẫn Tailscale đều không vào được.
		detail["firewall"] = map[string]any{"open": false, "blocking": h.Firewall.Blocking, "port_block": h.Firewall.PortBlock, "error": h.Firewall.Error}
	}

	if h.Sunshine.Running {
		pub := publicIPFor(agentID, remote)
		detail["public_ip"] = pub
		if pub != "" {
			ok, why := tcpOpen(pub, port)
			detail["public_tcp_"+strconv.Itoa(port)] = why
			if ok {
				mode, addr = "public", pub
			}
		}
		if mode == "none" && h.Tailscale.IP != "" {
			mode, addr = "tailscale", h.Tailscale.IP
		}
	} else {
		detail["reason"] = "Sunshine chưa chạy"
	}

	dj, _ := json.Marshal(detail)
	_, _ = db.Exec(`UPDATE agents SET connect_mode=?, connect_addr=?, connect_checked=?, connect_detail=? WHERE agent_id=?`,
		mode, addr, time.Now().Unix(), string(dj), agentID)
	log.Printf("[%s] kết nối Moonlight: mode=%s addr=%s %s", agentID, mode, addr, dj)

	// Không vào trực tiếp được và chưa có Tailscale -> yêu cầu agent cài Tailscale (1 lần mỗi phiên kết nối).
	// Firewall Windows đang chặn thì cài Tailscale cũng vô ích, đợi agent mở firewall trước.
	if mode == "none" && h.Sunshine.Running && h.Tailscale.IP == "" && tsAuthKey != "" && !fwBlocked {
		connsMu.Lock()
		c := conns[agentID]
		connsMu.Unlock()
		if c != nil && !c.tsSent {
			c.tsSent = true
			data, _ := json.Marshal(proto.TailscaleSetup{AuthKey: tsAuthKey, LoginServer: tsLogin})
			if err := c.send(proto.Command{Type: proto.CmdTailscaleSetup, Data: data}); err == nil {
				log.Printf("[%s] UPnP không dùng được -> gửi lệnh cài Tailscale", agentID)
			}
		}
	}
}

// publicIPFor: ưu tiên IP mà server nhìn thấy (khi server ở Internet), nếu là IP nội bộ thì dùng IP từ STUN.
func publicIPFor(agentID, remote string) string {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	if ip := net.ParseIP(host); ip != nil && !ip.IsPrivate() && !ip.IsLoopback() && !isCGNAT(ip) {
		return ip.String()
	}
	var pub string
	_ = db.QueryRow(`SELECT public_ip FROM network_tests WHERE agent_id=? AND public_ip<>'' ORDER BY ts DESC LIMIT 1`, agentID).Scan(&pub)
	return pub
}

func isCGNAT(ip net.IP) bool {
	ip4 := ip.To4()
	return ip4 != nil && ip4[0] == 100 && ip4[1]&0xC0 == 64
}

func tcpOpen(ip string, port int) (bool, string) {
	c, err := net.DialTimeout("tcp", net.JoinHostPort(ip, strconv.Itoa(port)), 4*time.Second)
	if err != nil {
		return false, err.Error()
	}
	c.Close()
	return true, "open"
}
