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
    Get-ItemProperty -Path ($roots | ForEach-Object { "$_\{*}" }) -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -match $pattern -and $_.WindowsInstaller -eq 1 } | Select-Object -First 1
}
function Uninstall-Msi($product) {
    Write-Log "Gỡ $($product.DisplayName)"
    $run = Start-Process msiexec.exe -ArgumentList "/x $($product.PSChildName) /qn /norestart" -Wait -PassThru
    # 3010/1641: xong nhưng cần khởi động lại; 1605: đã bị gỡ từ trước.
    if ($run.ExitCode -notin 0, 3010, 1641, 1605) { throw "Không gỡ được $($product.DisplayName) (msiexec $($run.ExitCode))" }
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
    Set-Location $env:SystemRoot  # thư mục đang đứng thì Windows không cho xóa
    Write-Log '=== Gỡ PC Cloud Agent'

    # Khách có thể đang chơi và đang bị tính tiền: gỡ giữa chừng là cắt phiên mà server không biết.
    $guardFile = Join-Path $dir 'pilot-guard.json'
    if (Test-Path -LiteralPath $guardFile) {
        $guard = [IO.File]::ReadAllText($guardFile) | ConvertFrom-Json
        if ($guard.phase -in 'arming', 'committing' -and [long]$guard.until -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) {
            $until = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$guard.until).LocalDateTime.ToString('HH:mm dd/MM')
            Write-Log "Đang có phiên thuê tới $until, chưa gỡ gì."
            Show-Message "PC đang có phiên thuê tới $until nên chưa gỡ gì.`n`nTắt cho thuê trên trang Chủ máy, đợi phiên kết thúc rồi gỡ lại." 'Warning'
            exit 2
        }
    }
    $updating = Get-ScheduledTask -TaskName 'pc-agent-update' -ErrorAction SilentlyContinue
    if ($updating -and $updating.State -eq 'Running') { throw 'Agent đang tự cập nhật. Đợi khoảng 3 phút rồi gỡ lại.' }

    $sunshine = Get-MsiProduct '^Sunshine'
    $tailscale = Get-MsiProduct '^Tailscale'
    if (!$Quiet) {
        if (!(Confirm-Choice "Gỡ PC Cloud Agent khỏi máy này?`n`nPC sẽ ngừng cho thuê. Game và dữ liệu của bạn giữ nguyên." 'Button2')) {
            Write-Log 'Người dùng hủy.'; exit 3
        }
        if ($sunshine) {
            $RemoveSunshine = Confirm-Choice ("Gỡ luôn Sunshine?`n`nBản Sunshine do PC Cloud cài chỉ nhận phiên thuê PC Cloud, không dùng được với Moonlight của riêng bạn. " +
                "Chọn No nếu bạn tự cài Sunshine và còn dùng.") 'Button1'
        }
        if ($tailscale) {
            $RemoveTailscale = Confirm-Choice "Gỡ luôn Tailscale?`n`nPC Cloud dùng Tailscale để người thuê kết nối tới máy. Chọn No nếu bạn còn dùng Tailscale cho việc khác." 'Button2'
        }
    }

    # Gỡ task trước khi dừng tiến trình: trigger lặp mỗi phút sẽ mở lại agent.
    Write-Log 'Dừng agent và tray'
    Get-ScheduledTask -TaskName 'pc-agent', 'pc-cloud-tray', 'pc-agent-update', 'pc-agent-pilot-*' -ErrorAction SilentlyContinue |
        Unregister-ScheduledTask -Confirm:$false
    Get-Process -Name 'pc-agent', 'pc-cloud-tray' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force

    if ($RemoveSunshine -and $sunshine) { Uninstall-Msi $sunshine }
    if ($RemoveTailscale -and $tailscale) {
        # Rời mạng PC Cloud trước, nếu không máy vẫn nằm trong danh sách node của Headscale.
        $cli = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
        if (Test-Path -LiteralPath $cli) { Start-Process $cli -ArgumentList 'logout' -WindowStyle Hidden -PassThru | Wait-Process -Timeout 20 -ErrorAction SilentlyContinue }
        Uninstall-Msi $tailscale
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

    # Xóa mục trong Settings > Apps sau cùng: lỗi giữa chừng thì còn chỗ để gỡ lại. Vì vậy script này
    # cũng phải là file bị xóa cuối.
    Write-Log "Xóa $dir"
    if (Test-Path -LiteralPath $dir) {
        for ($attempt = 1; ; $attempt++) {
            try {
                Get-ChildItem -LiteralPath $dir -Force | Where-Object { $_.Name -ne 'uninstall.ps1' } | Remove-Item -Recurse -Force
                break
            } catch { if ($attempt -ge 10) { throw }; Start-Sleep -Seconds 1 }
        }
        Remove-Item -LiteralPath $dir -Recurse -Force
    }
    Remove-Item -LiteralPath $entry -Recurse -Force -ErrorAction SilentlyContinue
    Write-Log 'Xong'
    Show-Message "Đã gỡ PC Cloud Agent.`n`nCòn một bước: vào trang Chủ máy, chọn PC này rồi bấm Gỡ máy để xóa khỏi tài khoản." 'Information'
    exit 0
} catch {
    Write-Log "LỖI $($_.Exception.Message)"
    Show-Message "Chưa gỡ xong: $($_.Exception.Message)`n`nThử gỡ lại. Vẫn lỗi thì gửi file này cho hỗ trợ:`n$log" 'Error'
    exit 1
}
