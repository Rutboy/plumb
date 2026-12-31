using namespace System.Windows.Automation

param([Parameter(Mandatory)][ValidateSet(0,1,2)][int]$InputNumber)
$ErrorActionPreference = 'Stop'
if (!$env:RUNNER_TEMP -or (Get-Location).Path -ne (Join-Path $env:RUNNER_TEMP 'plumb-audio-probe') -or
    $env:GITHUB_ACTIONS -ne 'true' -or $env:ACCEPTANCE_HOST -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:WINDOWS_AUDIO_PROBE -ne 'true' -or
    $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:WINDOWS_AUDIO_DEVICES -ne 'true' -or
    $env:PLUMB_AUDIO_STAGE -ne 'devices' -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/ci.yml@$env:GITHUB_REF" -or
    (Get-Process -Id ([int]$env:PLUMB_TEST_ROUTER)).Path -ne (Join-Path $env:RUNNER_TEMP 'plumb-audio-probe\SarTest.exe')) {
    throw 'Expected the disposable Windows device test'
}

# Query the actual default independently of the Settings control and WebView2.
$media = [Windows.Media.Devices.MediaDevice,Windows.Media.Devices,ContentType=WindowsRuntime]
function Get-DefaultNumber {
    $inputs = @(Get-CimInstance Win32_PnPEntity -Filter "PNPClass='AudioEndpoint'" |
        Where-Object { $_.Present -and $_.PNPDeviceID -like 'SWD\MMDEVAPI\{0.0.1.*' })
    $default = $media::GetDefaultAudioCaptureId([Windows.Media.Devices.AudioDeviceRole]::Default)
    if ($inputs.Count -ne 2 -or !$default -or $inputs[0].PNPDeviceID -eq $inputs[1].PNPDeviceID) { throw 'Expected two test inputs and a Windows default' }
    $number = 0
    foreach ($index in 1,2) {
        $device = @($inputs | Where-Object { $_.Status -eq 'OK' -and $_.Name -match "SarOther In $index\b" })
        if ($device.Count -ne 1) { throw 'Unexpected Windows capture device' }
        $endpoint = ($device[0].PNPDeviceID -split '\\')[-1]
        if ($default.IndexOf($endpoint,[StringComparison]::OrdinalIgnoreCase) -ge 0) {
            if ($number) { throw 'Ambiguous default input' }
            $number = $index
        }
    }
    if (!$number) { throw 'Windows default does not match the test pair' }
    return $number
}
$before = Get-DefaultNumber
if (!$InputNumber) { $before; return }
if ($before -eq $InputNumber) { "Windows input already $before"; return }

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
function Get-SettingsControls($type) {
    $settings = Get-Process SystemSettings -ErrorAction SilentlyContinue
    if (!$settings) { return }
    $filter = [PropertyCondition]::new([AutomationElement]::ControlTypeProperty,$type)
    foreach ($window in [AutomationElement]::RootElement.FindAll([TreeScope]::Children,[Condition]::TrueCondition)) {
        if ($window.Current.ClassName -notin 'ApplicationFrameWindow','Windows.UI.Core.CoreWindow','Popup' -and
            $window.Current.ProcessId -notin $settings.Id) { continue }
        $window.FindAll([TreeScope]::Descendants,$filter) | Where-Object {
            $_.Current.ProcessId -in $settings.Id -and $_.Current.IsEnabled
        }
    }
}

Start-Process 'ms-settings:sound'
$deadline = [DateTime]::UtcNow.AddSeconds(15)
do {
    Start-Sleep -Milliseconds 500
    $combos = @(Get-SettingsControls ([ControlType]::ComboBox))
    $choices = @($combos | Where-Object {
        $_.Current.AutomationId -match 'DefaultInput|InputDevice|InputEndpoint' -or
        $_.Current.Name -match "Choose your input device|SarOther In $before\b"
    })
    if ($choices.Count -eq 1) { break }
    if ([DateTime]::UtcNow -gt $deadline) {
        $ids = @($combos | ForEach-Object { $_.Current.AutomationId } | Where-Object { $_ -match '^SystemSettings_[a-zA-Z0-9_]+$' })
        throw "Expected one input selector, found $($choices.Count) of $($combos.Count) ($ids)"
    }
} while ($true)
$expand = $choices[0].GetCurrentPattern([ExpandCollapsePattern]::Pattern)
if ($expand.Current.ExpandCollapseState -ne [ExpandCollapseState]::Expanded) { $expand.Expand() }
Start-Sleep -Milliseconds 700
$items = @(Get-SettingsControls ([ControlType]::ListItem))
$pair = @($items | Where-Object { $_.Current.Name -match 'SarOther In [12]\b' })
$target = @($pair | Where-Object { $_.Current.Name -match "SarOther In $InputNumber\b" })
if ($pair.Count -ne 2 -or $target.Count -ne 1 -or (Get-DefaultNumber) -ne $before) {
    throw "Expected both synthetic choices, found $($pair.Count) of $($items.Count) options"
}
$target[0].GetCurrentPattern([SelectionItemPattern]::Pattern).Select()
$deadline = [DateTime]::UtcNow.AddSeconds(10)
do {
    Start-Sleep -Milliseconds 500
    if ((Get-DefaultNumber) -eq $InputNumber) {
        "Windows Settings changed default input $before -> $InputNumber with both devices present"
        return
    }
} while ([DateTime]::UtcNow -lt $deadline)
throw 'Windows did not change its default capture device'
