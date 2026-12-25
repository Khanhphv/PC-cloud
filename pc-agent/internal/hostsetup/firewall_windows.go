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
$tcpPorts = @($env:PCAGENT_TCP -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ })
$udpPorts = @($env:PCAGENT_UDP -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ })
# Dịch vụ Windows Firewall (MpsSvc) tắt -> Get-NetFirewallRule/-Profile trả rỗng thay vì lỗi,
# dễ hiểu nhầm "không có gì chặn". Kiểm tra riêng, báo rõ ra ngoài thay vì suy luận từ mảng rỗng.
$svc = Get-Service -Name MpsSvc -ErrorAction SilentlyContinue
$svcRunning = [bool]($svc -and $svc.Status -eq 'Running')
function Info($r) {
  $pf = $r | Get-NetFirewallPortFilter
  $af = $r | Get-NetFirewallApplicationFilter
  [pscustomobject]@{ id=[string]$r.Name; name=[string]$r.DisplayName; enabled=[string]$r.Enabled;
    action=[string]$r.Action; dir=[string]$r.Direction; proto=[string]$pf.Protocol;
    ports=(@($pf.LocalPort) -join ','); program=[string]$af.Program }
}
# $ports: chuỗi "47984,47989" hoặc "47984-48010" hoặc "Any". $want: port cần soát, theo đúng protocol của rule
# (rule không khai protocol cụ thể, vd "Any", thì áp dụng cho cả TCP lẫn UDP).
function PortsOverlap($proto, $ports, $want) {
  if (-not $ports -or $ports -eq 'Any') { return $want.Count -gt 0 }
  foreach ($seg in ($ports -split ',')) {
    $seg = $seg.Trim()
    if ($seg -match '^(\d+)-(\d+)$') {
      $lo = [int]$Matches[1]; $hi = [int]$Matches[2]
      foreach ($p in $want) { if ($p -ge $lo -and $p -le $hi) { return $true } }
    } elseif ($seg -match '^\d+$' -and ($want -contains [int]$seg)) { return $true }
  }
  return $false
}
$rules = @(); $allow = @(); $block = @(); $portblock = @(); $prof = ''
if ($svcRunning) {
  foreach ($r in @(Get-NetFirewallRule -Group 'pc-agent' -ErrorAction SilentlyContinue)) { $rules += Info $r }
  foreach ($af in @(Get-NetFirewallApplicationFilter | Where-Object { $_.Program -like '*sunshine.exe' })) {
    if ([Environment]::ExpandEnvironmentVariables($af.Program) -ine $exe) { continue }
    $r = $af | Get-NetFirewallRule
    if ($r.Name -eq 'PCCloud-Pilot-Recovery') { continue }
    if ([string]$r.Enabled -ne 'True' -or [string]$r.Direction -ne 'Inbound' -or $r.Group -eq 'pc-agent') { continue }
    $i = Info $r
    if ($i.action -eq 'Block') { $block += $i }
    elseif ($i.action -eq 'Allow' -and $i.ports -eq 'Any') { $allow += $i }
  }
  $blockIds = New-Object System.Collections.Generic.HashSet[string]
  foreach ($i in $block) { [void]$blockIds.Add($i.id) }
  # -PolicyStore ActiveStore: thấy cả rule do GPO/domain đẩy xuống (mặc định Get-NetFirewallRule
  # chỉ đọc PersistentStore cục bộ, bỏ sót đúng trường hợp "rule GPO" mà PortBlock nhắm tới).
  $activeProfiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Where-Object { [string]$_.Enabled -eq 'True' } | ForEach-Object { [string]$_.Name })
  foreach ($r in @(Get-NetFirewallRule -Direction Inbound -Action Block -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Where-Object { [string]$_.Enabled -eq 'True' -and $_.Group -ne 'pc-agent' -and -not $blockIds.Contains([string]$_.Name) })) {
    $i = Info $r
    # Chỉ tính rule áp dụng cho MỌI chương trình (Program=Any) — rule Block gắn riêng 1 chương
    # trình KHÁC sunshine.exe (vd 1 app khác) không chặn được Moonlight/Sunshine, dù trùng port.
    if ($i.program -and $i.program -ne 'Any') { continue }
    # Bỏ rule không phải TCP/UDP (ICMP...) — "Any" ở protocol nghĩa là áp dụng mọi protocol.
    if ($i.proto -and $i.proto -notin @('TCP', 'UDP', 'Any')) { continue }
    # Rule chỉ áp dụng cho profile hiện KHÔNG bật (vd rule riêng cho Public khi máy đang Private)
    # thì không ảnh hưởng thật.
    $ruleProfiles = @([string]$r.Profile -split ',' | ForEach-Object { $_.Trim() })
    if (($ruleProfiles -notcontains 'Any') -and -not ($ruleProfiles | Where-Object { $activeProfiles -contains $_ })) { continue }
    $want = switch ($i.proto) { 'TCP' { $tcpPorts }; 'UDP' { $udpPorts }; default { $tcpPorts + $udpPorts } }
    if (PortsOverlap $i.proto $i.ports $want) { $portblock += $i }
  }
  $prof = $activeProfiles -join ','
}
[pscustomobject]@{ service_running=$svcRunning; profiles=$prof; rules=$rules; app_allow=$allow; blocking=$block; port_block=$portblock } | ConvertTo-Json -Depth 4 -Compress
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

func fwRead(ctx context.Context, exe string, tcp, udp []int) (fwState, error) {
	var st fwState
	out, err := runPS(ctx, 90*time.Second, psFwRead,
		"PCAGENT_EXE="+exe, "PCAGENT_TCP="+joinInts(tcp), "PCAGENT_UDP="+joinInts(udp))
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

// fwEnable bật firewall cho cả ba profile, không đụng rule hay hành động mặc định của người dùng.
func fwEnable(ctx context.Context) error {
	_, err := runPS(ctx, 60*time.Second, `$ErrorActionPreference='Stop'; Set-NetFirewallProfile -Profile Domain,Private,Public -Enabled True`)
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
		return nil, PSError(err, stderr.String())
	}
	return []byte(stdout.String()), nil
}
