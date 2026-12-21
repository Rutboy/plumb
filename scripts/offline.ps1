param([ValidateSet('workspace','backups')][string]$Scenario)
$ErrorActionPreference = 'Stop'
if ($env:ACCEPTANCE_HOST -ne 'github-hosted' -or $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:GITHUB_REF -ne 'refs/heads/qa/alpha-0.2.6') {throw 'Disposable hosted runner only'}
function Test-InternetProbe {
    curl.exe --noproxy '*' --silent --fail --max-time 4 --head https://github.com/ --output NUL
    return ($LASTEXITCODE -eq 0)
}
if (!(Test-InternetProbe)) {throw 'No initial connectivity'}
$rule = 'Plumb-test-' + (New-Guid)
try {
    New-NetFirewallRule -Name $rule -DisplayName $rule -Action Block -Direction Outbound -Profile Any -RemoteAddress Internet | Out-Null
    if (Test-InternetProbe) {throw 'OS isolation failed'}
    'Internet blocked for this VM before installing'
    & "$PSScriptRoot/installed.ps1" -Scenario $Scenario
    if ($LASTEXITCODE) {throw 'Installed test failed'}
    if (Test-InternetProbe) {throw 'Connectivity returned early'}
    'Internet still blocked after installed app test and restart'
} finally {
    Remove-NetFirewallRule -Name $rule -ErrorAction Stop
    if (!(Test-InternetProbe)) {throw 'Connectivity did not return'}
    'Network probe passed after removal of test rule'
}
exit 0
