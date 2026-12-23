# Them trigger lap moi phut cho task agent da cai tu ban cu (xem Register-AgentTask trong install-release.ps1).
# Cap nhat tu xa chi thay file exe, khong tao lai task, nen agent chay script nay moi lan khoi dong.
# Da co trigger lap thi khong lam gi. Chi doi trigger, giu nguyen tai khoan, lenh va trang thai bat/tat.
$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask -TaskName $env:PC_AGENT_TASK
if ($task.Triggers | Where-Object { $_.Repetition -and $_.Repetition.Interval }) { return }
$repeat = New-ScheduledTaskTrigger -Once -At ([DateTime]'2020-01-01') -RepetitionInterval (New-TimeSpan -Minutes 1)
$task.Settings.MultipleInstances = 'IgnoreNew'
Set-ScheduledTask -TaskName $task.TaskName -Trigger (@($task.Triggers) + $repeat) -Settings $task.Settings | Out-Null
'added'
