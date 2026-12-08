#Requires -RunAsAdministrator
param(
    [string]$Server,
    [string]$AgentExe = (Join-Path $PSScriptRoot 'pc-agent-windows-x64.exe')
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:ProgramFiles 'PC Cloud Agent'
$exe = Join-Path $dir 'pc-agent.exe'
$config = Join-Path $dir 'agent-config.json'
$update = Get-ScheduledTask -TaskName 'pc-agent-update' -ErrorAction SilentlyContinue
if ($update -and $update.State -eq 'Running') { throw 'Wait for the active agent update to finish.' }

if (!(Test-Path -LiteralPath $AgentExe -PathType Leaf)) {
    throw 'Place pc-agent-windows-x64.exe alongside this script.'
}
New-Item -ItemType Directory -Path $dir -Force | Out-Null
if ($Server -or !(Test-Path -LiteralPath $config)) {
    if (!$Server) { $Server = Read-Host 'Server URL (wss://.../ws)' }
    $uri = [Uri]$Server
    if ($uri.Scheme -ne 'wss' -or !$uri.Host -or $uri.UserInfo) { throw 'A WSS server URL is required.' }
    $secret = Read-Host 'AGENT_TOKEN' -AsSecureString
    $token = [PSCredential]::new('agent', $secret).GetNetworkCredential().Password
    if (!$token) { throw 'AGENT_TOKEN is required.' }
    $temp = Join-Path $dir ([Guid]::NewGuid().ToString() + '.json')
    [IO.File]::WriteAllText($temp, (@{server=$Server; token=$token} | ConvertTo-Json))
    $configACL = Get-Acl -LiteralPath $temp
    $configACL.SetAccessRuleProtection($true, $false)
    foreach ($sid in @('S-1-5-18', 'S-1-5-32-544')) {
        $identity = [Security.Principal.SecurityIdentifier]::new($sid)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'Allow')
        $configACL.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $temp -AclObject $configACL
    Move-Item -LiteralPath $temp -Destination $config -Force
}
$oldID = 'C:\pc-agent\agent_id.txt'
$newID = Join-Path $dir 'agent_id.txt'
if ((Test-Path -LiteralPath $oldID) -and !(Test-Path -LiteralPath $newID)) {
    # Giu agent ID cu khi chuyen tu bo cai C:\pc-agent.
    $id = [IO.File]::ReadAllText($oldID).Trim()
    if ($id -match '^[A-Za-z0-9-]{1,128}$') { [IO.File]::WriteAllText($newID, $id) }
}

$task = 'pc-agent'
$existing = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
if ($existing) { Stop-ScheduledTask -InputObject $existing }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $exe -WorkingDirectory $dir
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
try {
    Copy-Item -LiteralPath $AgentExe -Destination $exe -Force
    Register-ScheduledTask -TaskName $task -Action $action -Principal $principal -Trigger $trigger -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $task
} catch {
    if ($existing) { Start-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue }
    throw
}
Write-Host "PC Agent installed. Log: $dir\agent.log"
