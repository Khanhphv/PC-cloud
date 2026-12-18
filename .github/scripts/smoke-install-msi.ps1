# Cài thử MSI của pc-client trên runner (cài thẳng MSI như release và trình tự cập nhật làm,
# không qua bundle), kiểm cài xong không lỗi rồi gỡ. Bắt lỗi kiểu 1406 "Could not write value
# DesktopShortcutInstallState" khi thuộc tính ADDDESKTOPSHORTCUT rỗng (2026-12-18).
param([Parameter(Mandatory)][string]$Msi)
$ErrorActionPreference = 'Stop'
$Msi = (Resolve-Path $Msi).Path

# Tự mở app sau khi cài (2026-12-18): chỉ khi nhấp đúp MSI (UILevel 5). Đọc bảng MSI để chắc
# điều kiện còn đúng: thiếu UILevel thì trình tự cập nhật (/passive) sẽ mở app 2 lần.
function Get-MsiValue([string]$Sql) {
    $installer = New-Object -ComObject WindowsInstaller.Installer
    $db = $installer.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $installer, @([string]$Msi, [int]0))
    $view = $db.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $db, @([string]$Sql))
    [void]$view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null)
    $record = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
    $value = if ($record) { $record.GetType().InvokeMember('StringData', 'GetProperty', $null, $record, 1) }
    [void]$view.GetType().InvokeMember('Close', 'InvokeMethod', $null, $view, $null)
    foreach ($o in @($record, $view, $db, $installer)) { if ($o) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($o) } }
    $value
}
$launch = Get-MsiValue "SELECT ``Condition`` FROM ``InstallExecuteSequence`` WHERE ``Action``='LaunchApplication'"
if ($launch -notmatch 'UILevel\s*=\s*5') { throw "LaunchApplication thiếu điều kiện UILevel = 5: '$launch'" }
if ((Get-MsiValue "SELECT ``Value`` FROM ``Property`` WHERE ``Property``='WixShellExecTarget'") -ne '[#MoonlightExe]') {
    throw 'WixShellExecTarget phải trỏ tới PCCloud.exe'
}

$log = Join-Path $env:RUNNER_TEMP 'pc-client-msi-install.log'
$install = Start-Process msiexec.exe -ArgumentList "/i `"$Msi`" /qn /norestart /l*v `"$log`"" -Wait -PassThru
if ($install.ExitCode -ne 0) {
    # Dòng lỗi gốc (Error NNNN / action trả 3) thường nằm xa trước cuối log.
    Select-String -Path $log -Pattern 'Error \d{4}|Return value 3' | Select-Object -First 10 | ForEach-Object { $_.Line }
    throw "msiexec /i trả $($install.ExitCode)"
}
if (Select-String -Path $log -Pattern 'Error 1406' -Quiet) {
    Select-String -Path $log -Pattern 'Error 1406' | Select-Object -First 5
    throw 'MSI gặp lỗi 1406 khi ghi registry'
}
$state = Get-ItemPropertyValue 'HKCU:\Software\PC Cloud' -Name DesktopShortcutInstallState -ErrorAction SilentlyContinue
if ("$state" -ne '1') { throw "DesktopShortcutInstallState = '$state', cần 1" }
if (!(Test-Path (Join-Path $env:ProgramFiles 'PC Cloud\PCCloud.exe'))) { throw 'Không thấy PCCloud.exe sau khi cài' }
# Cài im lặng (/qn, như CI/bundle) không được tự mở app.
Start-Sleep -Seconds 3
if (Get-Process -Name PCCloud -ErrorAction SilentlyContinue) {
    Get-Process -Name PCCloud | Stop-Process -Force
    throw 'Cài /qn đã tự mở PCCloud.exe (chỉ được mở khi UILevel 5)'
}
$uninstall = Start-Process msiexec.exe -ArgumentList "/x `"$Msi`" /qn /norestart" -Wait -PassThru
if ($uninstall.ExitCode -ne 0) { throw "msiexec /x trả $($uninstall.ExitCode)" }
Write-Host 'Cài thử và gỡ MSI pc-client: OK'
