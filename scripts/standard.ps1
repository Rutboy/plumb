$ErrorActionPreference = 'Stop'
$workflow = 'installed'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ACCEPTANCE_HOST -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:GITHUB_REF -ne 'refs/heads/main' -or
    $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/$workflow.yml@refs/heads/main") {throw 'Disposable CI only'}
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $env:USERPROFILE = [Environment]::GetFolderPath('UserProfile')
    $env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'AppData\Local'
    $env:APPDATA = [Environment]::GetFolderPath('ApplicationData')
    "Account $($identity.Name) $env:USERPROFILE $env:LOCALAPPDATA $env:APPDATA"
    if ($identity.Name -ne "$env:COMPUTERNAME\Проверка Пламб" -or $env:USERPROFILE -ne 'C:\Users\Проверка Пламб') { throw 'Expected disposable account' }
    $env:TEMP = $env:TMP = Join-Path $env:LOCALAPPDATA 'Temp'
    $env:USERNAME = 'Проверка Пламб'
    New-Item -ItemType Directory -Force $env:TEMP | Out-Null
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Unexpected administrator' }
    "Installing as standard user under $env:USERPROFILE"
    $setup = Start-Process -FilePath "$PSScriptRoot\setup.exe" -ArgumentList '/S' -WindowStyle Hidden -PassThru
    if (!$setup.WaitForExit(180000) -or $setup.ExitCode) { throw 'Setup failed' }
    $exe = "$env:LOCALAPPDATA\Plumb\plumb.exe"
    (Get-Item $exe).VersionInfo | Select-Object ProductName,ProductVersion | Format-List
    $first = Start-Process -FilePath $exe -WindowStyle Normal -PassThru
    Start-Sleep 12
    if ($first.HasExited -or !(Test-Path "$env:APPDATA\app.plumb.desktop\plumb.sqlite3")) { throw 'First launch failed' }
    if (!$first.CloseMainWindow() -or !$first.WaitForExit(20000)) {throw 'Close failed'}
    'Standard user installation and first launch passed'
