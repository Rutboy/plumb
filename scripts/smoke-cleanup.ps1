using namespace System.Windows.Automation

param(
  [Parameter(Mandatory)][int]$AppId,
  [Parameter(Mandatory)][ValidateSet("Escape","Cancel","Remove")][string]$Choice
)
$ErrorActionPreference = 'Stop'
$app = Get-Process -Id $AppId
if (!$env:PLUMB_TEST_INSTALL -or $app.Path -ne $env:PLUMB_TEST_INSTALL -or $app.ProcessName -ne 'plumb' -or
    !$env:PLUMB_TEST_LIBRARY -or
    [IO.Path]::GetFullPath($env:PLUMB_TEST_LIBRARY) -eq (Join-Path $env:APPDATA 'app.plumb.desktop') -or
    (Get-Content -Raw -LiteralPath (Join-Path $env:PLUMB_TEST_LIBRARY '.plumb-smoke-profile')) -cne "Created for the local Plumb installed-app test.`n") {
    throw 'Expected an isolated Plumb test process'
}

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
# An owned TaskDialog may not be a direct child in the accessibility tree.
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CleanupPrompt {
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint process);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr handle, uint message, IntPtr param, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr handle, uint message, IntPtr param, IntPtr data);
    public static void Choose(uint app, IntPtr handle, string choice) {
        // IDs from the locked rfd 0.18.0 YesNoCancelCustom implementation.
        const int keepId = 1004, removeId = 1008, cancelId = 1001;
        const uint DM_GETDEFID = 0x400, TDM_CLICK_BUTTON = 0x400 + 102;
        if (handle == IntPtr.Zero || handle != Dialog(app)) throw new InvalidOperationException();
        long defaultId = SendMessage(handle, DM_GETDEFID, IntPtr.Zero, IntPtr.Zero).ToInt64() & 65535;
        if (defaultId == removeId) throw new InvalidOperationException("Unsafe default button");
        if (defaultId != keepId && defaultId != cancelId && defaultId != 0 && defaultId != 1)
            throw new InvalidOperationException("Unexpected default ID " + defaultId);
        if (choice == "Escape") {
            if (!PostMessage(handle, 0x100, new IntPtr(27), IntPtr.Zero))
                throw new InvalidOperationException("Cannot press Escape");
            return;
        }
        if (!PostMessage(handle, TDM_CLICK_BUTTON, new IntPtr(choice == "Remove" ? removeId : cancelId), IntPtr.Zero))
            throw new InvalidOperationException("Cannot press cleanup button");
    }
    public static IntPtr Dialog(uint app) {
        IntPtr found = IntPtr.Zero;
        IntPtr next = IntPtr.Zero;
        uint owner;
        while ((next = FindWindowEx(IntPtr.Zero, next, "#32770", null)) != IntPtr.Zero) {
            if (GetWindowThreadProcessId(next, out owner) == 0 || owner != app || !IsWindowVisible(next)) continue;
            if (found != IntPtr.Zero) throw new InvalidOperationException("Multiple Plumb dialogs");
            found = next;
        }
        return found;
    }
}
'@

$seen = @()
$deadline = [DateTime]::UtcNow.AddSeconds(10)
do {
    Start-Sleep -Milliseconds 150
    $handle = [CleanupPrompt]::Dialog($AppId)
    if ($handle -eq [IntPtr]::Zero) { continue }
    $dialog = [AutomationElement]::FromHandle($handle)
    $seen += 'dialog'
    if ($dialog.Current.ProcessId -eq $AppId -and $dialog.Current.Name -ceq 'Clean up Plumb storage') {
        $controls = $dialog.FindAll([TreeScope]::Descendants, [Condition]::TrueCondition)
        $question = @($controls | Where-Object {
            $_.Current.ProcessId -eq $AppId -and $_.Current.Name.Contains('(30 bytes)') -and
            $_.Current.Name.Contains('1 unused file')
        })
        if (!$question.Count) { continue }
        $lock = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..\src-tauri\Cargo.lock')
        if ($lock -cnotmatch '(?m)^name = "rfd"\r?\nversion = "0\.18\.0"\r?$') {
            throw 'Recheck the native TaskDialog button IDs for this rfd version'
        }
        [CleanupPrompt]::Choose($AppId, $handle, $Choice)
        return
    }
} while ([DateTime]::UtcNow -lt $deadline)
throw "Expected the disposable Plumb native cleanup confirmation. Seen $($seen | Sort-Object -Unique)"
