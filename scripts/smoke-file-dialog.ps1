using namespace System.Windows.Automation

param(
  [Parameter(Mandatory)][int]$AppId,
  [Parameter(Mandatory)][guid]$Token,
  [Parameter(Mandatory)][ValidateSet("Cancel","Open","Save")][string]$Action,
  [ValidateSet("Calendar","Video","Audio")][string]$FixtureType = "Calendar"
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
if ($FixtureType -eq 'Audio') {
  $fixture = Join-Path $scratch "Audio $Token.m4a"
  if ($Action -ne 'Save' -or (Test-Path -LiteralPath $fixture)) { throw 'Expected a fresh audio destination' }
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
  $controls = $dialog.FindAll([TreeScope]::Descendants,[Condition]::TrueCondition)
  $field = $controls | Where-Object { $_.Current.ClassName -eq 'Edit' -and $_.Current.AutomationId -in '1148','1152','1001' } | Select-Object -First 1
  $buttonId = if ($Action -ne 'Cancel') { '1' } else { '2' }
  $button = $controls | Where-Object { $_.Current.ClassName -eq 'Button' -and $_.Current.AutomationId -eq $buttonId } | Select-Object -First 1
  if (!$field -or !$button -or !$button.Current.IsEnabled -or !$button.Current.NativeWindowHandle) { continue }
  if ($button.Current.ProcessId -ne $AppId -or $field.Current.ProcessId -ne $AppId) { throw 'Unexpected owner' }
  if ($Action -ne 'Cancel') {
    if (!$field.Current.NativeWindowHandle) { continue }
    $written = [SmokeFixtureDialog]::SendMessage([IntPtr]$field.Current.NativeWindowHandle, 12, [IntPtr]::Zero, $fixture)
    if ($written -eq [IntPtr]::Zero) { throw 'Cannot set the synthetic file name' }
  }
  if (![SmokeFixtureDialog]::PostMessage([IntPtr]$button.Current.NativeWindowHandle, 245, [IntPtr]::Zero, [IntPtr]::Zero)) {
    throw 'Cannot activate the file dialog button'
  }
  return
} while ([DateTime]::UtcNow -lt $deadline)
throw 'File dialog not found in the test process'
