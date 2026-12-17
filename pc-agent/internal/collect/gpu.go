package collect

import (
	"bytes"
	"context"
	"encoding/json"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"pc-agent/internal/proto"
)

// ---------- NVIDIA qua nvidia-smi (có sẵn khi cài driver NVIDIA) ----------

type nvRow struct {
	Index       int
	Name        string
	Driver      string
	MemTotalMB  uint64
	MemUsedMB   uint64
	UtilPct     float64
	TempC       float64
	EncSessions int
}

var nvidiaSMIPaths = []string{
	"nvidia-smi",
	`C:\Windows\System32\nvidia-smi.exe`,
	`C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe`,
}

func findNvidiaSMI() string {
	for _, p := range nvidiaSMIPaths {
		if path, err := exec.LookPath(p); err == nil {
			return path
		}
	}
	return ""
}

func nvidiaSMI() ([]nvRow, error) {
	bin := findNvidiaSMI()
	if bin == "" {
		return nil, exec.ErrNotFound
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin,
		"--query-gpu=index,name,driver_version,memory.total,memory.used,utilization.gpu,temperature.gpu,encoder.stats.sessionCount",
		"--format=csv,noheader,nounits")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	var rows []nvRow
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		f := strings.Split(line, ",")
		if len(f) < 8 {
			continue
		}
		for i := range f {
			f[i] = strings.TrimSpace(f[i])
		}
		rows = append(rows, nvRow{
			Index:       atoi(f[0]),
			Name:        f[1],
			Driver:      f[2],
			MemTotalMB:  uint64(atof(f[3])),
			MemUsedMB:   uint64(atof(f[4])),
			UtilPct:     atof(f[5]),
			TempC:       atof(f[6]),
			EncSessions: atoi(f[7]),
		})
	}
	return rows, nil
}

// ---------- Mọi GPU qua WMI (Win32_VideoController) ----------

type wmiVideo struct {
	Name                        string `json:"Name"`
	AdapterRAM                  *int64 `json:"AdapterRAM"`
	DriverVersion               string `json:"DriverVersion"`
	CurrentHorizontalResolution *int   `json:"CurrentHorizontalResolution"`
	CurrentVerticalResolution   *int   `json:"CurrentVerticalResolution"`
	CurrentRefreshRate          *int   `json:"CurrentRefreshRate"`
}

func wmiVideoControllers() []wmiVideo {
	if runtime.GOOS != "windows" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "powershell", "-NoProfile", "-NonInteractive", "-Command",
		"Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion,"+
			"CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate | ConvertTo-Json -Compress")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	out = bytes.TrimSpace(out)
	if len(out) == 0 {
		return nil
	}
	var list []wmiVideo
	if out[0] == '[' {
		_ = json.Unmarshal(out, &list)
	} else {
		var one wmiVideo
		if json.Unmarshal(out, &one) == nil {
			list = append(list, one)
		}
	}
	return list
}

// GPUsAndDisplays thu thập thông tin GPU + màn hình (gọi 1 lần lúc khởi động).
func GPUsAndDisplays() ([]proto.GPUInfo, []proto.DisplayInfo) {
	gpus, displays := platformGPUs() // macOS: system_profiler

	nv, nvErr := nvidiaSMI()
	for _, r := range nv {
		gpus = append(gpus, proto.GPUInfo{
			Index: r.Index, Name: r.Name, Vendor: "NVIDIA", DriverVersion: r.Driver,
			VRAMMB: r.MemTotalMB, Encoder: "NVENC", Source: "nvidia-smi",
		})
	}

	idx := len(gpus)
	for _, v := range wmiVideoControllers() {
		vendor := vendorOf(v.Name)
		if v.CurrentHorizontalResolution != nil && *v.CurrentHorizontalResolution > 0 {
			d := proto.DisplayInfo{Adapter: v.Name, Width: *v.CurrentHorizontalResolution}
			if v.CurrentVerticalResolution != nil {
				d.Height = *v.CurrentVerticalResolution
			}
			if v.CurrentRefreshRate != nil {
				d.RefreshHz = *v.CurrentRefreshRate
			}
			displays = append(displays, d)
		}
		// NVIDIA đã có số liệu chính xác từ nvidia-smi thì bỏ qua bản WMI
		if vendor == "NVIDIA" && nvErr == nil && len(nv) > 0 {
			continue
		}
		g := proto.GPUInfo{
			Index: idx, Name: v.Name, Vendor: vendor, DriverVersion: v.DriverVersion,
			Encoder: encoderOf(vendor), Source: "wmi",
		}
		// Lưu ý: AdapterRAM của WMI là uint32 nên tối đa ~4GB, chỉ để tham khảo
		if v.AdapterRAM != nil && *v.AdapterRAM > 0 {
			g.VRAMMB = uint64(*v.AdapterRAM) / 1024 / 1024
		}
		gpus = append(gpus, g)
		idx++
	}
	return gpus, displays
}

// GPUMetrics: số liệu realtime (hiện chỉ hỗ trợ NVIDIA).
func GPUMetrics() []proto.GPUMetric {
	rows, err := nvidiaSMI()
	if err != nil {
		return nil
	}
	out := make([]proto.GPUMetric, 0, len(rows))
	for _, r := range rows {
		out = append(out, proto.GPUMetric{
			Index: r.Index, UtilPct: r.UtilPct, TempC: r.TempC,
			VRAMUsedMB: r.MemUsedMB, EncSessions: r.EncSessions,
		})
	}
	return out
}

func vendorOf(name string) string {
	n := strings.ToLower(name)
	switch {
	case strings.Contains(n, "nvidia") || strings.Contains(n, "geforce") || strings.Contains(n, "quadro") || strings.Contains(n, "rtx"):
		return "NVIDIA"
	case strings.Contains(n, "amd") || strings.Contains(n, "radeon"):
		return "AMD"
	case strings.Contains(n, "intel"):
		return "Intel"
	case strings.Contains(n, "basic") || strings.Contains(n, "virtual") || strings.Contains(n, "parsec") ||
		strings.Contains(n, "remote") || strings.Contains(n, "idd"):
		return "Virtual"
	}
	return "Unknown"
}

func encoderOf(vendor string) string {
	switch vendor {
	case "NVIDIA":
		return "NVENC"
	case "AMD":
		return "AMF"
	case "Intel":
		return "QuickSync"
	}
	return "none"
}

func atoi(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		return 0
	}
	return n
}

func atof(s string) float64 {
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return 0 // "[N/A]" hoặc "[Not Supported]"
	}
	return f
}
