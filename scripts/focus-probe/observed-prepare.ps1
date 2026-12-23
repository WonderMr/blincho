# Temporary experiment. Runs the desktop preparation while the observer records who is in front.
param([switch]$RestartExplorerOnce, [switch]$AllowUnavailableNotificationArea)
$ErrorActionPreference = 'Stop'
$log = Join-Path $env:RUNNER_TEMP 'prepare-front.tsv'; $stop = Join-Path $env:RUNNER_TEMP 'prepare-front.stop'
$observer = Start-Process pwsh -NoNewWindow -PassThru -ArgumentList '-NoProfile', '-File', (Join-Path $PSScriptRoot 'observe-focus.ps1'), '-Output', $log, '-StopFile', $stop
foreach ($step in 1..100) { if (Test-Path $log) { break }; Start-Sleep -Milliseconds 100 }
try {
    & (Join-Path $PSScriptRoot '../prepare-windows-desktop.ps1') -RestartExplorerOnce:$RestartExplorerOnce -AllowUnavailableNotificationArea:$AllowUnavailableNotificationArea -TimeoutSeconds 20
    Start-Sleep -Seconds 5 # does anything take the foreground back afterwards
} finally {
    Set-Content -Path $stop -Value ''
    [void]$observer.WaitForExit(5000)
    Get-Content $log | ForEach-Object { Write-Host "TIMELINE $_" }
}
