# Kiểm tra task của agent tự chạy lại sau khi chương trình thoát với mã lỗi: lấy đúng hàm
# Register-AgentTask trong install-release.ps1, đăng ký một task giả luôn thoát mã 1 rồi đếm số lần chạy.
# Mất tối đa ~75 giây vì trigger lặp mỗi phút. Cần quyền quản trị (runner Windows có sẵn).
$ErrorActionPreference = 'Stop'
$source = Resolve-Path (Join-Path $PSScriptRoot '../../pc-agent/scripts/install-release.ps1')
$ast = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$null, [ref]$null)
$function = $ast.Find({ $args[0] -is [Management.Automation.Language.FunctionDefinitionAst] -and $args[0].Name -eq 'Register-AgentTask' }, $true)
if (!$function) { throw 'install-release.ps1 không còn hàm Register-AgentTask' }
. ([scriptblock]::Create($function.Extent.Text))

$name = 'pc-agent-restart-test'
$dir = Join-Path ([IO.Path]::GetTempPath()) ('agent-restart-' + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
$runs = Join-Path $dir 'runs.txt'
function Get-RunCount { if (Test-Path -LiteralPath $runs) { @(Get-Content -LiteralPath $runs).Count } else { 0 } }
function Wait-Runs([int]$count, [int]$seconds) {
    $until = (Get-Date).AddSeconds($seconds)
    while ((Get-RunCount) -lt $count) {
        if ((Get-Date) -gt $until) { throw "Chỉ chạy $(Get-RunCount) lần sau $seconds giây, cần $count" }
        Start-Sleep -Milliseconds 500
    }
}
try {
    [IO.File]::WriteAllText((Join-Path $dir 'crash.cmd'), "@echo run>>`"$runs`"`r`n@exit 1`r`n")
    $action = New-ScheduledTaskAction -Execute $env:ComSpec -Argument "/d /c `"$dir\crash.cmd`""
    $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
    Register-AgentTask $name $action $principal ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
    $task = Get-ScheduledTask -TaskName $name
    if (@($task.Triggers).Count -ne 2) { throw "Cần 2 trigger, có $(@($task.Triggers).Count)" }
    if ($task.Settings.MultipleInstances -ne 'IgnoreNew') { throw 'Agent đang chạy thì trigger lặp phải bị bỏ qua' }

    # Máy cài từ bản cũ chỉ có trigger đăng nhập: agent tự thêm trigger lặp, chạy lại thì không thêm nữa.
    Set-ScheduledTask -TaskName $name -Trigger $task.Triggers[0] | Out-Null
    $env:PC_AGENT_TASK = $name
    $script = [IO.File]::ReadAllText((Resolve-Path (Join-Path $PSScriptRoot '../../pc-agent/scripts/restart-trigger.ps1')))
    $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    foreach ($expected in 'added', '') {
        $output = (& $shell -NoProfile -NonInteractive -Command $script | Out-String).Trim()
        $task = Get-ScheduledTask -TaskName $name
        if ($LASTEXITCODE -ne 0 -or $output -ne $expected -or @($task.Triggers).Count -ne 2) {
            throw "restart-trigger.ps1: mã $LASTEXITCODE, in '$output' (cần '$expected'), $(@($task.Triggers).Count) trigger"
        }
    }
    if ($task.Principal.RunLevel -ne 'Highest') { throw 'Thêm trigger làm mất quyền cao nhất của task' }
    Write-Host 'ok  task cũ được thêm trigger lặp đúng một lần'

    Start-ScheduledTask -TaskName $name
    Wait-Runs 1 15
    $before = Get-RunCount
    Wait-Runs ($before + 1) 75
    Write-Host "ok  chương trình thoát mã 1 được chạy lại ($(Get-RunCount) lần)"
} finally {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}
