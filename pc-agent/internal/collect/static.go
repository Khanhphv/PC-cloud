package collect

import (
	"net"
	"runtime"
	"strings"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/mem"

	"pc-agent/internal/proto"
)

// Machine thu thập thông tin cố định của máy.
func Machine() proto.MachineInfo {
	m := proto.MachineInfo{OS: runtime.GOOS, Arch: runtime.GOARCH}

	if h, err := host.Info(); err == nil {
		m.Hostname = h.Hostname
		m.Platform = h.Platform
		m.PlatformVersion = h.PlatformVersion
		m.BootTime = h.BootTime
	}
	if infos, err := cpu.Info(); err == nil && len(infos) > 0 {
		m.CPUModel = strings.TrimSpace(infos[0].ModelName)
	}
	if n, err := cpu.Counts(false); err == nil {
		m.CPUCores = n
	}
	if n, err := cpu.Counts(true); err == nil {
		m.CPUThreads = n
	}
	if v, err := mem.VirtualMemory(); err == nil {
		m.RAMTotalMB = v.Total / 1024 / 1024
	}
	if parts, err := disk.Partitions(false); err == nil {
		for _, p := range parts {
			u, err := disk.Usage(p.Mountpoint)
			if err != nil || u.Total == 0 {
				continue
			}
			m.Disks = append(m.Disks, proto.DiskInfo{
				Mount:   p.Mountpoint,
				TotalGB: round1(float64(u.Total) / 1e9),
				FreeGB:  round1(float64(u.Free) / 1e9),
			})
		}
	}
	return m
}

// LocalIPs trả về các địa chỉ IPv4 LAN đang hoạt động.
func LocalIPs() []string {
	var out []string
	ifaces, err := net.Interfaces()
	if err != nil {
		return out
	}
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipn, ok := a.(*net.IPNet)
			if !ok || ipn.IP.To4() == nil || ipn.IP.IsLinkLocalUnicast() {
				continue
			}
			out = append(out, ifc.Name+"="+ipn.IP.String())
		}
	}
	return out
}

func round1(f float64) float64 { return float64(int64(f*10+0.5)) / 10 }
