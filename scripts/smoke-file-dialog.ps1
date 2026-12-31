using namespace System.Windows.Automation

param(
  [Parameter(Mandatory)][int]$AppId,
  [Parameter(Mandatory)][guid]$Token,
  [Parameter(Mandatory)][ValidateSet("Cancel","Open","Save")][string]$Action,
  [ValidateSet("Calendar","Video","Audio","Image")][string]$FixtureType = "Calendar"
)
$ErrorActionPreference = 'Stop'
# Limit this test to the exact synthetic file and app started by smoke-desktop.
$app = Get-Process -Id $AppId
if (!$env:PLUMB_TEST_INSTALL -or $app.Path -ne $env:PLUMB_TEST_INSTALL -or $app.ProcessName -ne 'plumb') {
  throw 'Unexpected picker process'
}
if (!$env:PLUMB_TEST_LIBRARY -or !(Test-Path -LiteralPath (Join-Path $env:PLUMB_TEST_LIBRARY '.plumb-smoke-profile'))) {
  throw 'Disposable smoke profile required'
}
$scratch = Join-Path (Split-Path -Parent $PSScriptRoot) '.tooling\desktop-smoke'
if ($FixtureType -in 'Audio','Image') {
  $name = if ($FixtureType -eq 'Audio') { "Audio $Token.m4a" } else { "Image $Token.png" }
  $fixture = Join-Path $scratch $name
  if ($Action -ne 'Save' -or (Test-Path -LiteralPath $fixture)) { throw 'Expected a fresh media destination' }
} else {
  $name = if ($FixtureType -eq 'Calendar') { "Calendar $Token.ics" } else { "Video $Token.mov" }
  $fixture = Join-Path $scratch $name
  if ($Action -eq 'Save' -or !(Test-Path -LiteralPath $fixture -PathType Leaf)) { throw 'Expected a synthetic input' }
}

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
# Win32 common dialog controls may provide an HWND without an Invoke pattern.
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class SmokeFixtureDialog {
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    public static extern IntPtr SendMessage(IntPtr handle,int message,IntPtr parameter,string value);
    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr handle);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW",ExactSpelling=true)]
    public static extern IntPtr ReadText(IntPtr handle,int message,IntPtr capacity,System.Text.StringBuilder value);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageW",ExactSpelling=true)]
    public static extern IntPtr SelectText(IntPtr handle,int message,IntPtr start,IntPtr end);
    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr handle,int message,IntPtr parameter,IntPtr value);
}
'@
$owner = [PropertyCondition]::new([AutomationElement]::ProcessIdProperty,$AppId)
$window = [PropertyCondition]::new([AutomationElement]::ClassNameProperty,'#32770')
$target = [AndCondition]::new($owner,$window)
$deadline = [DateTime]::UtcNow.AddSeconds(10)
do {
  Start-Sleep -Milliseconds 150
  $dialog = [AutomationElement]::RootElement.FindFirst([TreeScope]::Children,$target)
  if (!$dialog) { continue }
  if ($Action -eq 'Save') {
    # Let the shell finish setting the suggested filename before editing it.
    if (!$dialog.Current.NativeWindowHandle) { continue }
    $handle = [IntPtr]$dialog.Current.NativeWindowHandle
    Start-Sleep -Milliseconds 500
  }
  $controls = $dialog.FindAll([TreeScope]::Descendants,[Condition]::TrueCondition)
  $field = $controls | Where-Object { $_.Current.ClassName -eq 'Edit' -and $_.Current.AutomationId -in '1148','1152','1001' } | Select-Object -First 1
  $buttonId = if ($Action -ne 'Cancel') { '1' } else { '2' }
  $button = $controls | Where-Object { $_.Current.ClassName -eq 'Button' -and $_.Current.AutomationId -eq $buttonId } | Select-Object -First 1
  if (!$field -or !$button -or !$button.Current.IsEnabled -or !$button.Current.NativeWindowHandle) { continue }
  if ($button.Current.ProcessId -ne $AppId -or $field.Current.ProcessId -ne $AppId) { throw 'Unexpected owner' }
  if ($Action -eq 'Save') {
    # Replace the selection as an edit (EM_SETSEL + EM_REPLACESEL). A successful
    # WM_SETTEXT alone does not confirm that the shell committed the new name.
    $edit = [IntPtr]$field.Current.NativeWindowHandle
    if (!$edit) { continue }
    $literal = '"' + $fixture + '"'
    [void][SmokeFixtureDialog]::SelectText($edit, 0xB1, [IntPtr]::Zero, [IntPtr](-1))
    [void][SmokeFixtureDialog]::SendMessage($edit, 0xC2, [IntPtr]::Zero, $literal)
    # The common dialog Edit HWND may not expose UIA ValuePattern. WM_GETTEXT
    # reads this specific control across processes, with space to detect a suffix.
    $value = [System.Text.StringBuilder]::new($literal.Length + 2)
    $length = [SmokeFixtureDialog]::ReadText($edit, 13, [IntPtr]$value.Capacity, $value)
    if ($length.ToInt32() -ne $literal.Length -or $value.ToString() -cne $literal) { throw 'Save dialog did not retain the exact synthetic path' }
    if (Test-Path -LiteralPath $fixture) { throw 'Media destination already exists' }
  } elseif ($Action -ne 'Cancel') {
    if (!$field.Current.NativeWindowHandle) { continue }
    $written = [SmokeFixtureDialog]::SendMessage([IntPtr]$field.Current.NativeWindowHandle, 12, [IntPtr]::Zero, $fixture)
    if ($written -eq [IntPtr]::Zero) { throw 'Cannot set the synthetic file name' }
  }
  if (![SmokeFixtureDialog]::PostMessage([IntPtr]$button.Current.NativeWindowHandle, 245, [IntPtr]::Zero, [IntPtr]::Zero)) {
    throw 'Cannot activate the file dialog button'
  }
  if ($Action -eq 'Save') {
    while ([SmokeFixtureDialog]::IsWindow($handle)) {
      if ([DateTime]::UtcNow -ge $deadline) { throw 'Save dialog remained open after the verified path was submitted' }
      Start-Sleep -Milliseconds 100
    }
  }
  return
} while ([DateTime]::UtcNow -lt $deadline)
throw 'File dialog not found in the test process'
