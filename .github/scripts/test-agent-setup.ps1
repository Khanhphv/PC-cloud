# Kiểm tra PCCloudAgentSetup.cmd ở chế độ chỉ tải (không cài gì): điền mẫu bằng
# render-agent-setup.ps1 với file giả phục vụ qua file://, rồi chạy thật qua cmd.exe.
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('pc-setup-test-' + [Guid]::NewGuid())
$release = Join-Path $root 'release'
New-Item -ItemType Directory -Path $release | Out-Null
$saved = @{ TEMP = $env:TEMP; ONLY = $env:PC_CLOUD_SETUP_DOWNLOAD_ONLY }
function Assert([bool]$ok, [string]$what) { if (!$ok) { throw "SAI: $what`n$script:out" }; Write-Host "ok  $what" }
function Invoke-Setup {
    $script:out = (& cmd.exe /d /c "`"$release\PCCloudAgentSetup.cmd`"" 2>&1 | Out-String)
    $LASTEXITCODE
}
try {
    # Biến PowerShell không phân biệt hoa thường: gán $trayExe là ghi đè tham số $TrayExe, bộ cài chép file lên chính nó.
    $ast = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path (Join-Path $PSScriptRoot '../../pc-agent/scripts/install-release.ps1')), [ref]$null, [ref]$null)
    $params = $ast.ParamBlock.Parameters.Name.VariablePath.UserPath
    $assigned = $ast.FindAll({ $args[0] -is [Management.Automation.Language.AssignmentStatementAst] }, $true) | ForEach-Object { $_.Left.Extent.Text.TrimStart('$') }
    Assert (!($params | Where-Object { $assigned -contains $_ })) 'install-release.ps1 không ghi đè tham số của chính nó'

    foreach ($name in 'pc-agent-windows-x64.exe', 'pc-cloud-tray.exe', 'install-release.ps1') {
        [IO.File]::WriteAllText((Join-Path $release $name), "noi dung gia $name")
    }
    & (Join-Path $PSScriptRoot 'render-agent-setup.ps1') $release ([Uri]$release).AbsoluteUri '9.9.9'
    $env:TEMP = $root
    $env:PC_CLOUD_SETUP_DOWNLOAD_ONLY = '1'

    Assert ((Invoke-Setup) -eq 0) 'file đúng: thoát mã 0'
    Assert ($out -match 'PC Cloud Agent v9\.9\.9' -and $out -match '\[2/4\][^\r\n]*OK' -and $out -notmatch '\[3/4\]') 'tải + kiểm SHA rồi dừng, không cài'
    $dir = Get-ChildItem $root -Directory -Filter 'pc-cloud-setup-*'
    Assert (@($dir).Count -eq 1 -and @(Get-ChildItem $dir.FullName).Count -eq 3) 'giữ đủ 3 file đã tải'
    Remove-Item $dir.FullName -Recurse -Force

    [IO.File]::AppendAllText((Join-Path $release 'pc-cloud-tray.exe'), 'bi sua')
    Assert ((Invoke-Setup) -eq 1) 'file bị sửa: thoát mã 1'
    Assert ($out -match 'SHA256_MISMATCH' -and $out -match 'pc-cloud-tray\.exe' -and $out -match 'Khong cai gi ca') 'nói rõ file sai và chưa cài gì'
    Assert (!(Get-ChildItem $root -Directory -Filter 'pc-cloud-setup-*')) 'xoá file tải về khi lỗi'

    Remove-Item (Join-Path $release 'install-release.ps1')
    Assert ((Invoke-Setup) -eq 1 -and $out -match 'DOWNLOAD_FAILED') 'tải lỗi: có mã lỗi riêng'
    $log = [IO.File]::ReadAllText((Join-Path $root 'pc-cloud-setup.log'))
    Assert ($log -match 'LOI SHA256_MISMATCH' -and $log -match 'LOI DOWNLOAD_FAILED') 'log ghi mã lỗi'
    Assert ([IO.File]::ReadAllText((Join-Path $release 'PCCloudAgentSetup.cmd')) -notmatch '[^\x00-\x7F]') 'bộ cài chỉ dùng chữ không dấu'
} finally {
    $env:TEMP = $saved.TEMP
    $env:PC_CLOUD_SETUP_DOWNLOAD_ONLY = $saved.ONLY
    Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
}
# Ca cuối cố ý thoát mã 1; GitHub Actions lấy $LASTEXITCODE làm kết quả của bước.
exit 0
