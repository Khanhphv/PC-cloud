param([int]$AgentPID, [string]$Stage, [long]$Job, [switch]$Schedule)
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$exe = Join-Path $dir 'pc-agent.exe'
$backup = Join-Path $dir 'pc-agent.previous.exe'
$rejected = Join-Path $dir 'pc-agent.rejected.exe'
$ready = Join-Path $dir 'update-ready.txt'
$pending = Join-Path $dir 'update-pending.txt'
$failure = Join-Path $dir 'update-failed.txt'
$task = 'pc-agent'
$updateTask = 'pc-agent-update'
if ($Schedule) {
    # A separate scheduled task survives exit of the agent's Task Scheduler job.
    $agentTask = Get-ScheduledTask -TaskName $task
    $existingUpdate = Get-ScheduledTask -TaskName $updateTask -ErrorAction SilentlyContinue
    if ($existingUpdate -and $existingUpdate.State -eq 'Running') { throw 'An update task is already running' }
    $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -AgentPID {1} -Stage "{2}" -Job {3}' -f $PSCommandPath, $AgentPID, $Stage, $Job
    $action = New-ScheduledTaskAction -Execute $shell -Argument $arguments -WorkingDirectory $dir
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::FromMinutes(3)) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $updateTask -Action $action -Principal $agentTask.Principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $updateTask
    return
}
# Dung het moi ban dang chay roi moi mo lai. Trigger lap moi phut co the da mo agent (cu hoac moi) ngay
# truoc do, khi ay Start-ScheduledTask bi IgnoreNew bo qua ma khong bao loi va ban cu chay tiep.
function Restart-Agent {
    Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
    for ($i = 0; $i -lt 20 -and (Get-ScheduledTask -TaskName $task).State -eq 'Running'; $i++) { Start-Sleep -Milliseconds 500 }
    Start-ScheduledTask -TaskName $task
}
$swapped = $false
$confirmed = $false
try {
    $old = Get-Process -Id $AgentPID -ErrorAction SilentlyContinue
    if ($old -and !$old.WaitForExit(20000)) { throw 'Agent did not exit' }
    Remove-Item $ready -Force -ErrorAction SilentlyContinue
    [IO.File]::WriteAllText($pending, [string]$Job)
    [IO.File]::Replace($Stage, $exe, $backup)
    $swapped = $true
    Restart-Agent
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ((Test-Path -LiteralPath $ready) -and ([IO.File]::ReadAllText($ready).Trim() -eq [string]$Job)) {
            $confirmed = $true
            break
        }
        Start-Sleep -Seconds 2
    }
    if (!$confirmed) { throw 'Agent did not reconnect' }
    Remove-Item $backup, $failure -Force -ErrorAction SilentlyContinue
} catch {
    Add-Content -LiteralPath (Join-Path $dir 'update.log') -Value "$([DateTime]::UtcNow) $_"
    [IO.File]::WriteAllText($failure, [string]$Job)
    if ($swapped) {
        Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
        $restored = $false
        for ($attempt = 0; $attempt -lt 10; $attempt++) {
            try {
                [IO.File]::Replace($backup, $exe, $rejected)
                $restored = $true
                break
            } catch { Start-Sleep -Seconds 1 }
        }
        if (!$restored) { throw 'Could not restore previous agent executable' }
        Restart-Agent
        Remove-Item $rejected -Force -ErrorAction SilentlyContinue
    } else {
        Start-ScheduledTask -TaskName $task
    }
} finally {
    Remove-Item $ready, $pending, $Stage, $PSCommandPath -Force -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $updateTask -Confirm:$false -ErrorAction SilentlyContinue
}
