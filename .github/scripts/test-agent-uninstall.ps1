# Chạy thật uninstall.ps1 -Quiet trên runner Windows: dựng một bản cài giả (task, tiến trình đang giữ file,
# rule firewall, mục Settings > Apps) rồi kiểm nó dọn sạch và không đụng thứ khác.
# CHỈ chạy trên CI: script gỡ dùng đường dẫn và tên task thật, chạy ở máy dev là gỡ agent thật.
$ErrorActionPreference = 'Stop'
if (!$env:CI) { throw 'Chỉ chạy trên CI: test này gỡ PC Cloud Agent thật nếu máy có cài.' }
$dir = Join-Path $env:ProgramFiles 'PC Cloud Agent'
$entry = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PCCloudAgent'
if (Test-Path -LiteralPath $dir) { throw "$dir đã tồn tại" }
$shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
# Khóa của phần mềm khác ghi DWORD sai kích thước: Get-ItemProperty ném lỗi khi đọc.
$broken = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{00000000-0000-0000-0000-00000000dead}'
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
function Get-Child { Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id) AND Name='PING.EXE'" }
$process = $null
$holder = $null
$child = $null
try {
    New-Item -ItemType Directory -Path (Join-Path $dir 'pilot-private') -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $dir 'pilot-private\agent-token'), 'x')
    Copy-Item (Join-Path $PSScriptRoot '../../pc-agent/scripts/uninstall.ps1') $dir
    # Agent giả: khóa file exe và có một lệnh con đứng trong thư mục cài, như agent thật.
    Add-Type -OutputType ConsoleApplication -OutputAssembly (Join-Path $dir 'pc-agent.exe') -TypeDefinition @'
class FakeAgent {
    static void Main() {
        var info = new System.Diagnostics.ProcessStartInfo("ping.exe", "-n 600 127.0.0.1") { UseShellExecute = false };
        System.Diagnostics.Process.Start(info);
        System.Threading.Thread.Sleep(600000);
    }
}
'@
    $process = Start-Process (Join-Path $dir 'pc-agent.exe') -WorkingDirectory $dir -WindowStyle Hidden -PassThru
    for ($i = 0; $i -lt 40 -and !(Get-Child); $i++) { Start-Sleep -Milliseconds 250 }
    $child = Get-Child
    Assert ([bool]$child) 'agent giả có lệnh con'
    # Cửa sổ của chủ máy đang mở trong thư mục cài: Windows không cho xóa thư mục, gỡ vẫn phải xong.
    $holder = Start-Process (Join-Path $env:SystemRoot 'System32\PING.EXE') -ArgumentList '-n 600 127.0.0.1' -WorkingDirectory $dir -WindowStyle Hidden -PassThru
    $action = New-ScheduledTaskAction -Execute $env:ComSpec -Argument '/c exit 0'
    foreach ($name in $tasks + 'khong-lien-quan') { Register-ScheduledTask -TaskName $name -Action $action -User 'SYSTEM' -Force | Out-Null }
    New-NetFirewallRule -DisplayName 'pc-agent: Sunshine TCP' -Group 'pc-agent' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 47989 | Out-Null
    New-NetFirewallRule -Name 'PCCloud-Pilot-Recovery' -DisplayName 'PCCloud-Pilot-Recovery' -Direction Inbound -Action Block -Program 'C:\x\sunshine.exe' | Out-Null
    New-NetFirewallRule -Name 'khong-lien-quan' -DisplayName 'khong-lien-quan' -Direction Inbound -Action Block -Program 'C:\x\khac.exe' | Out-Null
    New-Item -Path $entry -Force | Out-Null
    $reg = Join-Path $env:TEMP 'pc-cloud-broken.reg'
    [IO.File]::WriteAllText($reg, "Windows Registry Editor Version 5.00`r`n`r`n[$($broken -replace '^HKLM:', 'HKEY_LOCAL_MACHINE')]`r`n`"EstimatedSize`"=hex(4):01,00,00,00,00,00,00,00`r`n", [Text.Encoding]::Unicode)
    $import = Start-Process reg.exe -ArgumentList "import `"$reg`"" -Wait -PassThru -WindowStyle Hidden
    Assert ($import.ExitCode -eq 0 -and (Test-Path -LiteralPath $broken)) 'tạo được khóa registry hỏng'

    Set-Guard 'committing' 30
    Assert ((Invoke-Uninstall) -eq 2) 'đang có phiên thuê: từ chối gỡ'
    Assert (!$process.HasExited -and (Get-ScheduledTask -TaskName 'pc-agent') -and (Test-Path -LiteralPath $entry)) 'từ chối thì chưa đụng gì'

    Set-Guard 'committing' -1
    Assert ((Invoke-Uninstall) -eq 0) 'phiên đã hết hạn: gỡ được'
    Assert ($process.WaitForExit(5000) -and !(Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue)) 'dừng agent và lệnh con'
    Assert (!$holder.HasExited) 'không đụng tiến trình khác đang đứng trong thư mục'
    Assert (!(Get-ScheduledTask -TaskName $tasks -ErrorAction SilentlyContinue)) 'gỡ hết task của agent'
    Assert (!(Get-NetFirewallRule -Group 'pc-agent' -ErrorAction SilentlyContinue)) 'gỡ rule cho phép'
    Assert (!(Get-NetFirewallRule -Name 'PCCloud-Pilot-Recovery' -ErrorAction SilentlyContinue)) 'gỡ rule chặn Sunshine'
    Assert (!(Test-Path -LiteralPath $entry) -and !(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue)) 'xóa mục Settings > Apps và mọi file, dù thư mục đang bị giữ'
    Assert ([bool](Get-ScheduledTask -TaskName 'khong-lien-quan') -and [bool](Get-NetFirewallRule -Name 'khong-lien-quan')) 'giữ nguyên task và rule khác'

    # Không ai giữ thư mục, và pilot-guard.json hỏng: vẫn gỡ sạch.
    $holder.Kill(); $holder.WaitForExit()
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    Copy-Item (Join-Path $PSScriptRoot '../../pc-agent/scripts/uninstall.ps1') $dir
    [IO.File]::WriteAllText((Join-Path $dir 'pilot-guard.json'), '{hong')
    New-Item -Path $entry -Force | Out-Null
    Assert ((Invoke-Uninstall) -eq 0) 'pilot-guard.json hỏng: vẫn gỡ được'
    Assert (!(Test-Path -LiteralPath $dir) -and !(Test-Path -LiteralPath $entry)) 'xóa luôn thư mục cài'
} finally {
    if ($holder -and !$holder.HasExited) { $holder.Kill() }
    if ($child) { Stop-Process -Id $child.ProcessId -Force -ErrorAction SilentlyContinue }
    if ($process -and !$process.HasExited) { $process.Kill() }
    Unregister-ScheduledTask -TaskName ($tasks + 'khong-lien-quan') -Confirm:$false -ErrorAction SilentlyContinue
    Get-NetFirewallRule -Name 'PCCloud-Pilot-Recovery', 'khong-lien-quan' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Get-NetFirewallRule -Group 'pc-agent' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Remove-Item -LiteralPath $dir, $entry, $broken -Recurse -Force -ErrorAction SilentlyContinue
}
# Ca đầu cố ý thoát mã 2; GitHub Actions lấy $LASTEXITCODE làm kết quả của bước.
exit 0
