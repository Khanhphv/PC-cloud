//go:build darwin

package collect

import (
	"context"
	"encoding/json"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"pc-agent/internal/proto"
)

var hidIdleRe = regexp.MustCompile(`"HIDIdleTime"\s*=\s*(\d+)`)

// IdleSeconds trên macOS: đọc HIDIdleTime (nano giây) từ IOHIDSystem.
func IdleSeconds() int64 {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ioreg", "-c", "IOHIDSystem", "-d", "4").Output()
	if err != nil {
		return -1
	}
	m := hidIdleRe.FindSubmatch(out)
	if m == nil {
		return -1
	}
	ns, err := strconv.ParseInt(string(m[1]), 10, 64)
	if err != nil {
		return -1
	}
	return ns / 1e9
}

func hideWindow(cmd *exec.Cmd) {}

var resRe = regexp.MustCompile(`(\d+)\s*x\s*(\d+)(?:.*?@\s*([\d.]+)\s*Hz)?`)

// platformGPUs đọc GPU và màn hình qua system_profiler.
func platformGPUs() ([]proto.GPUInfo, []proto.DisplayInfo) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "system_profiler", "SPDisplaysDataType", "-json").Output()
	if err != nil {
		return nil, nil
	}
	var data struct {
		Items []map[string]any `json:"SPDisplaysDataType"`
	}
	if json.Unmarshal(out, &data) != nil {
		return nil, nil
	}
	var gpus []proto.GPUInfo
	var displays []proto.DisplayInfo
	for i, it := range data.Items {
		name := str(it["sppci_model"])
		if name == "" {
			name = str(it["_name"])
		}
		vendor := "Apple"
		v := strings.ToLower(str(it["spdisplays_vendor"]) + " " + name)
		switch {
		case strings.Contains(v, "amd") || strings.Contains(v, "radeon"):
			vendor = "AMD"
		case strings.Contains(v, "intel"):
			vendor = "Intel"
		case strings.Contains(v, "nvidia"):
			vendor = "NVIDIA"
		}
		g := proto.GPUInfo{Index: i, Name: name, Vendor: vendor, Encoder: "VideoToolbox", Source: "system_profiler"}
		if cores := str(it["sppci_cores"]); cores != "" {
			g.DriverVersion = cores + " cores"
		}
		if vram := str(it["spdisplays_vram"]); vram != "" { // vd "8 GB" hoặc "1536 MB"
			g.VRAMMB = parseSizeMB(vram)
		}
		gpus = append(gpus, g)

		if ds, ok := it["spdisplays_ndrvs"].([]any); ok {
			for _, d := range ds {
				dm, _ := d.(map[string]any)
				res := str(dm["_spdisplays_resolution"])
				if res == "" {
					res = str(dm["_spdisplays_pixels"])
				}
				if m := resRe.FindStringSubmatch(res); m != nil {
					di := proto.DisplayInfo{Adapter: name + " / " + str(dm["_name"])}
					di.Width, _ = strconv.Atoi(m[1])
					di.Height, _ = strconv.Atoi(m[2])
					if m[3] != "" {
						hz, _ := strconv.ParseFloat(m[3], 64)
						di.RefreshHz = int(hz + 0.5)
					}
					displays = append(displays, di)
				}
			}
		}
	}
	return gpus, displays
}

func str(v any) string {
	s, _ := v.(string)
	return strings.TrimSpace(s)
}

func parseSizeMB(s string) uint64 {
	f := strings.Fields(s)
	if len(f) < 2 {
		return 0
	}
	n, err := strconv.ParseFloat(f[0], 64)
	if err != nil {
		return 0
	}
	if strings.HasPrefix(strings.ToUpper(f[1]), "G") {
		n *= 1024
	}
	return uint64(n)
}
