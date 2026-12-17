@echo off
rem Bo cai PC Cloud Agent mot cham: nhay dup -> UAC -> trinh duyet mo trang kich hoat (dang nhap Discord).
rem Day la MAU: workflow pc-cloud-release.yml thay cac gia tri __...__ (tag, SHA-256) luc release.
rem Phan PowerShell nam sau dong danh dau, file tu doc lai chinh no de chay.
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  if errorlevel 1 pause
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$env:PC_CLOUD_SETUP_FILE='%~f0'; $s = [IO.File]::ReadAllText($env:PC_CLOUD_SETUP_FILE); iex ($s -split ('#' + 'PS-BEGIN\r?\n'), 2)[1]"
echo.
pause
exit /b
#PS-BEGIN
$ErrorActionPreference = 'Stop'
$base = '__RELEASE_URL__'
$files = [ordered]@{
    'pc-agent-windows-x64.exe' = '__AGENT_SHA256__'
    'pc-cloud-tray.exe'        = '__TRAY_SHA256__'
    'install-release.ps1'      = '__INSTALL_SHA256__'
}
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $work = Join-Path $env:TEMP ('pc-cloud-setup-' + [Guid]::NewGuid())
    New-Item -ItemType Directory -Path $work | Out-Null
    Write-Host "PC Cloud Agent __VERSION__"
    foreach ($name in $files.Keys) {
        $path = Join-Path $work $name
        Write-Host "Dang tai $name ..."
        $ProgressPreference = 'SilentlyContinue'
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $path
        # SHA-256 ghim san trong file nay luc release: file tai ve phai dung y ban da build.
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash -ne $files[$name]) {
            throw "$name khong khop SHA-256, dung cai dat."
        }
    }
    if ($env:PC_CLOUD_SETUP_DOWNLOAD_ONLY) { Write-Host "Da tai va kiem tra xong: $work"; return }
    # Khong can token: may moi se duoc kich hoat bang dang nhap Discord tren trinh duyet.
    & (Join-Path $work 'install-release.ps1')
    Write-Host ''
    Write-Host 'Cai dat xong. Icon PC Cloud se hien o khay he thong.' -ForegroundColor Green
    Write-Host 'May moi: trinh duyet se tu mo, dang nhap Discord de kich hoat PC. Sau do dat ten, gia va bat cho thue tren trang web.'
} catch {
    Write-Host ''
    Write-Host "Loi: $($_.Exception.Message)" -ForegroundColor Red
} finally {
    if ($work -and !$env:PC_CLOUD_SETUP_DOWNLOAD_ONLY) {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
}
