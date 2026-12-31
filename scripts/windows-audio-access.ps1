using namespace System.Windows.Automation

# Read-only diagnostics for the disposable audio job. Windows PowerShell provides
# both the WinRT projection and UI Automation. Never print device or app names.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ACCEPTANCE_HOST -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:WINDOWS_AUDIO_PROBE -ne 'true' -or
    $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/ci.yml@$env:GITHUB_REF") {
    throw 'Only the disposable Windows audio job is allowed'
}
$base = 'SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone'
foreach ($key in "HKLM:\$base", "HKCU:\$base", "HKCU:\$base\NonPackaged") {
    $value = (Get-ItemProperty -LiteralPath $key -Name Value -ErrorAction SilentlyContinue).Value
    if ($value -notin 'Allow','Deny','Prompt') { $value = 'unset or unknown' }
    "Consent $key = $value"
}
$policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\AppPrivacy'
foreach ($name in 'LetAppsAccessMicrophone','LetDesktopAppsAccessMicrophone') {
    $value = (Get-ItemProperty -LiteralPath $policy -Name $name -ErrorAction SilentlyContinue).$name
    if ($null -eq $value -or $value -notin 0,1,2) { $value = 'unset or unknown' }
    "Policy $name = $value"
}
Get-Service camsvc,Audiosrv,AudioEndpointBuilder -ErrorAction SilentlyContinue |
    Select-Object Name,Status,StartType | Format-Table
try {
    $access = [Windows.Devices.Enumeration.DeviceAccessInformation,Windows.Devices.Enumeration,ContentType=WindowsRuntime]
    $mic = $access::CreateFromDeviceClass([Windows.Devices.Enumeration.DeviceClass]::AudioCapture)
    "AudioCapture WinRT status = $($mic.CurrentStatus)"
} catch { "WinRT status unavailable ($($_.Exception.HResult))" }

# Inspect only the microphone controls of the system Settings app. No toggles.
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Start-Process 'ms-settings:privacy-microphone'
$deadline = [DateTime]::UtcNow.AddSeconds(12)
do {
    Start-Sleep -Milliseconds 500
    $settings = Get-Process SystemSettings -ErrorAction SilentlyContinue
    if (!$settings) {continue}
    $windows = [AutomationElement]::RootElement.FindAll([TreeScope]::Children,[Condition]::TrueCondition)
    foreach ($window in $windows) {
        if ($window.Current.ClassName -notin 'ApplicationFrameWindow','Windows.UI.Core.CoreWindow') {continue}
        $nodes = $window.FindAll([TreeScope]::Descendants,[Condition]::TrueCondition)
        $controls = @($nodes | Where-Object {
            $_.Current.ProcessId -in $settings.Id -and
            $_.Current.AutomationId -match '^[A-Za-z0-9_]*(Microphone|AppPrivacy)[A-Za-z0-9_]*$' -and
            $_.Current.ControlType -in [ControlType]::Button,[ControlType]::CheckBox
        })
        if (!$controls.Count) {continue}
        foreach ($node in $controls) {
            $toggle = $null
            $state = if ($node.TryGetCurrentPattern([TogglePattern]::Pattern,[ref]$toggle)) {
                $toggle.Current.ToggleState
            } else { 'no toggle' }
            "Control $($node.Current.AutomationId) enabled=$($node.Current.IsEnabled) state=$state"
        }
        return
    }
} while ([DateTime]::UtcNow -lt $deadline)
'No microphone controls identified in Settings'
