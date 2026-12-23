# Temporary experiment. Closes the first-run page, then tries each way of leaving the Start menu
# that Windows opens instead. Start is opened again with the Windows key before each way.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'desktop-state.ps1') -Label before-ways
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$startMenu = 'SearchHost', 'StartMenuExperienceHost'
function Get-FrontName {
    $text = [DesktopState]::Describe([DesktopState]::GetForegroundWindow())
    if ($text -eq 'none') { 'none' } else { $text.Split(' ')[1] }
}
function Wait-StartMenu([int]$Seconds) {
    $until = [DateTime]::UtcNow.AddSeconds($Seconds)
    while ([DateTime]::UtcNow -lt $until) {
        if ((Get-FrontName) -in $startMenu) { return $true }
        Start-Sleep -Milliseconds 100
    }
    return $false
}
function Test-Window {
    $form = [System.Windows.Forms.Form]@{ Text = 'Way probe'; ShowInTaskbar = $false }
    try {
        $form.Show()
        $returned = [DesktopState]::SetForegroundWindow($form.Handle)
        foreach ($step in 1..20) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 25 }
        "returned=$returned inFront=$([DesktopState]::GetForegroundWindow() -eq $form.Handle)"
    } finally { $form.Dispose() }
}
Get-Process -Name WWAHost -ErrorAction SilentlyContinue | Stop-Process -Force
Write-Host "WAY opened-by-windows=$(Wait-StartMenu 10) front=$(Get-FrontName)"
$ways = [ordered]@{
    'nothing'       = { '' }
    'alt'           = { [DesktopState]::PressAlt() }
    'escape'        = { [DesktopState]::PressKey(0x1B) }
    'click-outside' = { [DesktopState]::Click(5, 600) }
    'windows-key'   = { [DesktopState]::PressKey(0x5B) }
    'stop-process'  = { Get-Process -Name $startMenu -ErrorAction SilentlyContinue | Stop-Process -Force; '' }
}
foreach ($way in $ways.GetEnumerator()) {
    $open = Wait-StartMenu 1
    if (-not $open) { [void][DesktopState]::PressKey(0x5B); $open = Wait-StartMenu 5 }
    $detail = & $way.Value
    Start-Sleep -Milliseconds 700
    $after = Get-FrontName
    Write-Host "WAY $($way.Key) startWasOpen=$open $detail frontAfter=$after window: $(Test-Window)"
}
# Leave the Start menu open for the next step, which runs the Blincho smoke over it.
if (-not (Wait-StartMenu 1)) { [void][DesktopState]::PressKey(0x5B) }
Write-Host "WAY left-open=$(Wait-StartMenu 5) front=$(Get-FrontName)"
