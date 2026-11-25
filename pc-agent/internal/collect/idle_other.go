//go:build !windows && !darwin

package collect

import (
	"os/exec"

	"pc-agent/internal/proto"
)

// IdleSeconds chưa hỗ trợ trên hệ điều hành này.
func IdleSeconds() int64 { return -1 }

func hideWindow(cmd *exec.Cmd) {}

func platformGPUs() ([]proto.GPUInfo, []proto.DisplayInfo) { return nil, nil }
