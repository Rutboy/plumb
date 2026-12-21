param([ValidateSet('workspace','backups','checkpoint')][string]$Scenario)
$ErrorActionPreference = 'Stop'
if ($env:ACCEPTANCE_HOST -ne 'github-hosted' -or $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:GITHUB_REF -ne 'refs/heads/qa/alpha-0.2.6') {throw 'Disposable hosted runner only'}
function Test-InternetProbe {
    curl.exe --noproxy '*' --silent --fail --max-time 4 --head https://github.com/ --output NUL
    return ($LASTEXITCODE -eq 0)
}
function Wait-ForProbe {
    foreach ($attempt in 1..10) {
        Start-Sleep 2
        if (Test-InternetProbe) {return}
    }
    throw 'Connectivity did not return'
}
if ($Scenario -eq 'checkpoint') {
    $gate = $env:PLUMB_OFFLINE_RULE
    if ($gate -notmatch '^Plumb-test-[a-f0-9-]{36}$') {throw 'Missing VM test rule'}
    if (Test-InternetProbe) {throw 'VM was online during a test phase'}
    'Phase passed offline. Retaining Internet blocks for installer, Plumb and WebView2.'
    $apps = @(Get-NetFirewallRule -DisplayName 'Plumb acceptance *' | Where-Object { $_.Enabled -eq 'True' -and $_.Action -eq 'Block' } | Get-NetFirewallApplicationFilter)
    if (!($apps.Program -match '\\plumb.exe$') -or !($apps.Program -match '\\msedgewebview2.exe$')) {throw 'Missing per-process restrictions'}
    Disable-NetFirewallRule -Name $gate
    Wait-ForProbe
    Start-Sleep 20
    Enable-NetFirewallRule -Name $gate
    Start-Sleep 1
    if (Test-InternetProbe) {throw 'VM isolation failed'}
    'Internet blocked again for the entire VM before the next phase'
    exit 0
}
if (!(Test-InternetProbe)) {throw 'No initial connectivity'}
$rule = 'Plumb-test-' + (New-Guid)
$env:PLUMB_OFFLINE_RULE = $rule
try {
    New-NetFirewallRule -Name $rule -DisplayName $rule -Action Block -Direction Outbound -Profile Any -RemoteAddress Internet | Out-Null
    Start-Sleep 1
    if (Test-InternetProbe) {throw 'OS isolation failed'}
    'Internet blocked for this VM before installing'
    & "$PSScriptRoot/installed.ps1" -Scenario $Scenario
    if ($LASTEXITCODE) {throw 'Installed test failed'}
    if (Test-InternetProbe) {throw 'Connectivity returned early'}
    'Internet still blocked after installed app test and restart'
} finally {
    Remove-NetFirewallRule -Name $rule -ErrorAction Stop
    Wait-ForProbe
    'Network probe passed after removal of test rule'
}
exit 0
