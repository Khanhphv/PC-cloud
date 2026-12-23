#Requires -RunAsAdministrator
param(
    [string]$Server,
    [string]$AgentExe = (Join-Path $PSScriptRoot 'pc-agent-windows-x64.exe'),
    [string]$TrayExe = (Join-Path $PSScriptRoot 'pc-cloud-tray.exe')
)
$ErrorActionPreference = 'Stop'

# Dang ky task agent. Trigger thu hai lap moi phut de agent tu chay lai sau khi crash: agent con chay
# thi IgnoreNew bo qua, da chet thi Windows mo lai. Khong dung RestartCount cua Task Scheduler vi no
# chi ap dung khi task khong khoi dong duoc, khong ap dung khi chuong trinh thoat voi ma loi.
# Moc bat dau de o qua khu: lay gio hien tai ma dong ho dang chay nhanh thi trigger im lang toi moc do.
# .github/scripts/test-agent-restart.ps1 goi thang ham nay voi task gia.
function Register-AgentTask([string]$Name, $Action, $Principal, [string]$LogonUser) {
    $triggers = @(
        (New-ScheduledTaskTrigger -AtLogOn -User $LogonUser),
        (New-ScheduledTaskTrigger -Once -At ([DateTime]'2020-01-01') -RepetitionInterval (New-TimeSpan -Minutes 1))
    )
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $Name -Action $Action -Principal $Principal -Trigger $triggers -Settings $settings -Force | Out-Null
}

$dir = Join-Path $env:ProgramFiles 'PC Cloud Agent'
$exe = Join-Path $dir 'pc-agent.exe'
$config = Join-Path $dir 'agent-config.json'
$update = Get-ScheduledTask -TaskName 'pc-agent-update' -ErrorAction SilentlyContinue
if ($update -and $update.State -eq 'Running') { throw 'Wait for the active agent update to finish.' }

if (!(Test-Path -LiteralPath $AgentExe -PathType Leaf)) {
    throw 'Place pc-agent-windows-x64.exe alongside this script.'
}
if (!(Test-Path -LiteralPath $TrayExe -PathType Leaf)) {
    throw 'Place pc-cloud-tray.exe alongside this script.'
}
New-Item -ItemType Directory -Path $dir -Force | Out-Null
# Khong con AGENT_TOKEN dung chung: agent tu xin token rieng sau khi chu may dang nhap Discord
# tren tray. -Server chi doi dia chi server (mac dinh da build san trong agent).
if ($Server) {
    $uri = [Uri]$Server
    if ($uri.Scheme -ne 'wss' -or !$uri.Host -or $uri.UserInfo) { throw 'A WSS server URL is required.' }
    $temp = Join-Path $dir ([Guid]::NewGuid().ToString() + '.json')
    [IO.File]::WriteAllText($temp, (@{server=$Server} | ConvertTo-Json))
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

# Select the interactive desktop even when UAC used a different administrator.
$sessionId = (Get-Process -Id $PID).SessionId
$shell = Get-CimInstance Win32_Process -Filter "Name='explorer.exe' AND SessionId=$sessionId" | Select-Object -First 1
if (!$shell) { throw 'Cannot identify the pilot desktop session.' }
$desktopSid = (Invoke-CimMethod -InputObject $shell -MethodName GetOwnerSid).Sid
if (!$desktopSid) { throw 'Cannot identify the tray user.' }
foreach ($folder in @('pilot-private','pilot-status')) {
    $subdir = Join-Path $dir $folder
    New-Item -ItemType Directory -Force $subdir | Out-Null
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @('S-1-5-18','S-1-5-32-544')) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    if ($folder -eq 'pilot-status') {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.SecurityIdentifier]::new($desktopSid),'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow'))
    }
    Set-Acl $subdir $acl
}
# Tray: pc-cloud-tray.exe (Go/Win32) thay cho pilot-tray.ps1 cu. Dung tray cu truoc khi chep de
# khong bi khoa file, va xoa script cu khoi thu muc cai.
$trayDest = Join-Path $dir 'pc-cloud-tray.exe'
Stop-ScheduledTask -TaskName 'pc-cloud-tray' -ErrorAction SilentlyContinue
Get-Process -Name 'pc-cloud-tray' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Copy-Item -LiteralPath $TrayExe -Destination $trayDest -Force
Remove-Item -LiteralPath (Join-Path $dir 'pilot-tray.ps1') -Force -ErrorAction SilentlyContinue
$trayAction = New-ScheduledTaskAction -Execute $trayDest -WorkingDirectory $dir
$trayUser = New-ScheduledTaskPrincipal -UserId $desktopSid -LogonType Interactive -RunLevel Limited
$trayTrigger = New-ScheduledTaskTrigger -AtLogOn -User $desktopSid
$traySettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'pc-cloud-tray' -Action $trayAction -Principal $trayUser -Trigger $trayTrigger -Settings $traySettings -Force | Out-Null
Start-ScheduledTask -TaskName 'pc-cloud-tray'

$task = 'pc-agent'
$existing = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $exe -WorkingDirectory $dir
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
# Chep san ra file tam (cham) truoc khi tat task, de khoang agent bi tat chi con mot lenh doi ten.
$staged = "$exe.new"
Copy-Item -LiteralPath $AgentExe -Destination $staged -Force
$registered = $false
try {
    if ($existing) {
        # Tat task truoc khi dung: trigger lap moi phut co the mo lai agent cu giua luc thay file.
        # Register-AgentTask -Force ben duoi tao lai task o trang thai bat.
        Disable-ScheduledTask -InputObject $existing | Out-Null
        Stop-ScheduledTask -InputObject $existing
    }
    # Tien trinh vua bi dung co the con giu file vai giay.
    for ($attempt = 1; ; $attempt++) {
        try { Move-Item -LiteralPath $staged -Destination $exe -Force; break }
        catch { if ($attempt -ge 10) { throw }; Start-Sleep -Seconds 1 }
    }
    Register-AgentTask $task $action $principal $user
    $registered = $true
    Start-ScheduledTask -TaskName $task
} finally {
    # finally chay ca khi bam Ctrl+C: khong bao gio de lai task o trang thai tat.
    if ($existing -and !$registered) {
        Enable-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue | Out-Null
        Start-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
}
Write-Host "PC Agent installed. Log: $dir\agent.log"
Write-Host 'Neu PC chua kich hoat, trinh duyet se mo de dang nhap Discord (hoac bam icon PC Cloud o khay he thong).'
