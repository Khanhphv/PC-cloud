# Run in the desktop user's session at normal integrity.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$path = Join-Path $PSScriptRoot 'pilot-status\state.json'
$icon = New-Object System.Windows.Forms.NotifyIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$title = $menu.Items.Add('PC Cloud')
$title.Enabled = $false
$detail = $menu.Items.Add('Đang kiểm tra')
$detail.Enabled = $false
$login = $menu.Items.Add('Đăng nhập Discord')
$manage = $menu.Items.Add('Mở quản lý PC')
$copy = $menu.Items.Add('Sao chép chẩn đoán')
$exitItem = $menu.Items.Add('Thoát tray')
function Open-PilotLink($target) {
    if (!$target) { return }
    $uri = [Uri]$target
    if ($uri.Scheme -eq 'https' -and !$uri.UserInfo) { Start-Process $uri.AbsoluteUri }
}
$login.add_Click({
    $script:loginMessage = $null
    $script:waiting = [DateTime]::UtcNow
    $script:loginBaseline = @($script:state.login_updated, $script:state.login_result) -join "/"
    Open-PilotLink $script:state.login
})
$manage.add_Click({ Open-PilotLink $script:state.manage })
$copy.add_Click({
    # Only copy the human-readable diagnostics. Login and management URLs stay private.
    [Windows.Forms.Clipboard]::SetText(("$($script:state.name) · $($detail.Text)").Trim())
})
$exitItem.add_Click({ [Windows.Forms.Application]::ExitThread() })
function Refresh-Pilot {
    try { $script:state = Get-Content -Raw -Encoding UTF8 -LiteralPath $path -ErrorAction Stop | ConvertFrom-Json }
    catch { $detail.Text = 'Đang kiểm tra · chờ agent'; return }
    $title.Text = ("$($script:state.name) · $($script:state.account)").Trim()
    $detail.Text = "$($script:state.status) $($script:state.advice)".Trim()
    if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $script:state.updated -gt 30) {
        $detail.Text = 'Mất kết nối · kiểm tra agent và mạng'
    } elseif ($script:waiting -and $script:state.login_result -and
              (@($script:state.login_updated, $script:state.login_result) -join "/") -ne $script:loginBaseline) {
        $script:waiting = $null
        $script:loginMessage = switch ($script:state.login_result) {
            'cancelled' { 'Đã hủy đăng nhập Discord · có thể thử lại' }
            'denied' { 'Tài khoản Discord chưa có quyền chủ máy' }
            'error' { 'Đăng nhập Discord thất bại · hãy thử lại' }
            default { $null }
        }
        if ($script:loginMessage) { $detail.Text = $script:loginMessage }
    } elseif ($script:waiting -and !$script:state.account) {
        if (([DateTime]::UtcNow - $script:waiting).TotalSeconds -lt 180) {
            $detail.Text = 'Đang chờ đăng nhập Discord'
        } else { $detail.Text = 'Đăng nhập chưa hoàn tất · hãy thử lại'; $script:waiting = $null }
    } elseif ($script:state.account) { $script:waiting = $null }
    elseif ($script:loginMessage) { $detail.Text = $script:loginMessage }
}
$icon.Icon = [Drawing.SystemIcons]::Application
$icon.Text = 'PC Cloud'
$icon.ContextMenuStrip = $menu
$icon.Visible = $true
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({ Refresh-Pilot })
try { Refresh-Pilot; $timer.Start(); [Windows.Forms.Application]::Run() }
finally { $timer.Dispose(); $icon.Visible = $false; $icon.Dispose(); $menu.Dispose() }
