param(
    [ValidateRange(1, 300)]
    [int]$TimeoutSeconds = 60,
    [switch]$RestartExplorerOnce,
    [switch]$AllowUnavailableNotificationArea
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Windows desktop preparation requires Windows.' }
if ($RestartExplorerOnce -and $env:GITHUB_ACTIONS -ne 'true') {
    throw 'Explorer restart is limited to the disposable GitHub Actions machine.'
}
if ($AllowUnavailableNotificationArea -and
    ($env:GITHUB_ACTIONS -ne 'true' -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'Arm64')) {
    throw 'Unavailable notification-area diagnostics are limited to the GitHub Actions ARM64 image.'
}

# Every invocation supersedes a previous preflight. A recovered notification area
# must not leave an earlier unavailable classification in later smoke steps.
foreach ($name in 'BLINCHO_WINDOWS_NOTIFICATION_AREA_PROOF', 'BLINCHO_WINDOWS_NOTIFICATION_AREA_PROOF_SHA256', 'BLINCHO_WINDOWS_DESKTOP_SESSION_ID') {
    [Environment]::SetEnvironmentVariable($name, '', 'Process')
    if ($env:GITHUB_ACTIONS -eq 'true' -and $env:GITHUB_ENV) {
        [IO.File]::AppendAllText($env:GITHUB_ENV, "$name=`n", [Text.UTF8Encoding]::new($false))
    }
}

# Explorer can exist before its notification area accepts icons. Probe the actual
# add/tooltip-update/delete operations used by tray-icon before running GUI tests.
# https://learn.microsoft.com/windows/win32/api/shellapi/nf-shellapi-shell_notifyiconw
if (-not ('Blincho.WindowsDesktopProbe' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace Blincho
{
    public static class WindowsDesktopProbe
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct NotifyIconData
        {
            public uint cbSize;
            public IntPtr hWnd;
            public uint uID, uFlags, uCallbackMessage;
            public IntPtr hIcon;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
            public uint dwState, dwStateMask;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
            public uint uVersion;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
            public uint dwInfoFlags;
            public Guid guidItem;
            public IntPtr hBalloonIcon;
        }

        [DllImport("user32.dll", ExactSpelling = true)]
        public static extern IntPtr GetShellWindow();
        [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        public static extern IntPtr FindWindowW(string className, string windowName);
        [DllImport("user32.dll", ExactSpelling = true)]
        public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
        [DllImport("user32.dll", ExactSpelling = true)]
        public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll", ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        public static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll", ExactSpelling = true)]
        private static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);

        public static void PressEscape()
        {
            keybd_event(0x1B, 0x01, 0, UIntPtr.Zero);
            keybd_event(0x1B, 0x01, 2, UIntPtr.Zero); // KEYEVENTF_KEYUP
        }
        [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern IntPtr CreateWindowExW(uint exStyle, string className,
            string title, uint style, int x, int y, int width, int height,
            IntPtr parent, IntPtr menu, IntPtr instance, IntPtr parameter);
        [DllImport("user32.dll", ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DestroyWindow(IntPtr window);
        [DllImport("user32.dll", ExactSpelling = true, SetLastError = true)]
        private static extern IntPtr LoadIconW(IntPtr instance, IntPtr name);
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool Shell_NotifyIconW(uint message, ref NotifyIconData data);

        public static string ProbeTray()
        {
            // STATIC is a predefined window class. WS_EX_TOOLWINDOW and the lack
            // of WS_VISIBLE keep the temporary owner window off the taskbar.
            IntPtr window = CreateWindowExW(0x80, "STATIC", "Blincho CI shell probe", 0,
                0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (window == IntPtr.Zero)
                return "CreateWindowExW failed: " + Marshal.GetLastWin32Error();
            try
            {
                // IDI_APPLICATION is a shared system icon, so do not destroy it.
                IntPtr icon = LoadIconW(IntPtr.Zero, new IntPtr(32512));
                if (icon == IntPtr.Zero)
                    return "LoadIconW failed: " + Marshal.GetLastWin32Error();
                var data = new NotifyIconData {
                    cbSize = (uint)Marshal.SizeOf(typeof(NotifyIconData)),
                    hWnd = window, uID = 1, uFlags = 0x2 | 0x4, hIcon = icon,
                    szTip = "Blincho CI shell probe", szInfo = "", szInfoTitle = ""
                };
                // Shell_NotifyIcon documents a BOOL result, not GetLastError.
                if (!Shell_NotifyIconW(0, ref data)) return "NIM_ADD returned false";
                string failure = null;
                try
                {
                    data.uFlags = 0x4; // NIF_TIP, matching tray-icon::set_tooltip
                    data.szTip = "Blincho CI shell probe updated";
                    if (!Shell_NotifyIconW(1, ref data)) failure = "NIM_MODIFY returned false";
                }
                finally
                {
                    if (!Shell_NotifyIconW(2, ref data))
                        failure = (failure == null ? "" : failure + "; ") + "NIM_DELETE returned false";
                }
                return failure;
            }
            finally { DestroyWindow(window); }
        }
    }
}
'@
}

function Test-ForegroundAvailable {
    Add-Type -AssemblyName System.Windows.Forms
    $form = [System.Windows.Forms.Form]@{ Text = 'Blincho CI foreground probe'; ShowInTaskbar = $false }
    try {
        $form.Show()
        foreach ($attempt in 1..20) {
            [void][Blincho.WindowsDesktopProbe]::SetForegroundWindow($form.Handle)
            [System.Windows.Forms.Application]::DoEvents()
            if ([Blincho.WindowsDesktopProbe]::GetForegroundWindow() -eq $form.Handle) { return $true }
            Start-Sleep -Milliseconds 50
        }
        return $false
    } finally { $form.Dispose() }
}

# The Windows 11 ARM64 image signs in with the first-run privacy page open. That full-screen system
# page (WWAHost) keeps the foreground from every other window, even after a mouse click. When it
# closes, Windows opens the Start menu, which refuses other windows too. Close whichever of them is
# in front, then require that an ordinary window can come to the front: otherwise the focus checks
# of the smoke tests would report the machine, not Blincho.
function Confirm-ForegroundAvailable {
    if ($env:GITHUB_ACTIONS -ne 'true') { return }
    $foregroundDeadline = [DateTime]::UtcNow.AddSeconds(20)
    $successesInRow = 0
    while ($true) {
        # The Start menu opens a moment after the page closes, so one success is not enough.
        $successesInRow = if (Test-ForegroundAvailable) { $successesInRow + 1 } else { 0 }
        if ($successesInRow -eq 3) {
            Write-Host 'Windows desktop lets an ordinary window come to the front.'
            return
        }
        if ($successesInRow -eq 0) {
            $blockingProcessId = [uint32]0
            [void][Blincho.WindowsDesktopProbe]::GetWindowThreadProcessId([Blincho.WindowsDesktopProbe]::GetForegroundWindow(), [ref]$blockingProcessId)
            $blockingName = @(Get-Process -Id $blockingProcessId -ErrorAction SilentlyContinue | ForEach-Object { $_.ProcessName }) -join ','
            if ([DateTime]::UtcNow -ge $foregroundDeadline) {
                throw "Windows desktop does not let any window come to the front. The foreground belongs to process $blockingProcessId ($blockingName)."
            }
            if ($blockingName -eq 'WWAHost') {
                Write-Host "Closing the Windows first-run page, process $blockingProcessId."
                Stop-Process -Id $blockingProcessId -Force -ErrorAction SilentlyContinue
            } elseif ($blockingName -in 'SearchHost', 'StartMenuExperienceHost') {
                Write-Host "Closing the Start menu, process $blockingProcessId."
                [Blincho.WindowsDesktopProbe]::PressEscape()
            }
        }
        Start-Sleep -Milliseconds 500
    }
}

$sessionId = (Get-Process -Id $PID).SessionId
Write-Host "Windows desktop: session=$sessionId name=$env:SESSIONNAME interactive=$([Environment]::UserInteractive) architecture=$([Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture)"
$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
$startedExplorer = $false
$restartedExplorer = $false
$startedAt = [DateTime]::UtcNow
$previousState = ''
do {
    $allExplorers = @(Get-Process -Name explorer -ErrorAction SilentlyContinue)
    $explorers = @($allExplorers | Where-Object { $_.SessionId -eq $sessionId })
    $shellWindow = [Blincho.WindowsDesktopProbe]::GetShellWindow()
    $taskbarWindow = [Blincho.WindowsDesktopProbe]::FindWindowW('Shell_TrayWnd', $null)
    $taskbarProcessId = [uint32]0
    [void][Blincho.WindowsDesktopProbe]::GetWindowThreadProcessId($taskbarWindow, [ref]$taskbarProcessId)
    $explorerDetails = ($allExplorers | ForEach-Object { "$($_.Id)@$($_.SessionId)" }) -join ','
    $failure = 'Waiting for Explorer and its taskbar in the runner session'
    if ($shellWindow -ne [IntPtr]::Zero -and $taskbarWindow -ne [IntPtr]::Zero -and
        @($explorers | ForEach-Object { $_.Id }) -contains $taskbarProcessId) {
        $failure = [Blincho.WindowsDesktopProbe]::ProbeTray()
        if ($null -eq $failure) {
            Confirm-ForegroundAvailable
            Write-Host "Windows desktop ready: session=$sessionId explorer=$taskbarProcessId; Shell_NotifyIcon NIM_ADD, NIM_MODIFY and NIM_DELETE succeeded."
            return
        }
    }
    $state = 'explorer={0} shell=0x{1:X} taskbar=0x{2:X} taskbarProcess={3}; {4}' -f
        $explorerDetails, $shellWindow.ToInt64(), $taskbarWindow.ToInt64(), $taskbarProcessId, $failure
    if ($state -ne $previousState) { Write-Host $state; $previousState = $state }
    if (-not $startedExplorer -and $explorers.Count -eq 0) {
        Write-Host "Starting Explorer in runner session $sessionId."
        Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe')
        $startedExplorer = $true
    }
    if ($RestartExplorerOnce -and -not $restartedExplorer -and
        $failure -eq 'NIM_ADD returned false' -and $taskbarProcessId -ne 0 -and
        ([DateTime]::UtcNow - $startedAt).TotalSeconds -ge 10) {
        Write-Host "Restarting Explorer $taskbarProcessId in disposable runner session $sessionId after notification-area rejection."
        Stop-Process -Id $taskbarProcessId -Force
        Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe')
        $restartedExplorer = $true
        $startedExplorer = $true
    }
    Start-Sleep -Seconds 2
} while ([DateTime]::UtcNow -lt $deadline)
if ($AllowUnavailableNotificationArea -and $failure -eq 'NIM_ADD returned false' -and
    $shellWindow -ne [IntPtr]::Zero -and $taskbarWindow -ne [IntPtr]::Zero -and
    @($explorers | ForEach-Object { $_.Id }) -contains $taskbarProcessId) {
    $sdkOutput = @(& (Join-Path $PSScriptRoot 'diagnose-windows-tray.ps1') | Tee-Object -Variable sdkLines)
    foreach ($line in $sdkOutput) { if ($line -is [string]) { Write-Host $line } }
    $sdkText = ($sdkLines | ForEach-Object { $_.ToString() }) -join "`n"
    $sdkText = $sdkText.Replace("`r", '')
    $layout = [regex]::Matches($sdkText, '(?m)^SDK pointer=8 size=976 hwnd=8 icon=32 tip=40 guid=952 balloon=968$')
    $taskbar = [regex]::Matches($sdkText, '(?m)^taskbar=((?:0x)?[A-Fa-f0-9]+) pid=(\d+) tid=(\d+) responsive=1 response=0 messagingError=0$')
    if ($layout.Count -ne 1 -or $taskbar.Count -ne 1 -or
        [Convert]::ToUInt64($taskbar[0].Groups[1].Value.Replace('0x', ''), 16) -eq 0 -or
        [uint32]$taskbar[0].Groups[2].Value -ne $taskbarProcessId -or
        [uint32]$taskbar[0].Groups[3].Value -eq 0 -or
        [regex]::Matches($sdkText, '(?m)^STA initialization=0000000[01]$').Count -ne 1) {
        throw 'ARM64 notification-area exception requires matching native SDK layout and a responsive taskbar.'
    }
    foreach ($variant in 'A-static-no-message', 'A2-static-message', 'B-registered-message', 'C-registered-message-STA') {
        $flags = if ($variant -eq 'A-static-no-message') { 6 } else { 7 }
        $callback = if ($variant -eq 'A-static-no-message') { 0 } else { 6002 }
        $initial = [regex]::Matches($sdkText, "(?m)^$variant window=((?:0x)?[A-Fa-f0-9]+) flags=$flags callback=$callback add=0 durationMs=\d+$")
        if ($initial.Count -ne 1 -or
            [Convert]::ToUInt64($initial[0].Groups[1].Value.Replace('0x', ''), 16) -eq 0 -or
            [regex]::Matches($sdkText, "(?m)^$variant addAfterPump=0$").Count -ne 1 -or
            [regex]::Matches($sdkText, "(?m)^$variant .+$").Count -ne 2) {
            throw "ARM64 notification-area exception requires native SDK rejection for $variant."
        }
    }
    if (-not $env:RUNNER_TEMP -or -not $env:GITHUB_ENV -or -not $env:COMPUTERNAME -or
        -not $env:GITHUB_RUN_ID -or -not $env:GITHUB_RUN_ATTEMPT -or -not $env:GITHUB_JOB -or -not $env:GITHUB_SHA) {
        throw 'ARM64 notification-area exception requires a complete same-job proof handoff.'
    }
    $proof = [ordered]@{
        schemaVersion = 1; classification = 'unavailable'; probe = 'native-windows-sdk'; architecture = 'arm64'
        generatedAt = [DateTime]::UtcNow.ToString('o'); machine = $env:COMPUTERNAME
        sessionId = $sessionId; taskbarProcessId = $taskbarProcessId
        github = [ordered]@{ runId = $env:GITHUB_RUN_ID; runAttempt = $env:GITHUB_RUN_ATTEMPT; job = $env:GITHUB_JOB; sha = $env:GITHUB_SHA }
        sourceHashes = [ordered]@{
            sdkProbe = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot 'windows-tray-sdk-probe.cpp')).Hash.ToLowerInvariant()
            sdkDiagnostic = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot 'diagnose-windows-tray.ps1')).Hash.ToLowerInvariant()
            desktopPreparation = (Get-FileHash -Algorithm SHA256 -LiteralPath $PSCommandPath).Hash.ToLowerInvariant()
        }
        sdkOutput = $sdkText
    }
    $proofPath = Join-Path $env:RUNNER_TEMP ('blincho-notification-area-proof-' + [Guid]::NewGuid() + '.json')
    [IO.File]::WriteAllText($proofPath, ($proof | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
    $proofHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $proofPath).Hash.ToLowerInvariant()
    $handoff = "BLINCHO_WINDOWS_NOTIFICATION_AREA_PROOF=$proofPath`nBLINCHO_WINDOWS_NOTIFICATION_AREA_PROOF_SHA256=$proofHash`nBLINCHO_WINDOWS_DESKTOP_SESSION_ID=$sessionId`n"
    [IO.File]::AppendAllText($env:GITHUB_ENV, $handoff, [Text.UTF8Encoding]::new($false))
    Write-Warning "ARM64 CI notification area rejected NIM_ADD, independently confirmed by the SDK in this same machine. Notification-area display remains unverified. Real application renderer, history, timer and package checks still run. $previousState"
    Confirm-ForegroundAvailable
    return
}
throw "Windows desktop was not ready within $TimeoutSeconds seconds: $previousState"
