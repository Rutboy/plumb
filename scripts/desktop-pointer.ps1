# Windows desktop smoke. Use OS input so Chromium cannot intercept and replay
# the drag over CDP, bypassing WebView2's registered OLE drop target.
param([int]$AppId, [string]$ExplorerSource, [int]$DropX, [int]$DropY)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Pointer {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int x, y; }
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, IntPtr ignored);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint caller, uint target, bool attach);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
}
'@
[void][Pointer]::SetProcessDPIAware()
$window = (Get-Process -Id $AppId).MainWindowHandle
if (!$window) { throw 'No Plumb window' }
if ($ExplorerSource) {
    & "$PSScriptRoot/transfer-explorer.ps1" $AppId $ExplorerSource $DropX $DropY
    return
}
[void][Pointer]::SetForegroundWindow($window)
for ($attempt=0; $attempt -lt 4 -and [Pointer]::GetForegroundWindow() -ne $window; $attempt++) {
    [void][Pointer]::SetWindowPos($window, [IntPtr](-1),0,0,0,0,3)
    Start-Sleep -Milliseconds 180
    $title = New-Object Pointer+Point
    $title.x = 100
    $title.y = -10
    if ([Pointer]::ClientToScreen($window, [ref]$title) -and
        [Pointer]::WindowFromPoint($title) -eq $window -and
        [Pointer]::SetCursorPos($title.x,$title.y)) {
        [Pointer]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
        [Pointer]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
    }
    Start-Sleep -Milliseconds 300
    [void][Pointer]::SetWindowPos($window, [IntPtr](-2),0,0,0,0,3)
}
$down = $false
$escapeDown = $false
try {
    while ($null -ne ($line = [Console]::ReadLine())) {
        $command = $line | ConvertFrom-Json
        if ([Pointer]::GetForegroundWindow() -ne $window) { throw 'Plumb lost foreground' }
        foreach ($point in $command.points) {
            $p = New-Object Pointer+Point
            $p.x = $point.x
            $p.y = $point.y
            if (![Pointer]::ClientToScreen($window, [ref]$p) -or
                [Pointer]::GetAncestor([Pointer]::WindowFromPoint($p), 2) -ne $window) {
                throw 'Pointer target outside Plumb'
            }
            if (![Pointer]::SetCursorPos($p.x, $p.y)) { throw 'Cannot move pointer' }
            Start-Sleep -Milliseconds 24
        }
        if ($command.action -eq 'down') {
            [Pointer]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
            $down = $true
        }
        if ($command.action -eq 'link') {
            # Ctrl+K must be handled by the active editor, not global search.
            [Pointer]::keybd_event(17, 0, 0, [UIntPtr]::Zero)
            [Pointer]::keybd_event(75, 0, 0, [UIntPtr]::Zero)
            [Pointer]::keybd_event(75, 0, 2, [UIntPtr]::Zero)
            [Pointer]::keybd_event(17, 0, 2, [UIntPtr]::Zero)
        }
        if ($command.action -eq 'cancel') {
            # Keep Escape pressed until WebView2 acknowledges the cancelled drag.
            [Pointer]::keybd_event(27, 0, 0, [UIntPtr]::Zero)
            $escapeDown = $true
        }
        if ($command.action -eq 'up') {
            [Pointer]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
            $down = $false
            if ($escapeDown) {
                [Pointer]::keybd_event(27, 0, 2, [UIntPtr]::Zero)
                $escapeDown = $false
            }
        }
        [Console]::WriteLine('ok')
    }
} finally {
    if ($down) { [Pointer]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) }
    if ($escapeDown) { [Pointer]::keybd_event(27, 0, 2, [UIntPtr]::Zero) }
}
