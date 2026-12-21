$ErrorActionPreference = 'Stop'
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
    $setup = Start-Process -FilePath "$PSScriptRoot\Plumb_0.2.6_x64-setup.exe" -ArgumentList '/S' -WindowStyle Hidden -PassThru
    if (!$setup.WaitForExit(180000) -or $setup.ExitCode) { throw 'Setup failed' }
    $exe = "$env:LOCALAPPDATA\Plumb\plumb.exe"
    (Get-Item $exe).VersionInfo | Select-Object ProductName,ProductVersion | Format-List
    $first = Start-Process -FilePath $exe -WindowStyle Normal -PassThru
    Start-Sleep 12
    if ($first.HasExited -or !(Test-Path "$env:APPDATA\app.plumb.desktop\plumb.sqlite3")) { throw 'First launch failed' }
    if (!$first.CloseMainWindow() -or !$first.WaitForExit(20000)) {throw 'Close failed'}
    'Standard user installation and first launch passed'
