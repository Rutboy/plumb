param([int]$AppId,[string]$Path)
$ErrorActionPreference='Stop'
$workflow = if ($env:PLUMB_OFFLINE_RULE) {'offline'} else {'installed'}
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ACCEPTANCE_HOST -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:GITHUB_REF -ne 'refs/heads/main' -or
    $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/$workflow.yml@refs/heads/main") {throw 'Disposable CI only'}
$app = Get-Process -Id $AppId
if ($app.ProcessName -ne 'plumb' -or !$env:PLUMB_TEST_INSTALL -or $app.Path -ne $env:PLUMB_TEST_INSTALL) {throw 'Unexpected picker owner'}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root=[System.Windows.Automation.AutomationElement]::RootElement
$condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$AppId)
for($i=0;$i -lt 50;$i++){
 $dialog=$root.FindAll([System.Windows.Automation.TreeScope]::Children,$condition) | Where-Object {$_.Current.ClassName -eq '#32770'}|Select-Object -First 1
 if($dialog){break}
 Start-Sleep -Milliseconds 160
}
if(!$dialog){throw 'Missing native Open dialog'}
Start-Sleep -Milliseconds 500
$all=$dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$edit=$all|Where-Object {$_.Current.AutomationId -in "1152","1148","1001" -and $_.Current.ClassName -eq "Edit"}|Select-Object -First 1
$ok=$all|Where-Object {$_.Current.AutomationId -eq '1' -and $_.Current.ClassName -eq "Button"}|Select-Object -First 1
$cancel=$all|Where-Object {$_.Current.AutomationId -eq '2' -and $_.Current.ClassName -eq "Button"}|Select-Object -First 1
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class NativePicker {
[DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hwnd,int message,IntPtr wp,string lp);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd,int message,IntPtr wp,IntPtr lp);
}
'@
if (!$cancel -or !$ok -or !$edit) {$all|Where-Object {$_.Current.ClassName -in 'Button','Edit'} | ForEach-Object {"$($_.Current.AutomationId) $($_.Current.ClassName)"};throw 'No picker controls'}
$button=$cancel
if ($Path) {
 $tempRoot=[IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
 if (([IO.Path]::GetFullPath($Path)) -notmatch ('^'+[regex]::Escape($tempRoot)+'\\plumb-backup-test-[0-9a-f]{8}(\\Plumb-[0-9a-f-]{36})?$')) {throw 'unexpected fixture'}
 [void][NativePicker]::SendMessage([IntPtr]$edit.Current.NativeWindowHandle,12,[IntPtr]::Zero,$Path)
 $button=$ok
}
if(!$button.Current.NativeWindowHandle){throw 'missing button handle'}
[NativePicker]::PostMessage([IntPtr]$button.Current.NativeWindowHandle,245,[IntPtr]::Zero,[IntPtr]::Zero)
