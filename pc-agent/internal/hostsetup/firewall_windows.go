//go:build windows

package hostsetup

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
	"unicode/utf16"
)

// Đọc trạng thái. Không cần quyền admin. Đường dẫn sunshine.exe truyền qua biến môi trường
// (PCAGENT_EXE) để khỏi phải escape chuỗi trong script.
const psFwRead = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$exe = $env:PCAGENT_EXE
function Info($r) {
  $pf = $r | Get-NetFirewallPortFilter
  $af = $r | Get-NetFirewallApplicationFilter
  [pscustomobject]@{ id=[string]$r.Name; name=[string]$r.DisplayName; enabled=[string]$r.Enabled;
    action=[string]$r.Action; dir=[string]$r.Direction; proto=[string]$pf.Protocol;
    ports=(@($pf.LocalPort) -join ','); program=[string]$af.Program }
}
$rules = @(); $allow = @(); $block = @()
foreach ($r in @(Get-NetFirewallRule -Group 'pc-agent' -ErrorAction SilentlyContinue)) { $rules += Info $r }
foreach ($af in @(Get-NetFirewallApplicationFilter | Where-Object { $_.Program -like '*sunshine.exe' })) {
  if ([Environment]::ExpandEnvironmentVariables($af.Program) -ine $exe) { continue }
  $r = $af | Get-NetFirewallRule
  if ([string]$r.Enabled -ne 'True' -or [string]$r.Direction -ne 'Inbound' -or $r.Group -eq 'pc-agent') { continue }
  $i = Info $r
  if ($i.action -eq 'Block') { $block += $i }
  elseif ($i.action -eq 'Allow' -and $i.ports -eq 'Any') { $allow += $i }
}
$prof = @(Get-NetFirewallProfile | Where-Object { [string]$_.Enabled -eq 'True' } | ForEach-Object { [string]$_.Name }) -join ','
[pscustomobject]@{ profiles=$prof; rules=$rules; app_allow=$allow; blocking=$block } | ConvertTo-Json -Depth 4 -Compress
`

// Xóa group pc-agent rồi tạo lại 2 rule. Mô tả để tiếng Anh/ASCII cho khỏi lỗi encoding.
const psFwApply = `
$ErrorActionPreference = 'Stop'
$exe = $env:PCAGENT_EXE
Get-NetFirewallRule -Group 'pc-agent' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
$desc = 'Created by pc-agent: lets Moonlight reach Sunshine streaming ports. Web UI port is NOT opened.'
New-NetFirewallRule -DisplayName 'pc-agent: Sunshine TCP' -Group 'pc-agent' -Description $desc -Direction Inbound -Action Allow -Profile Any -Protocol TCP -LocalPort ($env:PCAGENT_TCP -split ',') -Program $exe | Out-Null
New-NetFirewallRule -DisplayName 'pc-agent: Sunshine UDP' -Group 'pc-agent' -Description $desc -Direction Inbound -Action Allow -Profile Any -Protocol UDP -LocalPort ($env:PCAGENT_UDP -split ',') -Program $exe | Out-Null
`

// Tắt (không xóa) các rule theo Name; danh sách ngăn cách bằng '|'.
const psFwDisable = `
$ErrorActionPreference = 'Stop'
foreach ($id in ($env:PCAGENT_IDS -split '\|')) { if ($id) { Disable-NetFirewallRule -Name $id } }
`

func fwRead(ctx context.Context, exe string) (fwState, error) {
	var st fwState
	out, err := runPS(ctx, 90*time.Second, psFwRead, "PCAGENT_EXE="+exe)
	if err != nil {
		return st, err
	}
	if err := json.Unmarshal(out, &st); err != nil {
		return st, fmt.Errorf("parse JSON: %v: %.200s", err, out)
	}
	return st, nil
}

func fwApply(ctx context.Context, exe string, tcp, udp []int) error {
	_, err := runPS(ctx, 60*time.Second, psFwApply,
		"PCAGENT_EXE="+exe, "PCAGENT_TCP="+joinInts(tcp), "PCAGENT_UDP="+joinInts(udp))
	return err
}

func fwDisable(ctx context.Context, ids []string) error {
	_, err := runPS(ctx, 60*time.Second, psFwDisable, "PCAGENT_IDS="+strings.Join(ids, "|"))
	return err
}

// runPS chạy script PowerShell qua -EncodedCommand (UTF-16LE base64) để không phải lo escape.
func runPS(ctx context.Context, timeout time.Duration, script string, env ...string) ([]byte, error) {
	u := utf16.Encode([]rune(script))
	b := make([]byte, len(u)*2)
	for i, c := range u {
		b[2*i], b[2*i+1] = byte(c), byte(c>>8)
	}
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(cctx, "powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
		"-EncodedCommand", base64.StdEncoding.EncodeToString(b))
	cmd.Env = append(os.Environ(), env...)
	hideWindow(cmd)
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if len(msg) > 300 {
			msg = msg[:300] + "..."
		}
		return nil, fmt.Errorf("%v: %s", err, msg)
	}
	return []byte(stdout.String()), nil
}
