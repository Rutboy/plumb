param([string]$Scenario)
$ErrorActionPreference = 'Stop'
if ($env:ACCEPTANCE_HOST -ne 'github-hosted' -or $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:GITHUB_REF -ne 'refs/heads/qa/alpha-0.2.6') { throw 'Disposable CI only' }
$dir = Join-Path $env:LOCALAPPDATA 'Приёмка Plumb\Plumb'
$env:PLUMB_TEST_INSTALL = Join-Path $dir 'plumb.exe'
$library = Join-Path $env:APPDATA 'app.plumb.desktop'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Plumb'
$startLink = Join-Path ([Environment]::GetFolderPath('Programs')) 'Plumb.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Plumb.lnk'
foreach ($target in $library,$dir,$key,$startLink,$desktopLink) { if (Test-Path -LiteralPath $target) {throw "Not clean $target"} }
if (Get-Process plumb -ErrorAction SilentlyContinue) {throw 'Already running'}
Get-CimInstance Win32_OperatingSystem | Select-Object Caption,TotalVisibleMemorySize | Format-List
whoami /groups | Select-String 'S-1-16-'
$wv = @(Get-ChildItem 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe' -ErrorAction SilentlyContinue)
"Existing WebView2: $($wv.FullName)"
Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue | Select-Object pv
if ($Scenario -eq 'standard') {
    # This account exists only on the fresh Windows runner, without administrator membership.
    $name = 'Проверка Пламб'
    $secret = ConvertTo-SecureString ((New-Guid).ToString('N') + 'Z!8') -AsPlainText -Force
    $account = New-LocalUser -Name $name -Password $secret
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $account
    $identity = [pscredential]::new("$env:COMPUTERNAME\$name",$secret)
    $location = Join-Path $env:PUBLIC 'PlumbTest'
    New-Item -ItemType Directory $location | Out-Null
    Copy-Item candidate/installer-artifacts/*.exe $location
    Copy-Item scripts/standard.ps1 $location
    $userJob = Start-Process -FilePath (Get-Command pwsh).Source -Credential $identity -LoadUserProfile -WorkingDirectory $location -ArgumentList "-NoProfile -File $location\standard.ps1" -WindowStyle Hidden -RedirectStandardOutput "$env:RUNNER_TEMP\standard.log" -RedirectStandardError "$env:RUNNER_TEMP\errors.log" -PassThru
    if (!$userJob.WaitForExit(300000)) {throw 'Standard user timeout'}
    Get-Content "$env:RUNNER_TEMP\standard.log","$env:RUNNER_TEMP\errors.log"
    if ($userJob.ExitCode) {throw 'Non-admin install failed'}
    return
}
function Block-RemoteTraffic([string]$File) {
    try {
        New-NetFirewallRule -DisplayName "Plumb acceptance $File" -Program $File -Direction Outbound -Action Block -Profile Any -RemoteAddress Internet | Out-Null
        "Internet block created for $File"
    } catch { Write-Warning "Firewall coverage unavailable: $_" }
}
if ($Scenario -notin 'soak','control') {
    Get-NetFirewallProfile -ErrorAction Continue | Format-Table Name,Enabled
    Block-RemoteTraffic $env:PLUMB_TEST_INSTALL
    foreach ($exe in $wv) {Block-RemoteTraffic $exe.FullName}
}
if ($Scenario -eq 'runtime') {
    # Only use normal supported removal on this disposable hosted VM.
    # Do not change registration or force removal if the OS requires the runtime.
    if ($wv) {
        winget uninstall --name 'Microsoft Edge WebView2 Runtime' --exact --source winget --silent --disable-interactivity
        if ($LASTEXITCODE) {throw 'No supported removable runtime on this VM'}
    }
    $wv = @(Get-ChildItem 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe',"$env:LOCALAPPDATA\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe" -ErrorAction SilentlyContinue)
    if ($wv) { throw 'Existing runtime binaries remain' }
    foreach ($reg in 'HKLM:\SOFTWARE\WOW6432Node','HKCU:\SOFTWARE') {
        if ((Get-ItemProperty "$reg\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -ErrorAction SilentlyContinue).pv) { throw 'Runtime remains registered' }
    }
    Block-RemoteTraffic "$env:TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
    'No registered or installed WebView2 before setup'
    $Scenario = 'clean'
}
function Install-PackageFixture([string]$Version) {
    $base = if ($Version -eq '0.2.6') {'candidate'} else {'previous'}
    $file = (Resolve-Path "$base/installer-artifacts/Plumb_${Version}_x64-setup.exe").Path
    Get-FileHash $file | Format-List
    if ($Scenario -notin 'soak','control') {Block-RemoteTraffic $file}
    $installed = Start-Process -FilePath $file -ArgumentList "/S /D=$dir" -WindowStyle Hidden -PassThru
    if (!$installed.WaitForExit(300000)) { throw 'NSIS timeout' }
    if ($installed.ExitCode) {throw "NSIS exit $($installed.ExitCode)"}
    if ($Scenario -ne 'soak' -and !$wv) {
        Get-ChildItem 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe',"$env:LOCALAPPDATA\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe" -ErrorAction SilentlyContinue | ForEach-Object {Block-RemoteTraffic $_.FullName}
    }
    $reg = Get-ItemProperty $key
    $info = (Get-Item $env:PLUMB_TEST_INSTALL).VersionInfo
    Get-FileHash $env:PLUMB_TEST_INSTALL | Format-List
    $info | Select-Object ProductName,ProductVersion,FileVersion | Format-List
    Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue | Select-Object pv | Format-List
    $reg | Select-Object DisplayVersion,DisplayName,DisplayIcon,InstallLocation | Format-List
    if ($reg.DisplayVersion -ne $Version -or $reg.DisplayName -ne 'Plumb' -or $info.ProductName -ne 'Plumb' -or $info.ProductVersion -notlike "$Version*") { throw 'Version or branding mismatch' }
    if ($Scenario -in 'clean','0.2.3','0.2.5') {
      foreach ($link in $startLink,$desktopLink) {
        $shell = New-Object -ComObject Shell.Application
        $shortcut = $shell.Namespace((Split-Path $link)).ParseName('Plumb.lnk').GetLink()
        "Shell link $link -> $($shortcut.Path)"
        if ($shortcut.Path -ne $env:PLUMB_TEST_INSTALL) { throw 'Incorrect Unicode shortcut target' }
      }
    }
    if ($Version -eq '0.2.6') {
        node scripts/verify-release-binary.mjs $env:PLUMB_TEST_INSTALL
        if ($LASTEXITCODE) {throw 'Release markers'}
        node scripts/verify-bundle-notices.mjs "$dir/licenses"
        if ($LASTEXITCODE) {throw 'License payload'}
    }
}
function Test-ShortcutLaunch {
    Start-Process -FilePath $startLink -WindowStyle Normal
    $start = Get-Date
    do {
        Start-Sleep 1
        $first = Get-Process plumb -ErrorAction SilentlyContinue
        $loaded = Test-Path "$library/plumb.sqlite3"
        $elapsed = ((Get-Date) - $start).TotalSeconds
        "Launch $elapsed s, exe $($first.Path), hwnd $($first.MainWindowHandle), DB $loaded"
        if ($elapsed -gt 60) { throw 'First launch timed out' }
    } until ($first.Path -eq $env:PLUMB_TEST_INSTALL -and $first.MainWindowHandle -and $loaded)
    if ($Scenario -in '0.2.3','0.2.5') {
        Test-DatabaseFixture ready
    }
    Start-Sleep 4
    Start-Process -FilePath $desktopLink -WindowStyle Normal
    Start-Sleep 4
    $active = @(Get-Process plumb)
    if ($active.Count -ne 1 -or $active[0].Id -ne $first.Id) { throw 'Second instance' }
    if (!$first.CloseMainWindow() -or !$first.WaitForExit(20000)) { throw 'Close failed' }
    'Both shortcuts, one instance, close passed'
}
function Test-DatabaseFixture([string]$Step) {
    node scripts/installed-library.mjs $Step $Scenario
    if ($LASTEXITCODE) {throw "Database $Step"}
}
if ($Scenario -in '0.2.3','0.2.5') {
    Install-PackageFixture $Scenario
    Test-DatabaseFixture generate
    Test-ShortcutLaunch
    Test-DatabaseFixture before
}
Install-PackageFixture '0.2.6'
if ($env:PLUMB_OFFLINE_RULE) {
    pwsh -NoProfile -File "$PSScriptRoot/offline.ps1" -Scenario checkpoint
    if ($LASTEXITCODE) {throw 'Installation network checkpoint failed'}
}
if ($Scenario -eq 'control') {
    node scripts/browser-control.mjs
    if ($LASTEXITCODE) {throw 'Control failed'}
} elseif ($Scenario -eq 'soak') {
    node scripts/installed-soak.mjs
    if ($LASTEXITCODE) {throw 'Soak failed'}
} elseif ($Scenario -eq 'workspace') {
    Set-TimeZone -Id 'Russian Standard Time'
    node scripts/smoke-desktop.mjs --workspace
    if ($LASTEXITCODE) {throw 'Workspace failed'}
} elseif ($Scenario -in 'crash','timing','scale') {
    node scripts/smoke-desktop.mjs "--ci-$Scenario"
    if ($LASTEXITCODE) {throw "Installed $Scenario failed"}
} elseif ($Scenario -eq 'backups') {
    node scripts/smoke-desktop.mjs --native-backup
    if ($LASTEXITCODE) {throw 'Backups failed'}
} else {
    Test-ShortcutLaunch
    if ($Scenario -eq 'clean') {Test-DatabaseFixture fresh} else {Test-DatabaseFixture compare}
    Install-PackageFixture '0.2.6'
    Test-ShortcutLaunch
    Test-DatabaseFixture compare
    $removed = Start-Process -FilePath "$dir\uninstall.exe" -ArgumentList '/S' -Wait -WindowStyle Hidden -PassThru
    Start-Sleep 3
    if ($removed.ExitCode -or (Test-Path $key) -or (Test-Path $env:PLUMB_TEST_INSTALL) -or (Test-Path $startLink) -or (Test-Path $desktopLink)) {throw 'Uninstall'}
    Test-DatabaseFixture compare
    Install-PackageFixture '0.2.6'
    Test-ShortcutLaunch
    Test-DatabaseFixture compare
}
