# Temporary experiment. Prints which window is in front and what else is on the desktop.
# With -Attempts it also checks which ways of coming to the front Windows accepts.
param([Parameter(Mandatory)][string]$Label, [string]$Pictures, [switch]$Attempts)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class DesktopState
{
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint cbSize, dwTime; }
    [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MouseInput mouse; [FieldOffset(0)] public KeyInput key; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public InputUnion data; }
    delegate bool EnumProc(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr window, int index);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr handle, int index, StringBuilder value, int size, out int needed);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr value, int size, out int needed);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
    static string Integrity(uint process)
    {
        IntPtr handle = OpenProcess(0x1000, false, process), token = IntPtr.Zero, buffer = IntPtr.Zero;
        if (handle == IntPtr.Zero) return "unreadable";
        try
        {
            if (!OpenProcessToken(handle, 8, out token)) return "unreadable";
            int needed; GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);
            buffer = Marshal.AllocHGlobal(needed);
            if (!GetTokenInformation(token, 25, buffer, needed, out needed)) return "unreadable";
            IntPtr sid = Marshal.ReadIntPtr(buffer);
            int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
            return "0x" + Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1))).ToString("X");
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            if (token != IntPtr.Zero) CloseHandle(token);
            CloseHandle(handle);
        }
    }
    public static string Describe(IntPtr window)
    {
        if (window == IntPtr.Zero) return "none";
        uint process; uint thread = GetWindowThreadProcessId(window, out process);
        var name = new StringBuilder(256); GetClassNameW(window, name, 256);
        var title = new StringBuilder(256); GetWindowTextW(window, title, 256);
        Rect r; GetWindowRect(window, out r);
        string program = "?";
        try { program = System.Diagnostics.Process.GetProcessById((int)process).ProcessName; } catch { }
        return "0x" + window.ToInt64().ToString("X") + " " + program + " pid=" + process + " tid=" + thread + " class=" + name
            + " title=\"" + title + "\" rect=" + r.L + "," + r.T + "," + r.R + "," + r.B
            + " style=0x" + GetWindowLongPtr(window, -16).ToInt64().ToString("X") + " ex=0x" + GetWindowLongPtr(window, -20).ToInt64().ToString("X")
            + " minimized=" + IsIconic(window) + " hung=" + IsHungAppWindow(window) + " integrity=" + Integrity(process);
    }
    public static string[] Visible()
    {
        var found = new List<string>();
        EnumWindows((window, data) => { if (IsWindowVisible(window)) found.Add(Describe(window)); return found.Count < 40; }, IntPtr.Zero);
        return found.ToArray();
    }
    public static string InputDesktop()
    {
        IntPtr desktop = OpenInputDesktop(0, false, 1);
        if (desktop == IntPtr.Zero) return "unavailable error=" + Marshal.GetLastWin32Error();
        var name = new StringBuilder(128); int needed;
        GetUserObjectInformationW(desktop, 2, name, 256, out needed);
        CloseDesktop(desktop);
        return name.ToString();
    }
    public static uint IdleMilliseconds()
    {
        var info = new LastInput(); info.cbSize = (uint)Marshal.SizeOf(typeof(LastInput));
        GetLastInputInfo(ref info);
        return unchecked((uint)Environment.TickCount - info.dwTime);
    }
    public static string PressAlt()
    {
        var inputs = new Input[2];
        inputs[0].type = 1; inputs[0].data.key.vk = 0xA4; inputs[0].data.key.scan = 0x38; inputs[0].data.key.flags = 1;
        inputs[1] = inputs[0]; inputs[1].data.key.flags = 3;
        uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(Input)));
        return "sent=" + sent + " error=" + Marshal.GetLastWin32Error();
    }
    public static string PressKey(ushort key)
    {
        var inputs = new Input[2];
        inputs[0].type = 1; inputs[0].data.key.vk = key;
        inputs[1] = inputs[0]; inputs[1].data.key.flags = 2;
        uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(Input)));
        return "sent=" + sent + " error=" + Marshal.GetLastWin32Error();
    }
    public static string Click(int x, int y)
    {
        bool moved = SetCursorPos(x, y);
        var inputs = new Input[2];
        inputs[0].data.mouse.flags = 2; inputs[1].data.mouse.flags = 4;
        uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(Input)));
        return "moved=" + moved + " sent=" + sent + " error=" + Marshal.GetLastWin32Error();
    }
}
'@
$front = [DesktopState]::GetForegroundWindow()
Write-Host "STATE $Label input-desktop=$([DesktopState]::InputDesktop()) idle-ms=$([DesktopState]::IdleMilliseconds()) own-integrity-pid=$PID"
Write-Host "STATE $Label front=$([DesktopState]::Describe($front))"
foreach ($line in [DesktopState]::Visible()) { Write-Host "STATE $Label window $line" }
if ($Pictures) {
    try {
        Add-Type -AssemblyName System.Windows.Forms, System.Drawing
        New-Item -ItemType Directory -Force -Path $Pictures | Out-Null
        $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $bitmap = [System.Drawing.Bitmap]::new($area.Width, $area.Height)
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $graphics.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
        $bitmap.Save((Join-Path $Pictures "$Label.png"), [System.Drawing.Imaging.ImageFormat]::Png)
        $graphics.Dispose(); $bitmap.Dispose()
    } catch { Write-Host "STATE $Label picture failed: $($_.Exception.Message)" }
}
if (-not $Attempts) { return }
# The same calls that the application's window library makes, then what a user's click does.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = [System.Windows.Forms.Form]::new()
$form.Text = 'Focus attempt'; $form.StartPosition = 'Manual'; $form.Location = [System.Drawing.Point]::new(300, 200)
$form.Size = [System.Drawing.Size]::new(400, 300)
function Wait-Messages { foreach ($step in 1..20) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 25 } }
function Write-Attempt([string]$Name, [string]$Detail) {
    Wait-Messages
    $now = [DesktopState]::GetForegroundWindow()
    $script:inFront = $now -eq $form.Handle
    Write-Host "ATTEMPT $Label $Name inFront=$script:inFront $Detail front=$([DesktopState]::Describe($now))"
}
$SW_SHOWNOACTIVATE = 4; $SW_MINIMIZE = 6
[void][DesktopState]::ShowWindow($form.Handle, $SW_SHOWNOACTIVATE)
Write-Attempt 'shown-without-activation' ''
if (-not $inFront) { $ok = [DesktopState]::SetForegroundWindow($form.Handle); Write-Attempt 'plain' "returned=$ok" }
if (-not $inFront) { $alt = [DesktopState]::PressAlt(); $ok = [DesktopState]::SetForegroundWindow($form.Handle); Write-Attempt 'alt' "$alt returned=$ok" }
if (-not $inFront) { $click = [DesktopState]::Click(500, 350); Write-Attempt 'click' $click }
if (-not $inFront) {
    $blocker = [DesktopState]::GetForegroundWindow()
    $hidden = [DesktopState]::ShowWindow($blocker, $SW_MINIMIZE); Wait-Messages
    $ok = [DesktopState]::SetForegroundWindow($form.Handle); Write-Attempt 'minimize-front-window' "minimized=$hidden returned=$ok"
}
$form.Close(); $form.Dispose()
