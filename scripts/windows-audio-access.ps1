using namespace System.Windows.Automation

param([Parameter(Mandatory)][ValidateSet('On','Off')][string]$State)

# Operate only the per-user microphone switch in the throwaway test profile.
# Windows PowerShell provides both the WinRT projection and UI Automation.
$ErrorActionPreference = 'Stop'
if (!$env:RUNNER_TEMP -or (Get-Location).Path -ne (Join-Path $env:RUNNER_TEMP 'plumb-audio-probe') -or
    $env:GITHUB_ACTIONS -ne 'true' -or $env:ACCEPTANCE_HOST -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:WINDOWS_AUDIO_PROBE -ne 'true' -or
    $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/ci.yml@$env:GITHUB_REF") {
    throw 'Only the disposable Windows audio job is allowed'
}
$base = 'SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone'
$access = [Windows.Devices.Enumeration.DeviceAccessInformation,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
function Get-CaptureAccess {
    $mic = $access::CreateFromDeviceClass([Windows.Devices.Enumeration.DeviceClass]::AudioCapture)
    return $mic.CurrentStatus.ToString()
}
if ($State -eq 'On') {
    $policy = Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\AppPrivacy' -ErrorAction SilentlyContinue
    if ($policy.PSObject.Properties.Name -match 'AccessMicrophone' -or
        (Get-ItemPropertyValue "HKLM:\$base" Value) -ne 'Allow' -or
        (Get-ItemPropertyValue "HKCU:\$base" Value) -ne 'Deny' -or
        (Get-ItemPropertyValue "HKCU:\$base\NonPackaged" Value) -ne 'Allow' -or
        (Get-CaptureAccess) -ne 'DeniedByUser') {
        throw 'Expected the default test account microphone denial with no managed policy'
    }
    if (Get-CimInstance Win32_PnPEntity -Filter "PNPClass='AudioEndpoint'" |
        Where-Object { $_.Present -and $_.PNPDeviceID -like 'SWD\MMDEVAPI\{0.0.1.*' }) {
        throw 'Unexpected audio input before starting the synthetic host'
    }
}

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$id = 'SystemSettings_CapabilityAccess_Microphone_UserGlobal_ToggleSwitch'
$target = [PropertyCondition]::new([AutomationElement]::AutomationIdProperty,$id)
Start-Process 'ms-settings:privacy-microphone'
$deadline = [DateTime]::UtcNow.AddSeconds(15)
do {
    Start-Sleep -Milliseconds 500
    $settings = Get-Process SystemSettings -ErrorAction SilentlyContinue
    if (!$settings) {continue}
    $windows = [AutomationElement]::RootElement.FindAll([TreeScope]::Children,[Condition]::TrueCondition)
    foreach ($window in $windows) {
        if ($window.Current.ClassName -notin 'ApplicationFrameWindow','Windows.UI.Core.CoreWindow') {continue}
        $node = $window.FindFirst([TreeScope]::Descendants,$target)
        if (!$node -or $node.Current.ProcessId -notin $settings.Id -or !$node.Current.IsEnabled) {continue}
        $toggle = $node.GetCurrentPattern([TogglePattern]::Pattern)
        $before = $toggle.Current.ToggleState.ToString()
        if ($before -notin 'On','Off' -or ($State -eq 'On' -and $before -ne 'Off')) {
            throw 'Unexpected Windows microphone switch state'
        }
        if ($before -ne $State) { $toggle.Toggle() }
        $expected = if ($State -eq 'On') { 'Allowed' } else { 'DeniedByUser' }
        do {
            Start-Sleep -Milliseconds 300
            $current = Get-CaptureAccess
            if ($current -eq $expected -and $toggle.Current.ToggleState.ToString() -eq $State) {
                "Windows microphone switch $before -> $State, AudioCapture = $current"
                return
            }
        } while ([DateTime]::UtcNow -lt $deadline)
        throw "Unexpected Windows microphone status: $current"
    }
} while ([DateTime]::UtcNow -lt $deadline)
throw 'Microphone switch unavailable in Windows Settings'
