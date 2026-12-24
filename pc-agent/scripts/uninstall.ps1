# Gỡ PC Cloud Agent. Chạy từ Settings > Apps (agent tự đăng ký mục này, pc-agent/uninstall.go).
# Dọn: task, tiến trình, rule firewall, thư mục cài, mục trong Settings > Apps. Sunshine và Tailscale là phần
# mềm riêng, có thể chủ máy dùng cho việc khác, nên luôn hỏi trước. Mã thoát: 0 xong, 1 lỗi, 2 đang có phiên
# thuê, 3 người dùng hủy. -Quiet không hỏi gì và chỉ gỡ Sunshine/Tailscale khi có tham số tương ứng.
param([switch]$Quiet, [switch]$RemoveSunshine, [switch]$RemoveTailscale)
$ErrorActionPreference = 'Stop'
$title = 'Gỡ PC Cloud Agent'
$dir = Join-Path $env:ProgramFiles 'PC Cloud Agent'
$uninstallRoot = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
$entry = Join-Path $uninstallRoot 'PCCloudAgent'
$log = Join-Path $env:TEMP 'pc-cloud-uninstall.log'
Add-Type -AssemblyName System.Windows.Forms

function Write-Log([string]$text) {
    Write-Host $text
    try { Add-Content -LiteralPath $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss ') + $text) -Encoding UTF8 } catch { }
}
function Show-Message([string]$text, [string]$icon) {
    if (!$Quiet) { [void][Windows.Forms.MessageBox]::Show($text, $title, 'OK', $icon) }
}
function Confirm-Choice([string]$text, [string]$default) {
    [Windows.Forms.MessageBox]::Show($text, $title, 'YesNo', 'Question', $default) -eq 'Yes'
}
# Sản phẩm cài bằng MSI có mã sản phẩm là tên khóa registry.
function Get-MsiProduct([string]$pattern) {
    $roots = $uninstallRoot, 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    # Đọc từng khóa: một phần mềm bất kỳ ghi registry sai kiểu làm Get-ItemProperty ném lỗi mà SilentlyContinue
    # không chặn được, đọc gộp thì cả bộ gỡ hỏng theo.
    Get-ChildItem -Path $roots -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -like '{*}' } |
        ForEach-Object { try { Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction Stop } catch { } } |
        Where-Object { $_.DisplayName -match $pattern -and $_.WindowsInstaller -eq 1 } | Select-Object -First 1
}
function Uninstall-Msi($product) {
    Write-Log "Gỡ $($product.DisplayName)"
    $run = Start-Process msiexec.exe -ArgumentList "/x $($product.PSChildName) /qn /norestart" -Wait -PassThru
    # 3010/1641: xong nhưng cần khởi động lại; 1605: đã bị gỡ từ trước.
    if ($run.ExitCode -notin 0, 3010, 1641, 1605) { throw "Không gỡ được $($product.DisplayName) (msiexec $($run.ExitCode))" }
}

# Dừng (mã 2 hoặc lỗi) nếu đang có phiên thuê hoặc agent đang tự cập nhật. Gọi hai lần: hộp thoại có thể mở
# rất lâu, trong lúc đó khách vẫn thuê được máy.
function Assert-Removable {
    # Khách có thể đang chơi và đang bị tính tiền: gỡ giữa chừng là cắt phiên mà server không biết.
    $guard = $null
    try {
        $guardFile = Join-Path $dir 'pilot-guard.json'
        if (Test-Path -LiteralPath $guardFile) { $guard = [IO.File]::ReadAllText($guardFile) | ConvertFrom-Json }
        # File hỏng thì Sunshine cũng từ chối mọi khách, nên không thể có phiên đang chạy.
        $until = [long]$guard.until
    } catch { Write-Log "pilot-guard.json hỏng, bỏ qua: $($_.Exception.Message)"; $guard = $null }
    if ($guard -and $guard.phase -in 'arming', 'committing' -and $until -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) {
        $text = [DateTimeOffset]::FromUnixTimeMilliseconds($until).LocalDateTime.ToString('HH:mm dd/MM')
        Write-Log "Đang có phiên thuê tới $text, chưa gỡ gì."
        Show-Message "PC đang có phiên thuê tới $text nên chưa gỡ gì.`n`nTắt cho thuê trên trang Chủ máy, đợi phiên kết thúc rồi gỡ lại." 'Warning'
        exit 2
    }
    $updating = Get-ScheduledTask -TaskName 'pc-agent-update' -ErrorAction SilentlyContinue
    if ($updating -and $updating.State -eq 'Running') { throw 'Agent đang tự cập nhật. Đợi khoảng 3 phút rồi gỡ lại.' }
}
# Agent và mọi lệnh con của nó (PowerShell, nvidia-smi...): lệnh con giữ thư mục cài và có thể tạo lại rule
# firewall sau khi đã dọn. Chừa msiexec: ngắt giữa chừng có thể làm hỏng bản cài. Không lấy lệnh con của tray,
# vì trình duyệt do tray mở cũng nằm trong đó.
function Get-AgentProcesses {
    $all = @(Get-CimInstance Win32_Process)
    $found = @($all | Where-Object { $_.Name -eq 'pc-agent.exe' -and $_.ExecutablePath -eq (Join-Path $dir 'pc-agent.exe') })
    for ($i = 0; $i -lt $found.Count; $i++) {
        $parent = $found[$i]
        # So giờ tạo: Windows dùng lại PID nên tiến trình cũ hơn không phải là con.
        $found += @($all | Where-Object { $_.ParentProcessId -eq $parent.ProcessId -and $_.ProcessId -ne $parent.ProcessId -and
            $_.CreationDate -ge $parent.CreationDate -and $_.Name -ne 'msiexec.exe' })
    }
    $found
}

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (!$admin) {
    if ($Quiet) { Write-Log 'Cần quyền quản trị.'; exit 1 }
    try {
        $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        Start-Process $shell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    } catch { Show-Message 'Chưa gỡ gì: cần bấm Yes khi Windows hỏi quyền quản trị.' 'Warning'; exit 3 }
    exit 0
}

try {
    [Environment]::CurrentDirectory = $env:SystemRoot  # tiến trình đang đứng trong thư mục thì Windows không cho xóa
    Write-Log '=== Gỡ PC Cloud Agent'
    Assert-Removable

    $sunshine = Get-MsiProduct '^Sunshine'
    $tailscale = Get-MsiProduct '^Tailscale'
    if (!$Quiet) {
        if (!(Confirm-Choice "Gỡ PC Cloud Agent khỏi máy này?`n`nPC sẽ ngừng cho thuê. Game và dữ liệu của bạn giữ nguyên." 'Button2')) {
            Write-Log 'Người dùng hủy.'; exit 3
        }
        if ($sunshine) {
            $RemoveSunshine = Confirm-Choice ("Gỡ luôn Sunshine?`n`nPC Cloud đã thay Sunshine trên máy bằng bản chỉ nhận phiên thuê PC Cloud, không dùng được với Moonlight của riêng bạn, " +
                "kể cả khi trước đây bạn tự cài.`n`nMuốn tiếp tục dùng Sunshine: chọn Yes, rồi cài lại bản chính hãng.") 'Button1'
        }
        if ($tailscale) {
            $RemoveTailscale = Confirm-Choice "Gỡ luôn Tailscale?`n`nPC Cloud dùng Tailscale để người thuê kết nối tới máy. Chọn No nếu bạn còn dùng Tailscale cho việc khác: máy vẫn sẽ rời mạng PC Cloud, bạn đăng nhập lại mạng của mình sau." 'Button2'
        }
    }

    Assert-Removable

    # Gỡ task trước khi dừng tiến trình: trigger lặp mỗi phút sẽ mở lại agent.
    Write-Log 'Dừng agent và tray'
    Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq '\' -and
        ($_.TaskName -in 'pc-agent', 'pc-cloud-tray', 'pc-agent-update' -or $_.TaskName -like 'pc-agent-pilot-*') } | Unregister-ScheduledTask -Confirm:$false
    Get-AgentProcesses | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-Process -Name 'pc-agent', 'pc-cloud-tray' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force

    if ($RemoveSunshine -and $sunshine) { Uninstall-Msi $sunshine }
    if ($tailscale) {
        # Rời mạng PC Cloud kể cả khi giữ Tailscale: không thì máy tự vào lại mạng này sau mỗi lần khởi động.
        # Đang ở mạng khác của chủ máy thì để yên.
        $cli = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
        if (Test-Path -LiteralPath $cli) {
            $ErrorActionPreference = 'Continue'  # PS 5.1 coi dòng stderr của lệnh ngoài là lỗi
            $prefs = & $cli debug prefs 2>$null | Out-String
            $ErrorActionPreference = 'Stop'
            if ($prefs -match '"ControlURL":\s*"https://[^"/]*(pc-gaming\.cloud|pc-cloud\.vsharp\.net)[:/"]') {
                Write-Log 'Rời mạng Tailscale của PC Cloud'
                Start-Process $cli -ArgumentList 'logout' -WindowStyle Hidden -PassThru | Wait-Process -Timeout 20 -ErrorAction SilentlyContinue
            }
        }
        if ($RemoveTailscale) { Uninstall-Msi $tailscale }
    }

    # PCCloud-Pilot-Recovery là rule CHẶN Sunshine và agent đặt service về Manual (hostsetup.PilotNetworkGate).
    # Bỏ sót thì Sunshine giữ lại sẽ không ai kết nối được.
    Write-Log 'Dọn rule firewall'
    Get-NetFirewallRule -Group 'pc-agent' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    Get-NetFirewallRule -Name 'PCCloud-Pilot-Recovery' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    if (!($RemoveSunshine -and $sunshine)) {
        Get-Service -Name 'SunshineService', 'sunshinesvc', 'Sunshine' -ErrorAction SilentlyContinue | Select-Object -First 1 |
            Set-Service -StartupType Automatic
    }

    # Còn dữ liệu thì giữ mục trong Settings > Apps và uninstall.ps1 để gỡ lại được. Dữ liệu hết rồi mới xóa mục
    # đó, sau cùng là script này: xóa script trước mà lỗi thì mục còn lại trỏ vào file không tồn tại.
    Write-Log "Xóa $dir"
    if (Test-Path -LiteralPath $dir) {
        for ($attempt = 1; ; $attempt++) {
            try {
                Get-ChildItem -LiteralPath $dir -Force | Where-Object { $_.Name -ne 'uninstall.ps1' } | Remove-Item -Recurse -Force
                break
            } catch { if ($attempt -ge 10) { throw }; Start-Sleep -Seconds 1 }
        }
    }
    if (Test-Path -LiteralPath $entry) { Remove-Item -LiteralPath $entry -Recurse -Force }
    for ($attempt = 1; $attempt -le 5 -and (Test-Path -LiteralPath $dir); $attempt++) {
        if ($attempt -gt 1) { Start-Sleep -Seconds 1 }
        try { Remove-Item -LiteralPath $dir -Recurse -Force }
        catch { Write-Log "Chưa xóa được thư mục rỗng (có cửa sổ đang mở ở đó?): $($_.Exception.Message)" }
    }
    Write-Log 'Xong'
    Show-Message "Đã gỡ PC Cloud Agent.`n`nCòn một bước: vào trang Chủ máy, chọn PC này rồi bấm Gỡ máy để xóa khỏi tài khoản." 'Information'
    exit 0
} catch {
    Write-Log "LỖI $($_.Exception.Message)"
    Show-Message "Chưa gỡ xong: $($_.Exception.Message)`n`nThử gỡ lại. Vẫn lỗi thì gửi file này cho hỗ trợ:`n$log" 'Error'
    exit 1
}
