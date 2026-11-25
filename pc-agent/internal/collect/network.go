package collect

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"github.com/pion/stun/v3"
	"github.com/showwin/speedtest-go/speedtest"

	"pc-agent/internal/proto"
)

// STUNResult mô tả cách router/NAT của tiệm ánh xạ cổng UDP.
//
// NATMapping:
//   - "no-nat"               : máy có IP public trực tiếp
//   - "endpoint-independent" : cùng IP:port với mọi server (cone NAT) -> P2P dễ
//   - "endpoint-dependent"   : cùng IP nhưng port đổi theo server (symmetric) -> P2P khó, thường cần TURN
//   - "multiple-ip"          : mỗi server thấy 1 IP khác nhau (CGNAT/load balance) -> P2P khó
//   - "single-server"        : chỉ 1 STUN server trả lời, chưa kết luận được
//   - "udp-blocked"          : không STUN server nào trả lời -> UDP có thể bị chặn
type STUNResult struct {
	PublicIP    string
	Mapping     string
	MappedAddrs []string
	PortKept    bool
}

func STUNProbe(servers []string, timeout time.Duration) (STUNResult, error) {
	var res STUNResult
	conn, err := net.ListenUDP("udp4", nil)
	if err != nil {
		return res, err
	}
	defer conn.Close()
	localPort := conn.LocalAddr().(*net.UDPAddr).Port

	var mapped []*net.UDPAddr
	var errs []string
	for _, s := range servers {
		a, err := stunQuery(conn, s, timeout)
		if err != nil {
			errs = append(errs, s+": "+err.Error())
			continue
		}
		mapped = append(mapped, a)
		res.MappedAddrs = append(res.MappedAddrs, s+" -> "+a.String())
	}

	switch len(mapped) {
	case 0:
		res.Mapping = "udp-blocked"
		return res, errors.New(strings.Join(errs, "; "))
	case 1:
		res.Mapping = "single-server"
	default:
		sameIP, samePort := true, true
		for _, a := range mapped[1:] {
			if !a.IP.Equal(mapped[0].IP) {
				sameIP = false
			}
			if a.Port != mapped[0].Port {
				samePort = false
			}
		}
		switch {
		case !sameIP:
			res.Mapping = "multiple-ip"
		case samePort:
			res.Mapping = "endpoint-independent"
		default:
			res.Mapping = "endpoint-dependent"
		}
	}
	res.PublicIP = mapped[0].IP.String()
	res.PortKept = mapped[0].Port == localPort
	if isLocalIP(mapped[0].IP) {
		res.Mapping = "no-nat"
	}
	var err2 error
	if len(errs) > 0 {
		err2 = errors.New(strings.Join(errs, "; "))
	}
	return res, err2
}

func stunQuery(conn *net.UDPConn, server string, timeout time.Duration) (*net.UDPAddr, error) {
	raddr, err := net.ResolveUDPAddr("udp4", server)
	if err != nil {
		return nil, err
	}
	req := stun.MustBuild(stun.TransactionID, stun.BindingRequest)
	buf := make([]byte, 1500)
	for attempt := 0; attempt < 3; attempt++ {
		if _, err := conn.WriteToUDP(req.Raw, raddr); err != nil {
			return nil, err
		}
		_ = conn.SetReadDeadline(time.Now().Add(timeout))
		for {
			n, from, err := conn.ReadFromUDP(buf)
			if err != nil {
				break // timeout -> thử lại
			}
			if !from.IP.Equal(raddr.IP) {
				continue
			}
			m := &stun.Message{Raw: append([]byte(nil), buf[:n]...)}
			if m.Decode() != nil || m.TransactionID != req.TransactionID {
				continue
			}
			var xor stun.XORMappedAddress
			if xor.GetFrom(m) == nil {
				return &net.UDPAddr{IP: xor.IP, Port: xor.Port}, nil
			}
			var ma stun.MappedAddress
			if ma.GetFrom(m) == nil {
				return &net.UDPAddr{IP: ma.IP, Port: ma.Port}, nil
			}
			return nil, errors.New("không có mapped address")
		}
	}
	return nil, errors.New("timeout")
}

func isLocalIP(ip net.IP) bool {
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		if ipn, ok := a.(*net.IPNet); ok && ipn.IP.Equal(ip) {
			return true
		}
	}
	return false
}

// SpeedtestResult: kết quả đo tốc độ qua speedtest.net (server gần nhất).
type SpeedtestResult struct {
	ISP, PublicIP, Host                string
	DownMbps, UpMbps, PingMs, JitterMs float64
}

func Speedtest(ctx context.Context) (SpeedtestResult, error) {
	var r SpeedtestResult
	c := speedtest.New()
	if u, err := c.FetchUserInfo(); err == nil {
		r.ISP, r.PublicIP = u.Isp, u.IP
	}
	servers, err := c.FetchServerListContext(ctx)
	if err != nil {
		return r, fmt.Errorf("lấy danh sách server: %w", err)
	}
	targets, err := servers.FindServer(nil)
	if err != nil || len(targets) == 0 {
		return r, fmt.Errorf("không tìm được server: %v", err)
	}
	s := targets[0]
	r.Host = s.Name + " (" + s.Sponsor + ")"
	if err := s.PingTestContext(ctx, nil); err != nil {
		return r, fmt.Errorf("ping: %w", err)
	}
	if err := s.DownloadTestContext(ctx); err != nil {
		return r, fmt.Errorf("download: %w", err)
	}
	if err := s.UploadTestContext(ctx); err != nil {
		return r, fmt.Errorf("upload: %w", err)
	}
	r.DownMbps = round1(s.DLSpeed.Mbps())
	r.UpMbps = round1(s.ULSpeed.Mbps())
	r.PingMs = round1(float64(s.Latency.Microseconds()) / 1000)
	r.JitterMs = round1(float64(s.Jitter.Microseconds()) / 1000)
	s.Context.Reset()
	return r, nil
}

// RunNetworkTest chạy STUN rồi speedtest (nếu bật).
func RunNetworkTest(ctx context.Context, trigger string, stunServers []string, doSpeedtest bool) proto.NetworkTest {
	start := time.Now()
	nt := proto.NetworkTest{Trigger: trigger, LocalIPs: LocalIPs()}

	sr, err := STUNProbe(stunServers, 2*time.Second)
	nt.PublicIP, nt.NATMapping, nt.MappedAddrs, nt.PortKept = sr.PublicIP, sr.Mapping, sr.MappedAddrs, sr.PortKept
	if err != nil {
		nt.STUNError = err.Error()
	}

	if doSpeedtest {
		sctx, cancel := context.WithTimeout(ctx, 90*time.Second)
		st, err := Speedtest(sctx)
		cancel()
		nt.ISP, nt.SpeedtestHost = st.ISP, st.Host
		nt.DownMbps, nt.UpMbps, nt.PingMs, nt.JitterMs = st.DownMbps, st.UpMbps, st.PingMs, st.JitterMs
		if nt.PublicIP == "" {
			nt.PublicIP = st.PublicIP
		}
		if err != nil {
			nt.SpeedtestError = err.Error()
		}
	}
	nt.DurationSec = round1(time.Since(start).Seconds())
	return nt
}
