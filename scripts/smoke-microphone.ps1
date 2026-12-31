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
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$owner = [PropertyCondition]::new([AutomationElement]::ProcessIdProperty,$AppId)
$window = [PropertyCondition]::new([AutomationElement]::ClassNameProperty,'#32770')
$target = [AndCondition]::new($owner,$window)
$sawDialog = $false
$sawQuestion = $false
$deadline = [DateTime]::UtcNow.AddSeconds(12)
do {
    Start-Sleep -Milliseconds 150
    $dialog = [AutomationElement]::RootElement.FindFirst([TreeScope]::Children,$target)
    if (!$dialog -or $dialog.Current.Name -ne 'Plumb') { continue }
    $sawDialog = $true
    $controls = $dialog.FindAll([TreeScope]::Descendants,[Condition]::TrueCondition)
    if (!($controls | Where-Object { $_.Current.Name -like '*Allow Plumb to use the microphone for recording and dictation?*' })) { continue }
    $sawQuestion = $true
    $buttons = @($controls | Where-Object {
        $_.Current.ProcessId -eq $AppId -and $_.Current.ControlType -eq [ControlType]::Button -and
        $_.Current.IsEnabled -and $_.Current.Name -eq $Choice
    })
    if ($buttons.Count -ne 1) { continue }
    $buttons[0].GetCurrentPattern([InvokePattern]::Pattern).Invoke()
    return
} while ([DateTime]::UtcNow -lt $deadline)
throw "Expected Plumb microphone consent dialog (window=$sawDialog question=$sawQuestion)"
