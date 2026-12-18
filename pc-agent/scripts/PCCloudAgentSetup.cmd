@echo off
rem Bo cai PC Cloud Agent mot cham: nhay dup -> UAC -> trinh duyet mo trang kich hoat (dang nhap Discord).
rem Day la MAU: workflow pc-cloud-release.yml thay cac gia tri __...__ (tag, SHA-256) luc release.
rem Phan PowerShell nam sau dong danh dau, file tu doc lai chinh no de chay.
title PC Cloud - Cai dat
rem Che do chi tai (PC_CLOUD_SETUP_DOWNLOAD_ONLY, de kiem thu) khong cai gi nen khong can quyen quan tri.
if defined PC_CLOUD_SETUP_DOWNLOAD_ONLY goto run
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "try { Start-Process -FilePath '%~f0' -Verb RunAs } catch { exit 1 }"
  if errorlevel 1 (
    echo Chua cai gi: bo cai can quyen quan tri. Chay lai va bam Yes khi Windows hoi.
    pause
  )
  exit /b
)
:run
powershell -NoProfile -ExecutionPolicy Bypass -Command "$env:PC_CLOUD_SETUP_FILE='%~f0'; $s = [IO.File]::ReadAllText($env:PC_CLOUD_SETUP_FILE); iex ($s -split ('#' + 'PS-BEGIN\r?\n'), 2)[1]"
exit /b %errorlevel%
#PS-BEGIN
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$base = '__RELEASE_URL__'
$files = [ordered]@{
    'pc-agent-windows-x64.exe' = '__AGENT_SHA256__'
    'pc-cloud-tray.exe'        = '__TRAY_SHA256__'
    'install-release.ps1'      = '__INSTALL_SHA256__'
}
$downloadOnly = [bool]$env:PC_CLOUD_SETUP_DOWNLOAD_ONLY
$log = Join-Path $env:TEMP 'pc-cloud-setup.log'
$code = ''          # ma loi, rong = chua loi
$advice = ''
$work = $null
$exitCode = 0

# Log de gui ho tro: chi ghi buoc, thong bao loi va chu install-release.ps1 in ra (khong co bi mat).
function Write-Log([string]$text) {
    try { Add-Content -LiteralPath $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss ') + $text) -Encoding UTF8 } catch { }
}
function Start-Step([int]$n, [string]$name) {
    Write-Host -NoNewline (("[$n/4] $name ").PadRight(34, '.') + ' ')
    Write-Log "[$n/4] $name"
}
function Complete-Step([string]$note) {
    Write-Host -NoNewline 'OK' -ForegroundColor Green
    Write-Host "  $note"
    Write-Log "OK $note"
}
# Cho nhan phim; $seconds > 0 thi tu dong sau chung do giay. Khong co ban phim (chay tu dong) thi bo qua.
function Wait-Key([int]$seconds) {
    try {
        while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) }
        $until = (Get-Date).AddSeconds($seconds)
        while (![Console]::KeyAvailable -and (!$seconds -or (Get-Date) -lt $until)) { Start-Sleep -Milliseconds 200 }
    } catch { }
}
# state.json agent ghi sau khi khoi dong: biet PC da kich hoat chua de chi dung buoc tiep theo.
function Wait-AgentState([DateTime]$since) {
    $path = Join-Path $env:ProgramFiles 'PC Cloud Agent\pilot-status\state.json'
    $from = [DateTimeOffset]::new($since).ToUnixTimeSeconds()
    for ($i = 0; $i -lt 25; $i++) {
        Start-Sleep -Seconds 1
        try { $state = [IO.File]::ReadAllText($path) | ConvertFrom-Json } catch { continue }
        if ($state.updated -lt $from) { continue }
        if ($state.needs_login) { return 'login' }
        if ($state.account) { return 'linked' }
    }
    return ''
}

try {
    Write-Host 'PC Cloud Agent v__VERSION__'
    Write-Host "cai cho may $env:COMPUTERNAME"
    Write-Host ''
    Write-Log "=== PC Cloud Agent v__VERSION__, $([Environment]::OSVersion.VersionString)"

    $code = 'DOWNLOAD_FAILED'
    $advice = "Khong cai gi ca.`nKiem tra mang Internet (va phan mem diet virus) roi chay lai bo cai."
    Start-Step 1 "Tai $($files.Count) file"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $work = Join-Path $env:TEMP ('pc-cloud-setup-' + [Guid]::NewGuid())
    New-Item -ItemType Directory -Path $work | Out-Null
    foreach ($name in $files.Keys) {
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile (Join-Path $work $name)
    }
    $size = (Get-ChildItem -LiteralPath $work | Measure-Object -Property Length -Sum).Sum / 1MB
    Complete-Step ('{0:N1} MB' -f $size)

    # SHA-256 ghim san trong file nay luc release: file tai ve phai dung y ban da build.
    $code = 'SHA256_MISMATCH'
    $advice = "Khong cai gi ca.`nFile tai ve khong dung ban phat hanh, mang co the bi chen noi dung.`nTai lai bo cai tu trang PC Cloud roi chay lai."
    Start-Step 2 'Kiem tra SHA-256'
    foreach ($name in $files.Keys) {
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $work $name)).Hash -ne $files[$name]) {
            throw "$name khong khop SHA-256"
        }
    }
    Complete-Step ''

    if ($downloadOnly) {
        $code = ''
        Write-Host "Da tai va kiem tra xong: $work"
    } else {
        # Khong can token: may moi se duoc kich hoat bang dang nhap Discord tren trinh duyet.
        $code = 'INSTALL_FAILED'
        $advice = "Co the da cai mot phan. Chay lai bo cai la duoc, khong mat cau hinh.`nVan loi thi gui file log ben duoi cho ho tro."
        $started = Get-Date
        Start-Step 3 'Cai agent va tray'
        & (Join-Path $work 'install-release.ps1') 6>&1 | ForEach-Object { Write-Log "  $_" }
        Complete-Step ''

        $code = 'AGENT_NOT_RUNNING'
        $advice = "Da cai xong nhung agent khong chay.`nKhoi dong lai may. Van loi thi gui file log ben duoi cho ho tro."
        Start-Step 4 'Khoi dong agent'
        $next = Wait-AgentState $started
        if (!(Get-Process -Name 'pc-agent' -ErrorAction SilentlyContinue)) { throw 'pc-agent.exe khong chay' }
        Complete-Step ''
        $code = ''
        Write-Host ''
        Write-Host 'XONG.' -ForegroundColor Green
        Write-Host 'Sunshine duoc agent tu cai trong vai phut toi.'
        if ($next -eq 'linked') {
            Write-Host 'PC nay da kich hoat tu truoc, khong can lam gi them.'
        } else {
            Write-Host 'Con 1 buoc tren trinh duyet: dang nhap Discord de gan PC nay vao tai khoan cua ban.'
            Write-Host 'Trinh duyet khong mo? Chuot phai icon PC Cloud o khay > Kich hoat PC.'
        }
        Write-Host ''
        Write-Host 'Tu dong sau 20 giay, nhan phim bat ky de dong ngay.' -ForegroundColor DarkGray
        Wait-Key 20
    }
} catch {
    $exitCode = 1
    $message = $_.Exception.Message
    Write-Log "LOI $code $message"
    Write-Host 'LOI' -ForegroundColor Red
    Write-Host ''
    Write-Host $message -ForegroundColor Red
    Write-Host $advice
    Write-Host ''
    Write-Host "Ma loi: $code"
    Write-Host "Log: $log"
    if (!$downloadOnly) {
        Write-Host ''
        Write-Host 'Cua so giu nguyen de ban doc. Nhan phim bat ky de dong.' -ForegroundColor DarkGray
        Wait-Key 0
    }
} finally {
    if ($work -and ($exitCode -or !$downloadOnly)) {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
}
exit $exitCode
