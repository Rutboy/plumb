# Only for a fresh, disposable GitHub-hosted Windows job. No existing audio inputs or user libraries.
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:ACCEPTANCE_HOST -ne 'github-hosted' -or $env:GITHUB_REPOSITORY -ne 'Rutboy/plumb' -or
    $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:WINDOWS_AUDIO_PROBE -ne 'true' -or
    $env:GITHUB_WORKFLOW_REF -ne "Rutboy/plumb/.github/workflows/ci.yml@$env:GITHUB_REF") {
    throw 'Only the dedicated Windows audio probe on a disposable CI runner is allowed'
}
foreach ($key in @('HKLM:\SOFTWARE\ASIO\SAR Test Clock', 'HKLM:\SOFTWARE\ASIO\Synchronous Audio Router',
    'HKLM:\SYSTEM\CurrentControlSet\Services\SynchronousAudioRouter', "$env:APPDATA\SynchronousAudioRouter")) {
    if (Test-Path -LiteralPath $key) { throw 'Expected a clean audio test profile' }
}
function Assert-NoAudioInput {
    if (Get-CimInstance Win32_PnPEntity -Filter "PNPClass='AudioEndpoint'" |
        Where-Object { $_.Present -and $_.PNPDeviceID -like 'SWD\MMDEVAPI\{0.0.1.*' }) {
        throw 'Unexpected existing capture device'
    }
}
Assert-NoAudioInput

function Invoke-RouterInstaller([string]$options) {
    $process = Start-Process msiexec.exe -ArgumentList "$options /qn /norestart" -PassThru -Wait
    if ($process.ExitCode) { throw "Installer exit $($process.ExitCode)" }
}

function Assert-Publisher([string]$file, [string]$expected) {
    $sig = Get-AuthenticodeSignature -LiteralPath $file
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -ne $expected) {
        throw "Expected a valid signature from $expected"
    }
}

function Test-DeniedReport($report) {
    $cycle = $report.iterations[0]
    $capture = @($cycle.wasapi.streams | Where-Object direction -eq 'capture')
    $render = @($cycle.wasapi.streams | Where-Object direction -eq 'render')
    if ($report.command -ne 'run' -or $report.exitCode -ne 2 -or $report.iterations.Count -ne 1 -or
        $cycle.failure -ne 'verification' -or $render.Count -ne 1 -or !$render[0].passed -or
        $capture.Count -ne 1 -or $capture[0].started -ne $false -or $capture[0].validFrames -ne 0 -or
        $capture[0].errorStage -ne 'Initialize' -or $capture[0].error -ne '0x80070005') {
        throw 'Expected a working render stream and Windows denial before the first capture frame'
    }
    'Verified Windows microphone denial before enabling access'
}

function Test-CaptureReport($report) {
    if ($report.command -ne 'run' -or $report.passed -ne $true -or
        $report.endpointPairs -ne 1 -or $report.iterations.Count -ne 2) {
        throw 'Missing endpoint cycle'
    }
    foreach ($cycle in $report.iterations) {
        $capture = @($cycle.wasapi.streams | Where-Object direction -eq 'capture')
        if ($cycle.wasapi.passed -ne $true -or $capture.Count -ne 1 -or
            $capture[0].passed -ne $true -or $capture[0].validFrames -le 0 -or
            $capture[0].corruptRuns -ne 0 -or $capture[0].wrongChannelFrames -ne 0) {
            throw 'Invalid WASAPI capture'
        }
        $capture[0] | Select-Object sampleRate, validFrames, discontinuities, midStreamSilentFrames, reopens
    }
}

function Invoke-WithRouter([string]$Prefix, [scriptblock]$Action) {
    Assert-NoAudioInput
    $pairs = if ($Prefix -eq 'SarOther') { 2 } else { 1 }
    $router = Start-Process .\SarTest.exe -ArgumentList "host --prefix $Prefix --sarasio ""$asio"" --endpoints $pairs --iterations 1 --duration 14500 --priority normal --no-sarasio-log" -PassThru -NoNewWindow
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        do {
            Start-Sleep -Milliseconds 500
            if ($router.HasExited) { throw 'Synthetic host exited early' }
            $devices = @(Get-CimInstance Win32_PnPEntity -Filter "PNPClass='AudioEndpoint'" |
                Where-Object { $_.Present -and $_.Status -eq 'OK' })
            $inputs = @($devices | Where-Object PNPDeviceID -like 'SWD\MMDEVAPI\{0.0.1.*')
            $outputs = @($devices | Where-Object PNPDeviceID -like 'SWD\MMDEVAPI\{0.0.0.*')
            if ($inputs.Count -eq $pairs -and $outputs.Count -eq $pairs) {
                $ready = $true
                foreach ($index in 1..$pairs) {
                    if (@($inputs | Where-Object Name -like "*$Prefix In $index*").Count -ne 1 -or
                        @($outputs | Where-Object Name -like "*$Prefix Out $index*").Count -ne 1) { $ready = $false }
                }
                if ($ready) { break }
            }
            if ([DateTime]::UtcNow -gt $deadline) {
                throw "Expected $pairs test endpoint pairs, found $($inputs.Count) inputs and $($outputs.Count) outputs"
            }
        } while ($true)
        & $Action
    } finally {
        if (!$router.HasExited) { $router.Kill(); $router.WaitForExit() }
        Start-Sleep -Seconds 12
        Assert-NoAudioInput
    }
}

function Wait-DeviceRequest([string]$Name) {
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    while (!(Test-Path -LiteralPath (Join-Path $work.FullName $Name))) {
        if ($client.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw "Missing device request $Name" }
        Start-Sleep -Milliseconds 200
    }
}

function Invoke-PlumbCapture([ValidateSet('blocked','devices','long')][string]$Stage) {
    $env:PLUMB_TEST_LIBRARY = Join-Path $work.FullName 'library'
    $env:PLUMB_TEST_INSTALL = (Resolve-Path "$PSScriptRoot\..\src-tauri\target\x86_64-pc-windows-msvc\release\plumb.exe").Path
    if ((Test-Path -LiteralPath $env:PLUMB_TEST_LIBRARY) -or (Get-Process plumb -ErrorAction SilentlyContinue) -or
        $env:PLUMB_TEST_RECORD -or $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS) { throw 'Expected a fresh capture VM' }
    $webview = Get-Item 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe'
    "WebView2 $($webview.VersionInfo.ProductVersion)"
    $tone = Join-Path $work.FullName "tone-$Stage.wav"
    & $env:PLUMB_TEST_RECORDING_ENCODER -nostdin -loglevel error -f lavfi -i 'sine=frequency=440:sample_rate=48000:duration=10' -ac 2 -c:a pcm_s16le -bitexact $tone
    if ($LASTEXITCODE) { throw 'Test tone generation failed' }
    $env:PLUMB_AUDIO_STAGE = $Stage
    $state = @{client=$null}
    try {
        Invoke-WithRouter SarTest {
            Add-Type -AssemblyName System.Windows.Extensions
            $player = [System.Media.SoundPlayer]::new($tone)
            try {
                $player.Load()
                $player.PlayLooping()
                $env:PLUMB_TEST_ROUTER = $router.Id
                $client = Start-Process node -WorkingDirectory "$PSScriptRoot\.." -ArgumentList 'scripts/smoke-desktop.mjs --system-audio' -PassThru -NoNewWindow
                $state.client = $client
                if ($Stage -eq 'devices') {
                    Wait-DeviceRequest unplug
                } else {
                    $client.WaitForExit()
                    if ($client.ExitCode -or $router.HasExited) { throw "Plumb $Stage check failed" }
                }
            } finally {
                $player.Stop()
                $player.Dispose()
            }
        }
        if ($Stage -eq 'devices') {
            $client = $state.client
            Wait-DeviceRequest change
            # Exercise an explicit Windows default change while both test inputs remain connected.
            Invoke-WithRouter SarOther {
                $env:PLUMB_TEST_ROUTER = $router.Id
                $selector = Join-Path $PSScriptRoot 'windows-audio-input.ps1'
                $original = powershell.exe -NoProfile -NonInteractive -File $selector -InputNumber 0
                if ($LASTEXITCODE -or $original -notin '1','2') { throw 'Unknown initial Windows input' }
                $other = 3 - [int]$original
                try {
                    powershell.exe -NoProfile -NonInteractive -File $selector -InputNumber $other
                    if ($LASTEXITCODE) { throw 'Windows input selection failed' }
                    $null = New-Item -ItemType File -Path (Join-Path $work.FullName "selected-$other")
                    Wait-DeviceRequest reconnect
                } finally {
                    powershell.exe -NoProfile -NonInteractive -File $selector -InputNumber $original
                    if ($LASTEXITCODE) { throw 'Windows input restoration failed' }
                }
            }
            Invoke-WithRouter SarTest {
                if (!$client.WaitForExit(90000) -or $client.ExitCode -or $router.HasExited) {
                    throw 'Plumb device recovery failed'
                }
            }
        }
    } finally {
        if ($state.client -and !$state.client.HasExited) {
            $state.client.Kill($true)
            $state.client.WaitForExit()
        }
        if ($Stage -ne 'long') {
            if ((Get-Process plumb -ErrorAction SilentlyContinue) -or
                !(Test-Path -LiteralPath (Join-Path $env:PLUMB_TEST_LIBRARY '.plumb-smoke-profile'))) {
                throw 'Expected a released disposable profile'
            }
            Move-Item -LiteralPath $env:PLUMB_TEST_LIBRARY -Destination (Join-Path $work.FullName "library-$Stage")
        }
    }
}

$work = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP 'plumb-audio-probe')
Push-Location $work.FullName
try {
    $repo = 'https://github.com/eiz/SynchronousAudioRouter'
    $msi = Join-Path $work.FullName 'router.msi'
    Invoke-WebRequest "$repo/releases/download/v0.14.0/SynchronousAudioRouter-0.14.0.433-x64.msi" -OutFile $msi
    if ((Get-FileHash $msi).Hash -ne 'cc3a22c972927ce7c0773118d79ef2e0369b700d12607aebc77959c552255de6') {
        throw 'Unexpected MSI digest'
    }
    Assert-Publisher $msi 'Itty Bitty Binaries, Inc.'
    $stage = Join-Path $work.FullName 'stage'
    Invoke-RouterInstaller "/a ""$msi"" TARGETDIR=""$stage"""
    foreach ($name in 'SynchronousAudioRouter.cat','SynchronousAudioRouter.sys') {
        $driver = @(Get-ChildItem $stage -Recurse -File -Filter $name)
        if ($driver.Count -ne 1) { throw "Expected one $name" }
        Assert-Publisher $driver[0].FullName 'Microsoft Windows Hardware Compatibility Publisher'
    }

    git clone --quiet --depth 1 --branch v0.14.0 "$repo.git" source
    if ($LASTEXITCODE -or (git -C source rev-parse HEAD) -ne '2a837756de12af87b48f1dfd38a5c8710b5d372e') {
        throw 'Unexpected test harness source'
    }
    $vswhere = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft Visual Studio\Installer\vswhere.exe'
    $msbuild = & $vswhere -latest -products '*' -requires Microsoft.Component.MSBuild -find 'MSBuild\Current\Bin\MSBuild.exe' |
        Select-Object -First 1
    if (!$msbuild) { throw 'Missing MSBuild' }
    & $msbuild source\SynchronousAudioRouter.sln '/t:SarTest;SarTestClock' /p:Configuration=Release /p:Platform=x64 /p:WindowsTargetPlatformVersion=10.0 /m /verbosity:minimal /nologo
    if ($LASTEXITCODE) { throw 'Test harness build failed' }
    foreach ($name in 'SarTest.exe','SarTestClock.dll') {
        $files = @(Get-ChildItem source -File -Recurse -Filter $name | Where-Object FullName -like '*\Release\*')
        if ($files.Count -ne 1) { throw "Expected one $name" }
        Copy-Item $files[0].FullName $work.FullName
    }

    $started = @()
    $disabled = @()
    try {
        foreach ($name in 'AudioEndpointBuilder','Audiosrv') {
            $service = Get-Service $name
            if ($service.Status -eq 'Stopped') {
                if ($service.StartType -eq 'Disabled') {
                    Set-Service $name -StartupType Manual
                    $disabled += $name
                }
                Start-Service $name
                $started = @($name) + $started
            }
        }
        Assert-NoAudioInput
        Invoke-RouterInstaller "/i ""$msi"" REQUIREADMINUSER=Admin"
        try {
            .\SarTest.exe install --endpoints 1
            if ($LASTEXITCODE) { throw 'Clock registration failed' }
            # SarTest uses an MTA. Load the ASIO class factory directly as in the upstream harness.
            $asio = Join-Path $env:ProgramFiles 'Synchronous Audio Router\SarAsio_x64.dll'
            $staged = @(Get-ChildItem $stage -Recurse -File -Filter 'SarAsio_x64.dll')
            if ($staged.Count -ne 1 -or (Get-FileHash $asio).Hash -ne (Get-FileHash $staged[0].FullName).Hash) {
                throw 'Expected the x64 ASIO library from the verified MSI'
            }
            # Windows may initialize the per-user consent value on first capture.
            .\SarTest.exe run --sarasio $asio --endpoints 1 --duration 5 --iterations 1 --priority normal --results denied.json
            if ($LASTEXITCODE -ne 2) { throw 'Expected the default-denied capture to fail verification' }
            Test-DeniedReport (Get-Content -Raw denied.json | ConvertFrom-Json)
            Start-Sleep -Seconds 2
            Assert-NoAudioInput
            $settings = Join-Path $PSScriptRoot 'windows-audio-access.ps1'
            $consent = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone'
            if ((Get-ItemPropertyValue $consent Value) -ne 'Deny') { throw 'Expected an isolated default-denied account' }
            if ($env:WINDOWS_AUDIO_DEVICES -eq 'true') { Invoke-PlumbCapture blocked }
            try {
                powershell.exe -NoProfile -NonInteractive -File $settings -State On
                if ($LASTEXITCODE) { throw 'Windows microphone access was not enabled' }
                .\SarTest.exe run --sarasio $asio --endpoints 1 --duration 10 --iterations 2 --priority normal --results loop.json
                if ($LASTEXITCODE) { throw 'Synthetic WASAPI loop failed' }
                Test-CaptureReport (Get-Content -Raw loop.json | ConvertFrom-Json)
                Start-Sleep -Seconds 2
                if ($env:WINDOWS_AUDIO_DEVICES -eq 'true') { Invoke-PlumbCapture devices }
                if ($env:WINDOWS_AUDIO_CAPTURE -eq 'true') { Invoke-PlumbCapture long }
            } finally {
                powershell.exe -NoProfile -NonInteractive -File $settings -State Off
                if ($LASTEXITCODE -or (Get-ItemPropertyValue $consent Value) -ne 'Deny') {
                    throw 'Could not verify restoration of the test account microphone setting'
                }
            }
        } finally {
            try {
                .\SarTest.exe uninstall
                if ($LASTEXITCODE) { throw 'Clock cleanup failed' }
            } finally {
                Invoke-RouterInstaller "/x ""$msi"""
            }
        }
    } finally {
        try {
            foreach ($name in $started) { Stop-Service $name }
        } finally {
            foreach ($name in $disabled) { Set-Service $name -StartupType Disabled }
        }
    }
} finally {
    Pop-Location
}
