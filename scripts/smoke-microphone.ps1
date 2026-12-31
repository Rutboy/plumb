using namespace System.Windows.Automation

param(
  [Parameter(Mandatory)][int]$AppId,
  [Parameter(Mandatory)][ValidateSet("Allow","Cancel")][string]$Choice
)
$ErrorActionPreference = 'Stop'
# Only the disposable transfer or audio VM. Target the Plumb dialog, never Windows settings.
$app = Get-Process -Id $AppId
$transfer = $env:CHECK_TRANSFER -eq 'true' -and $env:PLUMB_TEST_RECORD -eq '1' -and
    $env:PLUMB_TEST_LIBRARY -match '^[A-Z]:\\transfer\\library$'
$systemAudio = $env:GITHUB_EVENT_NAME -eq 'workflow_dispatch' -and $env:WINDOWS_AUDIO_PROBE -eq 'true' -and
    (($env:WINDOWS_AUDIO_CAPTURE -eq 'true' -and $env:PLUMB_AUDIO_STAGE -eq 'long') -or
    ($env:WINDOWS_AUDIO_DEVICES -eq 'true' -and $env:PLUMB_AUDIO_STAGE -in 'blocked','devices')) -and
    !$env:PLUMB_TEST_RECORD -and $env:RUNNER_TEMP -and
    $env:PLUMB_TEST_LIBRARY -eq (Join-Path $env:RUNNER_TEMP 'plumb-audio-probe\library') -and
    (Get-Process -Id ([int]$env:PLUMB_TEST_ROUTER)).Path -eq (Join-Path $env:RUNNER_TEMP 'plumb-audio-probe\SarTest.exe')
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ACCEPTANCE_HOST -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or !($transfer -or $systemAudio) -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/ci.yml@$env:GITHUB_REF" -or
    !$env:PLUMB_TEST_INSTALL -or $app.Path -ne $env:PLUMB_TEST_INSTALL -or $app.ProcessName -ne 'plumb' -or
    !(Test-Path -LiteralPath (Join-Path $env:PLUMB_TEST_LIBRARY '.plumb-smoke-profile'))) {
    throw 'Expected isolated Plumb test process'
}
# The custom button IDs belong to this locked rfd implementation.
$lock = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..\src-tauri\Cargo.lock')
if ($lock -cnotmatch '(?m)^name = "rfd"\r?\nversion = "0\.18\.0"\r?$') {
    throw 'Recheck the native TaskDialog button IDs for this rfd version'
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
# An owned TaskDialog need not be a direct child in the UI Automation tree.
# Find the native top-level dialog, then check its title, question and buttons.
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PlumbConsent {
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint process);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")]
    private static extern bool IsWindowEnabled(IntPtr handle);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr handle, uint message, IntPtr parameter, IntPtr data);
    public static void Click(uint app, IntPtr handle, string choice) {
        // rfd 0.18.0 backend/win_cid/message_dialog.rs, OkCancelCustom.
        int id;
        if (choice == "Allow") id = 1000;
        else if (choice == "Cancel") id = 1001;
        else throw new ArgumentException("Unexpected microphone choice");
        const uint TDM_CLICK_BUTTON = 0x400 + 102;
        if (handle == IntPtr.Zero || Dialog(app) != handle || !IsWindowEnabled(handle) ||
            !PostMessage(handle, TDM_CLICK_BUTTON, new IntPtr(id), IntPtr.Zero))
            throw new InvalidOperationException("Cannot press the Plumb microphone button");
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
$sawDialog = $false
$sawTitle = $false
$sawQuestion = $false
$deadline = [DateTime]::UtcNow.AddSeconds(12)
do {
    Start-Sleep -Milliseconds 150
    $handle = [PlumbConsent]::Dialog($AppId)
    if ($handle -eq [IntPtr]::Zero) { continue }
    $sawDialog = $true
    $dialog = [AutomationElement]::FromHandle($handle)
    if ($dialog.Current.ProcessId -ne $AppId -or $dialog.Current.Name -cne 'Plumb') { continue }
    $sawTitle = $true
    $controls = $dialog.FindAll([TreeScope]::Descendants,[Condition]::TrueCondition)
    if (!($controls | Where-Object {
        $_.Current.ProcessId -eq $AppId -and
        $_.Current.Name.Contains('Allow Plumb to use the microphone for recording and dictation?')
    })) { continue }
    $sawQuestion = $true
    # TaskDialog buttons can appear as nested controls without an Invoke pattern.
    # Record only counts, never accessible text or other windows' contents.
    $owned = @($controls | Where-Object { $_.Current.ProcessId -eq $AppId })
    $buttons = @($owned | Where-Object { $_.Current.ControlType.Id -eq [ControlType]::Button.Id })
    $labels = @($owned | Where-Object { $_.Current.Name -ceq $Choice })
    $matchesByName = @($buttons | Where-Object { $_.Current.Name -ceq $Choice -and $_.Current.IsEnabled })
    "Verified Plumb question, UIA buttons=$($buttons.Count) labels=$($labels.Count) enabledMatches=$($matchesByName.Count)"
    [PlumbConsent]::Click($AppId, $handle, $Choice)
    while ([PlumbConsent]::Dialog($AppId) -eq $handle) {
        if ([DateTime]::UtcNow -ge $deadline) { throw 'Plumb microphone dialog did not close' }
        Start-Sleep -Milliseconds 100
    }
    return
} while ([DateTime]::UtcNow -lt $deadline)
throw "Expected Plumb microphone consent dialog (window=$sawDialog title=$sawTitle question=$sawQuestion)"
