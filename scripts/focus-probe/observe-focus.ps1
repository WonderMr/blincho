# Temporary experiment. Records every change of the real foreground window and of
# the window that holds keyboard focus. It only reads state and never sets focus.
param([Parameter(Mandatory)][string]$Output, [Parameter(Mandatory)][string]$StopFile)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class FocusObserver
{
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct GuiThreadInfo {
        public int cbSize, flags; public IntPtr active, focus, capture, menuOwner, moveSize, caret; public Rect rect; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool SystemParametersInfoW(uint action, uint a, ref uint value, uint flags);
    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint period);
    static string Describe(IntPtr window)
    {
        if (window == IntPtr.Zero) return "none";
        uint process; GetWindowThreadProcessId(window, out process);
        var name = new StringBuilder(256); GetClassNameW(window, name, 256);
        string program = "?";
        try { program = System.Diagnostics.Process.GetProcessById((int)process).ProcessName; } catch { }
        return "0x" + window.ToInt64().ToString("X") + " pid=" + process + " " + program + " class=" + name;
    }
    public static void Run(string output, string stopFile)
    {
        timeBeginPeriod(1);
        uint timeout = 0; SystemParametersInfoW(0x2000, 0, ref timeout, 0);
        using (var writer = new StreamWriter(output) { AutoFlush = true })
        {
            writer.WriteLine(DateTime.UtcNow.ToString("o") + "\tlock-timeout\t" + timeout);
            IntPtr front = new IntPtr(-1), focus = new IntPtr(-1);
            for (int count = 0; ; count++)
            {
                if (count % 200 == 0 && File.Exists(stopFile)) return;
                IntPtr now = GetForegroundWindow();
                var info = new GuiThreadInfo(); info.cbSize = Marshal.SizeOf(typeof(GuiThreadInfo));
                IntPtr key = GetGUIThreadInfo(0, ref info) ? info.focus : IntPtr.Zero;
                if (now != front || key != focus)
                {
                    front = now; focus = key;
                    writer.WriteLine(DateTime.UtcNow.ToString("o") + "\tfocus\tfront=" + Describe(now) + "\tkeyboard=" + Describe(key));
                }
                Thread.Sleep(1);
            }
        }
    }
}
'@
[FocusObserver]::Run($Output, $StopFile)
