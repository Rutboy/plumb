# Called by desktop-pointer.ps1 for one synthetic item on an interactive desktop.
param([int]$AppId, [string]$Folder, [int]$X, [int]$Y)
$ErrorActionPreference = 'Stop'
$app = Get-Process -Id $AppId
if (!$app.MainWindowHandle -or $app.Path -ne $env:PLUMB_TEST_INSTALL -or
    !(Test-Path -LiteralPath (Join-Path $env:PLUMB_TEST_LIBRARY '.plumb-smoke-profile'))) { throw 'Expected isolated Plumb' }
$window = $app.MainWindowHandle
$parent = (Resolve-Path '.tooling/desktop-smoke').Path
$folderInfo = Get-Item -LiteralPath $Folder
$files = @(Get-ChildItem -LiteralPath $Folder -Force)
if ($folderInfo.Parent.FullName -ne $parent -or $folderInfo.Name -notmatch '^test-[a-f0-9-]{36}$' -or
    $folderInfo.LinkType -or $files.Count -ne 1 -or $files[0].Name -notlike 'PlumbProbe-*' -or $files[0].LinkType) {
    throw 'Expected a single synthetic item'
}
Add-Type -AssemblyName System.Windows.Forms, UIAutomationClient, UIAutomationTypes
[void][Pointer]::SetThreadDpiAwarenessContext([IntPtr](-4))
function Set-ProbeForeground([IntPtr]$Handle) {
    # Associate input queues only during activation. Never send keys to an unrelated window.
    $caller = [Pointer]::GetCurrentThreadId()
    $front = [Pointer]::GetWindowThreadProcessId([Pointer]::GetForegroundWindow(), [IntPtr]::Zero)
    $attached = [Pointer]::AttachThreadInput($caller, $front, $true)
    try { [void][Pointer]::SetForegroundWindow($Handle) }
    finally { if ($attached) { [void][Pointer]::AttachThreadInput($caller, $front, $false) } }
}
function Get-RootAt($Point) {
    [Pointer]::GetAncestor([Pointer]::WindowFromPoint($Point), 2)
}
function Test-CursorAt($Point) {
    $pos = [Windows.Forms.Cursor]::Position
    $pos.X -eq $Point.x -and $pos.Y -eq $Point.y
}
$original = [Pointer]::GetForegroundWindow()
$cursor = [Windows.Forms.Cursor]::Position
$shell = New-Object -ComObject Shell.Application
$existing = @($shell.Windows() | ForEach-Object { $_.HWND })
try {
    [void](New-Object -ComObject WScript.Shell).AppActivate($AppId)
    Set-ProbeForeground $window
    [void][Pointer]::SetWindowPos($window, [IntPtr](-1), 940, 150, 0, 0, 1)
    Start-Sleep -Milliseconds 300
    $end = New-Object Pointer+Point
    $end.x = $X
    $end.y = $Y
    if (![Pointer]::ClientToScreen($window, [ref]$end)) { throw 'Missing Plumb target' }
    $shell.Explore($Folder)
    foreach ($attempt in 1..30) {
        Start-Sleep -Milliseconds 250
        $view = $shell.Windows() | Where-Object { $_.Document.Folder.Self.Path -eq $Folder } | Select-Object -First 1
        if ($view) { break }
    }
    if (!$view -or $view.HWND -in $existing) { throw 'Expected a separate Explorer window' }
    $hwnd = [Pointer]::GetAncestor([IntPtr]$view.HWND, 2)
    [void][Pointer]::ShowWindow($hwnd, 9)
    Start-Sleep -Milliseconds 500
    [void][Pointer]::SetWindowPos($hwnd, [IntPtr](-1), 70, 450, 850, 780, 64)
    Set-ProbeForeground $hwnd
    Start-Sleep -Milliseconds 900
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $condition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
    $items = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
    $item = $items | Where-Object { $_.Current.Name -like 'PlumbProbe-*' } | Select-Object -First 1
    if (!$item) { throw 'Expected synthetic ListItem' }
    Set-ProbeForeground $hwnd
    $item.SetFocus()
    Start-Sleep -Milliseconds 250
    [void][Pointer]::SetWindowPos($hwnd, [IntPtr](-1), 20, 40, 850, 660, 64)
    Set-ProbeForeground $hwnd
    Start-Sleep -Milliseconds 500
    $bounds = $item.Current.BoundingRectangle
    if ($bounds.IsEmpty -or $bounds.Height -lt 4 -or $bounds.Width -lt 56) { throw 'Item outside Explorer' }
    $start = New-Object Pointer+Point
    $start.x = $bounds.X + 55
    $start.y = $bounds.Y + $bounds.Height / 2
    if ((Get-RootAt $start) -ne $hwnd -or (Get-RootAt $end) -ne $window) {
        throw "Obscured endpoints $hwnd/$(Get-RootAt $start), $window/$(Get-RootAt $end), foreground $([Pointer]::GetForegroundWindow())"
    }
    [void][Pointer]::SetCursorPos($start.x, $start.y)
    Start-Sleep -Milliseconds 60
    if (!(Test-CursorAt $start) -or [Pointer]::GetForegroundWindow() -ne $hwnd -or (Get-RootAt $start) -ne $hwnd -or
        $view.Document.Folder.Self.Path -ne $Folder) { throw 'Lost Explorer before mouse-down' }
    "Explorer foreground $hwnd at $($start.x),$($start.y) to Plumb $window at $($end.x),$($end.y)"
    [Pointer]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    try {
        foreach ($i in 1..42) {
            if (![Pointer]::SetCursorPos(($start.x+($end.x-$start.x)*$i/42), ($start.y+($end.y-$start.y)*$i/42))) {
                throw 'Pointer move failed'
            }
            Start-Sleep -Milliseconds 26
        }
        Start-Sleep -Milliseconds 320
        if ((Get-RootAt $end) -ne $window -or !(Test-CursorAt $end)) { throw 'Lost drop target' }
    } catch {
        [Pointer]::keybd_event(27, 0, 0, [UIntPtr]::Zero)
        [Pointer]::keybd_event(27, 0, 2, [UIntPtr]::Zero)
        throw
    } finally { [Pointer]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) }
    Start-Sleep -Milliseconds 650
} finally {
    [Windows.Forms.Cursor]::Position = $cursor
    [void][Pointer]::SetWindowPos($window, [IntPtr](-2), 0, 0, 0, 0, 3)
    if ($view -and $view.HWND -notin $existing -and $view.Document.Folder.Self.Path -eq $Folder) { $view.Quit() }
    if ($original) { [void][Pointer]::SetForegroundWindow($original) }
}
