# Register the dashboard guard as a scheduled task (survives reboot / logout).
# Run as Administrator: right-click -> Run with PowerShell (as admin), or from an elevated prompt.
$ErrorActionPreference = 'Stop'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host '[ERROR] Administrator rights required. Right-click and run as administrator.' -ForegroundColor Red
    exit 1
}

$base = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $base 'guard_services.py'

$py = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $py) { Write-Host '[ERROR] python not found in PATH.' -ForegroundColor Red; exit 1 }
if (-not (Test-Path $script)) { Write-Host "[ERROR] missing $script" -ForegroundColor Red; exit 1 }

$taskName = 'ASIN_Dashboard_Guard'
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

$action = New-ScheduledTaskAction -Execute $py -Argument ('"' + $script + '"')
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Settings $settings -Description 'Keep ASIN dashboards 8787/8788/8790 alive' -Force | Out-Null

Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 2

$state = (Get-ScheduledTask -TaskName $taskName).State
Write-Host ''
Write-Host "Task '$taskName' state = $state" -ForegroundColor Green
Write-Host "python = $py"
Write-Host "script = $script"
Write-Host ''
Write-Host 'The guard will restart any dashboard service that dies, every 20s.'
Write-Host 'Log: ' (Join-Path $base 'guard.log')
