# Chạy thật uninstall.ps1 -Quiet trên runner Windows: dựng một bản cài giả (task, tiến trình đang giữ file,
# rule firewall, mục Settings > Apps) rồi kiểm nó dọn sạch và không đụng thứ khác.
# CHỈ chạy trên CI: script gỡ dùng đường dẫn và tên task thật, chạy ở máy dev là gỡ agent thật.
$ErrorActionPreference = 'Stop'
if (!$env:CI) { throw 'Chỉ chạy trên CI: test này gỡ PC Cloud Agent thật nếu máy có cài.' }
$dir = Join-Path $env:ProgramFiles 'PC Cloud Agent'
$entry = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PCCloudAgent'
if (Test-Path -LiteralPath $dir) { throw "$dir đã tồn tại" }
$shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$tasks = 'pc-agent', 'pc-cloud-tray', 'pc-agent-pilot-arming', 'pc-agent-pilot-committing'
function Assert([bool]$ok, [string]$what) { if (!$ok) { throw "SAI: $what`n$script:out" }; Write-Host "ok  $what" }
function Invoke-Uninstall {
    $script:out = (& $shell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir 'uninstall.ps1') -Quiet 2>&1 | Out-String)
    $LASTEXITCODE
}
function Set-Guard([string]$phase, [int]$minutes) {
    $until = [DateTimeOffset]::UtcNow.AddMinutes($minutes).ToUnixTimeMilliseconds()
    [IO.File]::WriteAllText((Join-Path $dir 'pilot-guard.json'), "{`"attempt`":`"$('a' * 32)`",`"phase`":`"$phase`",`"until`":$until}")
}
$process = $null
try {
    New-Item -ItemType Directory -Path (Join-Path $dir 'pilot-private') -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $dir 'pilot-private\agent-token'), 'x')
    Copy-Item (Join-Path $PSScriptRoot '../../pc-agent/scripts/uninstall.ps1') $dir
    # ping.exe đổi tên làm agent: tiến trình đang chạy khóa file exe như agent thật.
    Copy-Item (Join-Path $env:SystemRoot 'System32\PING.EXE') (Join-Path $dir 'pc-agent.exe')
    $process = Start-Process (Join-Path $dir 'pc-agent.exe') -ArgumentList '-n 600 127.0.0.1' -WindowStyle Hidden -PassThru
    $action = New-ScheduledTaskAction -Execute $env:ComSpec -Argument '/c exit 0'
    foreach ($name in $tasks + 'khong-lien-quan') { Register-ScheduledTask -TaskName $name -Action $action -User 'SYSTEM' -Force | Out-Null }
    New-NetFirewallRule -DisplayName 'pc-agent: Sunshine TCP' -Group 'pc-agent' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 47989 | Out-Null
    New-NetFirewallRule -Name 'PCCloud-Pilot-Recovery' -DisplayName 'PCCloud-Pilot-Recovery' -Direction Inbound -Action Block -Program 'C:\x\sunshine.exe' | Out-Null
    New-NetFirewallRule -Name 'khong-lien-quan' -DisplayName 'khong-lien-quan' -Direction Inbound -Action Block -Program 'C:\x\khac.exe' | Out-Null
    New-Item -Path $entry -Force | Out-Null

    Set-Guard 'committing' 30
    Assert ((Invoke-Uninstall) -eq 2) 'đang có phiên thuê: từ chối gỡ'
    Assert (!$process.HasExited -and (Get-ScheduledTask -TaskName 'pc-agent') -and (Test-Path -LiteralPath $entry)) 'từ chối thì chưa đụng gì'

    Set-Guard 'committing' -1
    Assert ((Invoke-Uninstall) -eq 0) 'phiên đã hết hạn: gỡ được'
    Assert ($process.WaitForExit(5000)) 'dừng agent đang chạy'
    Assert (!(Get-ScheduledTask -TaskName $tasks -ErrorAction SilentlyContinue)) 'gỡ hết task của agent'
    Assert (!(Get-NetFirewallRule -Group 'pc-agent' -ErrorAction SilentlyContinue)) 'gỡ rule cho phép'
    Assert (!(Get-NetFirewallRule -Name 'PCCloud-Pilot-Recovery' -ErrorAction SilentlyContinue)) 'gỡ rule chặn Sunshine'
    Assert (!(Test-Path -LiteralPath $dir) -and !(Test-Path -LiteralPath $entry)) 'xóa thư mục cài và mục Settings > Apps'
    Assert ([bool](Get-ScheduledTask -TaskName 'khong-lien-quan') -and [bool](Get-NetFirewallRule -Name 'khong-lien-quan')) 'giữ nguyên task và rule khác'
} finally {
    if ($process -and !$process.HasExited) { $process.Kill() }
    Unregister-ScheduledTask -TaskName ($tasks + 'khong-lien-quan') -Confirm:$false -ErrorAction SilentlyContinue
    Get-NetFirewallRule -Name 'PCCloud-Pilot-Recovery', 'khong-lien-quan' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Get-NetFirewallRule -Group 'pc-agent' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Remove-Item -LiteralPath $dir, $entry -Recurse -Force -ErrorAction SilentlyContinue
}
# Ca đầu cố ý thoát mã 2; GitHub Actions lấy $LASTEXITCODE làm kết quả của bước.
exit 0
