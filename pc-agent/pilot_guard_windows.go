//go:build windows

package main

import (
	"context"
	"fmt"
	"golang.org/x/sys/windows"
	"os"
	"os/exec"
	"pc-agent/internal/hostsetup"
	"runtime"
	"strconv"
	"strings"
	"time"
)

func withPilotLock(fn func() error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	name, _ := windows.UTF16PtrFromString(`Global\PCCloudPilotLease`)
	mutex, err := windows.CreateMutex(nil, false, name)
	if err != nil && err != windows.ERROR_ALREADY_EXISTS {
		return err
	}
	defer windows.CloseHandle(mutex)
	status, err := windows.WaitForSingleObject(mutex, 30000)
	if err != nil {
		return err
	}
	if status != 0 && status != 0x80 {
		return fmt.Errorf("lease lock status %d", status)
	}
	defer windows.ReleaseMutex(mutex)
	return fn()
}
func schedulePilotExpiry(ctx context.Context, g pilotGuard) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	// Use the installed agent task's existing principal. Both deadline tasks can run independently of pc-agent.
	script := `$ErrorActionPreference='Stop'
 $base=Get-ScheduledTask -TaskName 'pc-agent'
 $action=New-ScheduledTaskAction -Execute $env:PC_GUARD_EXE -Argument '-pilot-expire'
 $when=[DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:PC_GUARD_END).LocalDateTime
 $trigger=New-ScheduledTaskTrigger -Once -At $when
 $resume = New-CimInstance -ClientOnly -Namespace Root/Microsoft/Windows/TaskScheduler -ClassName MSFT_TaskEventTrigger -Property @{
     Enabled=$true
     Subscription='<QueryList><Query Id="0" Path="System"><Select Path="System">*[System[(Provider[@Name="Microsoft-Windows-Power-Troubleshooter"] and EventID=1) or (Provider[@Name="Microsoft-Windows-Kernel-Power"] and EventID=507)]]</Select></Query></QueryList>'
 }
 $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
 Register-ScheduledTask -TaskName ('pc-agent-pilot-'+$env:PC_GUARD_SLOT) -Principal $base.Principal -Trigger @($trigger,$resume) -Action $action -Settings $settings -Force | Out-Null`
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	hideChild(cmd)
	cmd.Env = append(os.Environ(), "PC_GUARD_EXE="+exe, "PC_GUARD_END="+strconv.FormatInt(g.Until, 10), "PC_GUARD_SLOT="+g.Phase)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return hostsetup.PSError(err, stderr.String())
	}
	return nil
}
