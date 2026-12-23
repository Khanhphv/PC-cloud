package main

import (
	"log"
	"os"
	"os/exec"
	"strings"
)

// ensureRestartTrigger bỏ qua khi chạy ngoài thư mục cài: ở đó task pc-agent (nếu có) không phải của bản này.
func ensureRestartTrigger(dir string) {
	if !isPilotInstallDir(dir) {
		return
	}
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", restartTriggerScript)
	hideChild(cmd)
	cmd.Env = append(os.Environ(), "PC_AGENT_TASK=pc-agent")
	out, err := cmd.CombinedOutput()
	if err != nil {
		log.Printf("chưa bật được tự chạy lại sau crash: %v: %s", err, strings.TrimSpace(string(out)))
	} else if len(strings.TrimSpace(string(out))) > 0 {
		log.Println("đã bật tự chạy lại sau crash cho task pc-agent")
	}
}
