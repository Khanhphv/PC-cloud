# Cài thử MSI của pc-client trên runner (cài thẳng MSI như release và trình tự cập nhật làm,
# không qua bundle), kiểm cài xong không lỗi rồi gỡ. Bắt lỗi kiểu 1406 "Could not write value
# DesktopShortcutInstallState" khi thuộc tính ADDDESKTOPSHORTCUT rỗng (2026-12-18).
param([Parameter(Mandatory)][string]$Msi)
$ErrorActionPreference = 'Stop'
$Msi = (Resolve-Path $Msi).Path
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
$uninstall = Start-Process msiexec.exe -ArgumentList "/x `"$Msi`" /qn /norestart" -Wait -PassThru
if ($uninstall.ExitCode -ne 0) { throw "msiexec /x trả $($uninstall.ExitCode)" }
Write-Host 'Cài thử và gỡ MSI pc-client: OK'
