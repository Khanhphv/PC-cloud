# Sinh PCCloudAgentSetup.cmd cho 1 bản release agent: điền URL release, version và SHA-256 của
# các file cùng release vào mẫu pc-agent/scripts/PCCloudAgentSetup.cmd.
# Dùng: render-agent-setup.ps1 <thư mục release> <URL tải của release> <version>
param(
    [Parameter(Mandatory)][string]$ReleaseDir,
    [Parameter(Mandatory)][string]$ReleaseUrl,
    [Parameter(Mandatory)][string]$Version
)
$ErrorActionPreference = 'Stop'
$template = Join-Path $PSScriptRoot '../../pc-agent/scripts/PCCloudAgentSetup.cmd'
function Get-Sha([string]$name) {
    (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $ReleaseDir $name)).Hash
}
$values = @{
    '__RELEASE_URL__'    = $ReleaseUrl.TrimEnd('/')
    '__VERSION__'        = $Version
    '__AGENT_SHA256__'   = Get-Sha 'pc-agent-windows-x64.exe'
    '__TRAY_SHA256__'    = Get-Sha 'pc-cloud-tray.exe'
    '__INSTALL_SHA256__' = Get-Sha 'install-release.ps1'
}
$text = [IO.File]::ReadAllText($template)
foreach ($key in $values.Keys) { $text = $text.Replace($key, $values[$key]) }
if ($text -match '__[A-Z0-9_]+__') { throw "Còn placeholder chưa điền: $($Matches[0])" }
# cmd.exe cần CRLF và không được có BOM (BOM làm hỏng dòng @echo off).
$text = $text -replace '\r?\n', "`r`n"
[IO.File]::WriteAllText((Join-Path $ReleaseDir 'PCCloudAgentSetup.cmd'), $text, [Text.UTF8Encoding]::new($false))
