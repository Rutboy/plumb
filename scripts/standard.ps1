$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'Проверка Пламб' -or $env:USERPROFILE -ne 'C:\Users\Проверка Пламб') { throw 'Expected disposable account' }
Start-Transcript -Path "$env:USERPROFILE\acceptance.txt"
try {
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Unexpected administrator' }
    "Installing as standard user under $env:USERPROFILE"
    $setup = Start-Process -FilePath "$PSScriptRoot\Plumb_0.2.5_x64-setup.exe" -ArgumentList '/S' -WindowStyle Hidden -PassThru
    if (!$setup.WaitForExit(180000) -or $setup.ExitCode) { throw 'Setup failed' }
    $exe = "$env:LOCALAPPDATA\Plumb\plumb.exe"
    (Get-Item $exe).VersionInfo | Select-Object ProductName,ProductVersion | Format-List
    $first = Start-Process -FilePath $exe -WindowStyle Normal -PassThru
    Start-Sleep 12
    if ($first.HasExited -or !(Test-Path "$env:APPDATA\app.plumb.desktop\plumb.sqlite3")) { throw 'First launch failed' }
    if (!$first.CloseMainWindow() -or !$first.WaitForExit(20000)) {throw 'Close failed'}
    'Standard user installation and first launch passed'
} finally {
    Stop-Transcript
}
