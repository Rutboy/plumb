# Run only inside the disposable CI job that mounted and verified this VHDX.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ACCEPTANCE_HOST -ne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or $env:CHECK_TRANSFER -ne 'true' -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/ci.yml@$env:GITHUB_REF") { throw 'CI only' }
$root = $env:PLUMB_TEST_SMALL_VOLUME
if ($root -notmatch '^[A-Z]:\\transfer$' -or $root.StartsWith($env:SystemDrive)) {throw 'Expected test volume'}
$disk = Get-Volume -DriveLetter $root[0]
if ($disk.FileSystemLabel -ne 'PlumbTest' -or $disk.Size -gt 96MB -or $disk.FileSystem -ne 'NTFS') {throw 'Unexpected disk'}
$library = Join-Path $root 'library'
$env:PLUMB_TEST_LIBRARY = $library
$config = Join-Path $env:RUNNER_TEMP 'transfer.json'
@{build=@{beforeBuildCommand=$null}; identifier='app.plumb.transfercheck'; app=@{appDirectoriesOverride=$library}} | ConvertTo-Json | Set-Content $config
npm run build:desktop -- --config $config --target x86_64-pc-windows-msvc --no-bundle -- --locked
if ($LASTEXITCODE) {throw 'Isolated build failed'}
$downloads = Join-Path $env:USERPROFILE 'Downloads'
if ((Test-Path -LiteralPath $library) -or (Get-Process plumb -ErrorAction SilentlyContinue)) {throw 'Expected clean profile'}
$env:PLUMB_TEST_INSTALL = (Resolve-Path src-tauri/target/x86_64-pc-windows-msvc/release/plumb.exe).Path
$env:PLUMB_TEST_DOWNLOADS = $downloads
$runtime = 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe'
if (!(Test-Path $runtime)) {
    $setup = Join-Path $env:RUNNER_TEMP 'WebView2.exe'
    curl.exe --fail -L 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -o $setup
    $sig = Get-AuthenticodeSignature $setup
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,') {throw 'Runtime signature'}
    $proc = Start-Process $setup -ArgumentList '/silent','/install' -WindowStyle Hidden -PassThru -Wait
    if ($proc.ExitCode) {throw 'Runtime setup failed'}
}
$webviews = @(Get-Item $runtime)
if (!$webviews.Count) {throw 'Expected WebView2'}
$webviews | ForEach-Object { "WebView2 $($_.VersionInfo.ProductVersion)" }
python -m pip install --disable-pip-version-check --only-binary=:all: pymupdf==2.3
if ($LASTEXITCODE) {throw 'PDF reader setup failed'}
New-Item -ItemType Directory -Path "$root\output" | Out-Null
# Make the stored ZIP larger than the text spools used before publication.
python -c "import zipfile; src=zipfile.ZipFile('tests/fixtures/transfer-media.zip'); out=zipfile.ZipFile('volume-media.zip','x'); [out.writestr(n,src.read(n)+(b'x'*10485760 if n=='files/1/same.txt' else b'')) for n in src.namelist()]; out.close()"
if ($LASTEXITCODE) {throw 'Fixture setup failed'}
$previous = "$downloads-$(New-Guid)"
$gate = 'Plumb-test-' + (New-Guid)
$rules = @()
function Test-ConnectionProbe {
    curl.exe --noproxy '*' --silent --fail --max-time 4 --head https://github.com/ --output NUL
    return ($LASTEXITCODE -eq 0)
}
function Start-OfflineCheck {
    if (Get-Process plumb -ErrorAction SilentlyContinue) {throw 'Expected no running Plumb instance'}
    New-NetFirewallRule -Name $gate -DisplayName $gate -Action Block -Direction Outbound -Profile Any -RemoteAddress Internet | Out-Null
    if (Test-ConnectionProbe) {throw 'Internet available'}
    'Internet blocked on VM before launch'
}
function Complete-OfflineCheck {
    if (Get-Process plumb -ErrorAction SilentlyContinue) {throw 'Isolated app still running'}
    if (Test-ConnectionProbe) {throw 'Internet returned early'}
    # Allow Actions to renew its job lease between isolated runs. Plumb and
    # WebView2 stay blocked for all destinations until the final cleanup.
    Remove-NetFirewallRule -Name $gate
    foreach ($i in 1..10) {
        if (Test-ConnectionProbe) {break}
        Start-Sleep 2
    }
    if (!(Test-ConnectionProbe)) {throw 'Network did not return between scenarios'}
    'VM connectivity restored between isolated runs'
    Start-Sleep -Seconds 30
}
if (!(Test-ConnectionProbe)) {throw 'No initial connectivity'}
try {
    if (Test-Path -LiteralPath $downloads) {
        if ((Get-Item $downloads).LinkType) {throw 'Unexpected Downloads link'}
        Rename-Item -LiteralPath $downloads -NewName (Split-Path $previous -Leaf)
    }
    New-Item -ItemType Junction -Path $downloads -Target "$root\output" | Out-Null
    foreach ($exe in @($env:PLUMB_TEST_INSTALL) + $webviews.FullName) {
        $id = 'Plumb-transfer-' + (New-Guid)
        $rules += New-NetFirewallRule -Name $id -DisplayName $id -Program $exe -Action Block -Direction Outbound -Profile Any -RemoteAddress Any
        "Blocked outbound connections for $([IO.Path]::GetFileName($exe))"
    }
    # Use the same isolated binary and fresh libraries for each WebView2 test.
    # These synthetic WebView inputs do not exercise Windows device permissions.
    $captures = @(Get-CimInstance Win32_PnPEntity -Filter "PNPClass='AudioEndpoint'" | Where-Object {
        $_.PNPDeviceID -like 'SWD\MMDEVAPI\{0.0.1.*' -and $_.Status -eq 'OK'
    })
    "Windows Audio service $((Get-Service Audiosrv).Status), healthy capture endpoints $($captures.Count)"
    $env:PLUMB_TEST_RECORD = '1'
    $failures = @()
    foreach ($scenario in @('--video', '--recording', '--ai', '--audio-ai', '--media-notes', '--media-files', '--media-guards', '--chat-video', '--chat')) {
        $options = @($scenario)
        if ($scenario -eq '--recording') { $options += '--consent' }
        Start-OfflineCheck
        node scripts/smoke-desktop.mjs @options
        $passed = $LASTEXITCODE -eq 0
        if (!$passed) {
            Write-Warning "WebView2 $scenario failed"
            $failures += $scenario
        }
        # Continue independent scenarios only after the previous profile is released.
        if (Get-Process plumb -ErrorAction SilentlyContinue) {throw 'Isolated app still running'}
        if (!(Test-Path "$library\.plumb-smoke-profile")) {throw 'Missing smoke marker'}
        if ($passed -and $scenario -eq '--recording') {
            npm run rust:test -- --lib synthetic_webview_capture -- --ignored
            if ($LASTEXITCODE) { $failures += 'synthetic_webview_capture' }
        }
        Complete-OfflineCheck
        Move-Item -LiteralPath $library -Destination (Join-Path $env:RUNNER_TEMP "plumb-smoke-$(New-Guid)")
    }
    Remove-Item Env:PLUMB_TEST_RECORD
    Start-OfflineCheck
    node scripts/smoke-desktop.mjs --transfer --volume
    if ($LASTEXITCODE) {throw 'Export smoke failed'}
    $env:PLUMB_TEST_REIMPORT = Join-Path $downloads 'Plumb.zip'
    python -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert any(f.file_size>10485760 for f in z.infolist()); print('ZIP CRCs passed')" $env:PLUMB_TEST_REIMPORT
    if ($LASTEXITCODE) {throw 'Invalid ZIP'}
    if (!(Test-Path "$library\.plumb-smoke-profile")) {throw 'Missing marker'}
    Move-Item -LiteralPath $library -Destination (Join-Path $env:RUNNER_TEMP "plumb-source-$(New-Guid)")
    node scripts/smoke-desktop.mjs --transfer --volume
    if ($LASTEXITCODE) {throw 'Reimport smoke failed'}
    python -c "import pymupdf,sys; d=pymupdf.open(sys.argv[1]); assert any(p.search_for('End of gallery') for p in d); assert sum(len(p.get_images()) for p in d)>=5; print('Offline PDF opened, pages rendered:',len([p.get_pixmap() for p in d]))" "$downloads\Gallery.pdf"
    if ($LASTEXITCODE) {throw 'PDF check failed'}
    if (Test-ConnectionProbe) {throw 'Internet returned early'}
    'Internet still blocked after restart and PDF render'
    if ($failures.Count) {throw "Failed WebView2 checks: $($failures -join ', ')"}
} finally {
    if (Get-NetFirewallRule -Name $gate -ErrorAction SilentlyContinue) {Remove-NetFirewallRule -Name $gate}
    foreach ($rule in $rules) {Remove-NetFirewallRule -Name $rule.Name}
    $item = Get-Item -LiteralPath $downloads -ErrorAction SilentlyContinue
    if ($item.LinkType -eq 'Junction' -and $item.LinkTarget -eq "$root\output") { [IO.Directory]::Delete($downloads) }
    if (Test-Path -LiteralPath $previous) {Rename-Item -LiteralPath $previous -NewName 'Downloads'}
    foreach ($i in 1..10) {
        if (Test-ConnectionProbe) {break}
        Start-Sleep 2
    }
    if (!(Test-ConnectionProbe)) {throw 'Network did not return'}
    'VM connectivity restored'
}
