using namespace System.Windows.Automation

param(
  [Parameter(Mandatory)][int]$AppId,
  [Parameter(Mandatory)][ValidateSet("Allow","Cancel")][string]$Choice
)
$ErrorActionPreference = 'Stop'
# Only the disposable transfer VM, with WebView2's synthetic device and no
# automatic permission grant. Never interact with Windows privacy settings.
$app = Get-Process -Id $AppId
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ACCEPTANCE_HOST -ne 'github-hosted' -or
    $env:CHECK_TRANSFER -ne 'true' -or $env:PLUMB_TEST_RECORD -ne '1' -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/ci.yml@$env:GITHUB_REF" -or
    !$env:PLUMB_TEST_INSTALL -or $app.Path -ne $env:PLUMB_TEST_INSTALL -or $app.ProcessName -ne 'plumb' -or
    $env:PLUMB_TEST_LIBRARY -notmatch '^[A-Z]:\\transfer\\library$' -or
    !(Test-Path -LiteralPath (Join-Path $env:PLUMB_TEST_LIBRARY '.plumb-smoke-profile'))) {
    throw 'Expected isolated Plumb test process'
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$owner = [PropertyCondition]::new([AutomationElement]::ProcessIdProperty,$AppId)
$window = [PropertyCondition]::new([AutomationElement]::ClassNameProperty,'#32770')
$target = [AndCondition]::new($owner,$window)
$deadline = [DateTime]::UtcNow.AddSeconds(12)
do {
    Start-Sleep -Milliseconds 150
    $dialog = [AutomationElement]::RootElement.FindFirst([TreeScope]::Children,$target)
    if (!$dialog -or $dialog.Current.Name -ne 'Plumb') { continue }
    $controls = $dialog.FindAll([TreeScope]::Descendants,[Condition]::TrueCondition)
    if (!($controls | Where-Object { $_.Current.Name -like '*Allow Plumb to use the microphone for recording and dictation?*' })) { continue }
    $buttons = @($controls | Where-Object {
        $_.Current.ProcessId -eq $AppId -and $_.Current.ControlType -eq [ControlType]::Button -and
        $_.Current.IsEnabled -and $_.Current.Name -eq $Choice
    })
    if ($buttons.Count -ne 1) { continue }
    $buttons[0].GetCurrentPattern([InvokePattern]::Pattern).Invoke()
    return
} while ([DateTime]::UtcNow -lt $deadline)
throw 'Expected Plumb microphone consent dialog'
