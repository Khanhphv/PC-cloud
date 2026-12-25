package main

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

func runPilotExpiryTask(t *testing.T, script string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", pilotExpiryTask+script)
	cmd.Env = append(os.Environ(),
		`PC_GUARD_EXE=C:\Windows\System32\whoami.exe`,
		"PC_GUARD_END="+strconv.FormatInt(time.Now().Add(24*time.Hour).UnixMilli(), 10),
		"PC_TEST_TASK=pc-agent-test-"+strconv.Itoa(os.Getpid()))
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	return string(out)
}

// Trigger thức dậy từng thiếu kiểu cha MSFT_TaskTrigger nên mọi lượt giữ máy đều lỗi. New-ScheduledTask đòi
// cùng kiểu tham số với Register-ScheduledTask nhưng chỉ tạo object trong bộ nhớ, không đụng máy đang chạy test.
func TestPilotExpiryTriggersAreAccepted(t *testing.T) {
	out := runPilotExpiryTask(t, `
 $task=New-ScheduledTask -Trigger @($trigger,$resume) -Action $action -Settings $settings
 "triggers=$(@($task.Triggers).Count)"`)
	if !strings.Contains(out, "triggers=2") {
		t.Fatalf("output = %s", out)
	}
}

// Đăng ký thật để Windows kiểm luôn Subscription. Cần quyền admin và tạo task tạm nên chỉ chạy trên runner CI.
func TestPilotExpiryTaskRegisters(t *testing.T) {
	if os.Getenv("GITHUB_ACTIONS") != "true" {
		t.Skip("chỉ chạy trên GitHub Actions")
	}
	out := runPilotExpiryTask(t, `
 try {
     Register-ScheduledTask -TaskName $env:PC_TEST_TASK -Trigger @($trigger,$resume) -Action $action -Settings $settings -Force | Out-Null
     Export-ScheduledTask -TaskName $env:PC_TEST_TASK
 } finally {
     Unregister-ScheduledTask -TaskName $env:PC_TEST_TASK -Confirm:$false -ErrorAction SilentlyContinue
 }`)
	for _, want := range []string{"<TimeTrigger>", "<EventTrigger>", "Microsoft-Windows-Power-Troubleshooter"} {
		if !strings.Contains(out, want) {
			t.Errorf("task thiếu %s: %s", want, out)
		}
	}
}
