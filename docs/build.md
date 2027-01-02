# Build and test

Use Node.js 24, npm and stable Rust with `rustfmt` and `clippy`. Install the build-only Rust target with `rustup target add wasm32-unknown-unknown` before compiling Plumb. The application embeds the extractor. Commit and use both lockfiles. The first dependency and packaging tool download requires access to the package registries and vendor download hosts. Before running the native app, Rust checks or desktop packaging, [build the media executables](#build-the-native-media-executables) for the corresponding target.

```sh
npm ci
npm run dev
npm run typecheck
npm run lint
npm run format:check
npm test
npm run version:check
npm run test:version
npm run licenses:check
npm run rust:fmt -- --check
npm run rust:check
npm run rust:test
npm run build
```

`npm run build` generates frontend assets. Use `npm run format` to apply the frontend formatter.
Use `npm run dev` to load the Vite URL and development CSP from `src-tauri/tauri.dev.json`. Additional local overrides follow this file. Keep it out of release builds.

Use the [application versioning policy](versioning.md) when completing a task
or changing the application version. The version tooling tests use temporary
fixtures.

## Codex

Open the Plumb Git root as the project. Its [AGENTS.md](../AGENTS.md) links the
project skills and the instructions for native changes. The skills live in the
repository and use the same commands as other contributors.

Run `npm run check:agents` after editing the agent instructions. In a fresh
Codex CLI session from the Plumb root, inspect `codex debug prompt-input` for the
root guidance and project skill names. Run it from `src-tauri` to check the native
guidance in context. This diagnostic is available on CLI versions that expose
`debug prompt-input`.

For native development checks using synthetic data on a machine with a real
Plumb library, use a separate OS account or pass a local JSON override file to
`npm run dev -- --config <path-to-override.json>`. Set
`app.appDirectoriesOverride` in that file to an absolute path for a disposable
library outside the checkout so Vite does not watch its files. Keep the override
file and test data outside source control. When a regular Plumb instance is open, also give the disposable build a distinct Tauri `identifier` such as `app.plumb.workspacecheck` to isolate single-instance activation. Build the ordinary application without either override.

## GitHub Actions

CI checks agent instructions, TypeScript, lint, formatting, tests and the frontend build on Linux. It reuses that frontend output for Windows x64 and Intel macOS (`macos-15-intel`, `x86_64-apple-darwin`). Both desktop jobs run native Clippy and Rust tests before compilation. Both jobs build the pinned offline media tools, generate large boundary inputs locally from the small Linux corpus and run the ignored media and Chat tests. Windows also checks Rust formatting. On macOS, ordinary CI verifies the executable protocols, linked libraries and notices inside the APP. Separate Linux jobs check [dependency licenses](dependency-licenses.md) and scan for secrets.

To create installers for a commit on `main`, select **Run workflow** and enable **Build unsigned Windows and ad-hoc-signed universal macOS installers**. CI checks the Windows EXE for the offline WebView2 payload and verifies the macOS APP in the build output, mounted DMG and extracted ZIP. It checks the bundled licenses and executable markers before hashing. Download the EXE, universal DMG or zipped APP and both matching source archives (Plumb and FFmpeg) from the run's artifacts. [CI workflow](https://github.com/Rutboy/plumb/actions/workflows/ci.yml) · [Release validation](release-validation.md)

The installer dispatch defaults to `macos-15-intel`, which completed the [0.2.9 universal build on retry](https://github.com/Rutboy/plumb/actions/runs/51527132135/job/159253391135). CI logs Xcode and SDK versions, checks the Rust host against the machine, then adds both Rust targets for universal packaging. The Cargo cache shares only registry indexes and downloads, never compiled output. Installed tests still run separately on `macos-15` (Apple Silicon) and `macos-15-intel`.

If a job has no runner, no steps and a hosted runner acquisition error in the annotations, use **Re-run failed jobs** on the same SHA. If the frontend artifact has expired, rerun the full CI. For persistent allocation failures on an installer run, start a new dispatch with another standard image under **Runner for the universal macOS installer**. Keep the two native installed test matrices and both universal slices. A manual build cannot satisfy a failed PR or push check. Report persistent failures to GitHub Support with job IDs, labels, UTC times and annotations.

Each installer artifact includes `SHA256SUMS`. After extraction, run `sha256sum -c SHA256SUMS` in Git Bash or `shasum -a 256 -c SHA256SUMS` on macOS. Check the source ZIP comment against the run's full commit ID. Use a single run for both platforms. CI checks the application ID and scans packaged executables for known development markers. Rust binaries can embed local build paths. Inspect the final payload before distribution and do not distribute local test builds.

### Installed acceptance

On `main`, run **Installed Plumb acceptance** or **Installed offline checks** manually with the numeric `run_id` of a successful installer dispatch on the same commit. The [candidate check](../.github/actions/candidate/action.yml) verifies the workflow, event, repository, branch, SHA, source ZIP comment, exact installer list and digests. Download and retain the complete set and run evidence before the seven-day installer retention expires. If unavailable, create a fresh build and repeat acceptance for its hashes.

- **acceptance** runs Windows clean install, standard user, scaling, workspace, backup, crash and timing scenarios plus first launch and populated libraries on both Mac architectures. The Mac first-launch job checks meeting, note, task and Chat draft persistence across restart, removal and reinstall from the same DMG. Populated and upgrade jobs check that the storage report is complete before starting a backup. It records a Gatekeeper assessment of a separate copy with a synthetic quarantine attribute. Complete the [browser and Finder checklist](release-validation.md#macos-browser-and-finder-acceptance) on the same packages.
- **latest** verifies the published 0.15.0, 0.9.0 and 0.2.9 installers by SHA-256 and opens schema 26, 18 and 11 libraries respectively before upgrading on Windows and both Mac architectures. The 0.15.0 and 0.9.0 fixtures include Chat history, drafts, preferences, memory, a board task, a shared calendar and a meeting note with WAV audio. Compare the records and media after restart and check that no external Chat access was granted. Windows also restores both upgraded fixtures after reinstall. The 0.15.0 library includes a startup workspace and legacy attachments without digests. Check that the storage report counts both the referenced and unassigned files and offers neither for removal. Separate clean jobs exercise both provider profiles with synthetic credentials, replacement, restart and deletion. The installed Windows Chat smoke checks drafts, generated output, scoped data and memory with synthetic fixtures and blocked external traffic.
- **upgrades** downloads and verifies the published 0.2.7 EXE and DMG on Windows and both Mac architectures. It also rebuilds pinned 0.2.8 and 0.2.5 fixtures on both platforms and 0.2.3 on Windows. The 0.2.8 baseline uses the unpublished draft's source at `d150433`. Rebuilt fixtures have their own hashes. The generator applies migrations through the original schema (10 for 0.2.3 and 11 for these later baselines). Fresh and upgraded candidate libraries must match the current migration count. Run `node --test scripts/performance-library.test.mjs` locally to check fixture generation in temporary directories.
- **memory** runs the separate Windows control and two-hour soak. **Installed offline checks** temporarily blocks guest networking during test phases and checks connectivity after restoration.

Use only the named GitHub-hosted disposable runners. The installed workflows use the ordinary application profile and can change the guest account, clock zone, firewall, network and desktop. Never run their helpers on a development machine or simulate the runner environment. The local smoke commands below are separate. Test absence of WebView2 on a clean image that already lacks the runtime.

## Windows x64

Install Visual Studio Build Tools with **Desktop development with C++**, the Windows SDK, and Microsoft Edge WebView2 Runtime for development. Use the x64 MSVC Rust toolchain.

```powershell
rustup target add x86_64-pc-windows-msvc
npm run build:desktop -- --target x86_64-pc-windows-msvc --bundles nsis -- --locked
```

The bundle is an EXE under `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. It installs per user and embeds the WebView2 offline installer. Development and alpha builds use unsigned Windows packages. See [Windows signing preparation](signpath.md) for the conditional trusted signing process. [Tauri Windows installer guide](https://v2.tauri.app/distribute/windows-installer/)

## macOS Apple Silicon and Intel

Run on macOS with the Xcode command-line tools. Build both architectures into one universal app, or substitute one of the two target triples for a single-architecture build.

```sh
xcode-select --install
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run build:desktop -- --target universal-apple-darwin --bundles app,dmg -- --locked
```

Tauri uses the macOS overlay's `signingIdentity: "-"` to ad-hoc sign the complete APP before bundling the DMG. The same overlay includes the audio-input entitlement so macOS can prompt for microphone permission when the user requests recording. This uses the native toolchain with zero signing credentials. The minimum macOS version is 13.0. The output is under `src-tauri/target/universal-apple-darwin/release/bundle/`.

```sh
bundle=src-tauri/target/universal-apple-darwin/release/bundle
bash scripts/verify-macos-app.sh "$bundle/macos/Plumb.app"
ditto -c -k --sequesterRsrc --keepParent "$bundle/macos/Plumb.app" Plumb-universal.app.zip
```

Verify the APP again after opening the DMG and extracting the ZIP. The verifier checks bundle integrity and the signed audio-input entitlement on both architectures. Gatekeeper may still reject an ad-hoc app without Developer ID and Apple notarization. See the [Tauri signing guide](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing) and the [browser and Finder checklist](release-validation.md#macos-browser-and-finder-acceptance).

## Build the native media executables

Before Rust tests or Tauri builds, download the
[FFmpeg 8.1.4 source archive](https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz)
for the isolated build host and run the pinned recipe from the repository root.

```sh
bash scripts/build-media.sh <rust-target-triple> <path-to-ffmpeg-archive>
```

On Windows use a MinGW-w64 Bash environment with GNU Make, binutils, an xz-capable
tar and Node.js 24 to build the x64 helpers, then run the ordinary MSVC Tauri
build. On Apple Silicon and Intel macOS use the matching target, Xcode command
line tools, GNU Make and Node.js 24. Use `MAKE=gmake` for Homebrew GNU Make. For a universal package, pass `universal-apple-darwin` on a clean build host to build both architectures and combine the helpers with `lipo`. A Linux x64 build can exercise the native
decoder with a C toolchain, binutils and GNU Make. The recipe prepares
`src-tauri/.tooling/media-bin` and `src-tauri/.tooling/media-notices`. Tauri
packages the executables as sidecars. The installed application resolves their
fixed names beside its own executable. It requires no download or additional
installation during audio processing.

Run the fixture-driven Rust tests with `PLUMB_TEST_MEDIA_CORPUS` pointing to the
[generator's](#synthetic-media-fixtures) absolute `fixtures` directory. Point
`PLUMB_SYNTHETIC_CLIPS` at the same directory for the Chat container tests.
After generating `--limits`, run

```sh
npm run rust:test -- --lib -- --ignored --test-threads=1 corpus_ video_is_opaque_in_ordinary_import_and_audio_via_drop_ticket recordings::tests::containers three_hours_without_buffering_the_file
```

The `corpus_` tests also take audio extracted from E-AC-3 through ZIP export,
import, backup and restore, checking the remapped Markdown reference and file
bytes after reopen. Rust tests load the bundled helpers from the Cargo profile
selected by tauri-build even when the test executable runs in a nested build
directory. For sidecars located elsewhere, `PLUMB_TEST_MEDIA_BIN` points to a directory with
`plumb-ffmpeg` and `plumb-ffprobe` (with the Windows executable suffix there).
Use the same build recipe when checking the release configuration.

For recording recovery, set `PLUMB_TEST_RECORDING_ENCODER` to an absolute path
to a test-only FFmpeg with lavfi, libopus and AAC. CI uses a hash-checked
imageio-ffmpeg 0.6.0 wheel outside the bundle. Only fixture generation uses
this encoder. The app and its tests decode through the packaged media tools.

```sh
npm run rust:test -- --lib -- --ignored --test-threads=1 recording_recovers_playable_ recording_retries_publication_
npm run rust:test -- --lib -- --ignored --test-threads=1 recording_recovers_at_and_beyond_three_hours recording_save_enforces_one_second_tail_and_download_recovers
```

The existing `exhausted_volume_` suite includes recording recovery. Set
`PLUMB_TEST_RECORDING_OUTPUT_VOLUME` to a writable test directory on a separate
volume with free space. Use only a verified disposable, empty 8–128 MiB
NTFS or APFS test volume for `PLUMB_TEST_SMALL_VOLUME`. The test fills that
volume, decodes a download on the other volume and retries after space returns.
See the guarded [CI setup](../.github/workflows/ci.yml).

## Installed-product checks

1. Use a disposable OS account or empty library. Install the release package and launch it with networking disabled. Verify that first launch opens a personal workspace.
2. Create and reopen a note and a dated journal entry. Check Markdown and rich editing, history, trash, search, tags, folder navigation and workspace isolation.
3. Try a native file selection, file drag and drop, clipboard image, image download, audio upload, playback and microphone recording. Check native dialogs and the OS microphone prompt on each target.
4. Create a board from a folder, edit and drag cards, schedule and toggle a Markdown checklist, create an event and import an ICS with time zones, recurrence and exceptions.
5. Switch English/Russian, verify menus and keyboard shortcuts, test light/dark themes, and close/reopen the app with an unsaved edit.
6. Create a backup, restore it into the test library, and verify that the contents, media and history match the snapshot. Open an HTTP(S) link explicitly and verify that the system browser receives it.

The Windows automated smoke script connects to a disposable installed app’s WebView2 for frontend and IPC checks. It is complementary to the native dialog, OS-offline and macOS checks above.

```powershell
$env:PLUMB_TEST_INSTALL = 'C:\path\to\installed\plumb.exe'
$env:PLUMB_TEST_RECORD = '1'
npm run test:desktop
```

Use an empty data directory for the first-run smoke test. The script writes fixtures and refuses a library it did not create. If a normal Plumb library already exists, build a separate release executable with Tauri's `app.appDirectoriesOverride` pointing to a dedicated test directory and pass that same directory as `PLUMB_TEST_LIBRARY`. The smoke test checks the executable's media directory against the requested test location before writing fixtures.

The script uses a temporary WebView2 profile, a loopback proxy that rejects outbound traffic from the test process, and CDP request interception. `PLUMB_TEST_RECORD` enables a synthetic microphone in that test WebView to exercise the recording controls without accessing the physical microphone.

Set `PLUMB_TEST_DOWNLOADS` to the Windows Downloads folder to exercise the Markdown menu action and verify the bytes and distinct filenames. The script uses a unique synthetic title and removes the two verified exports.

### TinyASR on Windows

Use the isolated desktop build and a fresh disposable library described above.
Prepare a directory containing two clear synthetic recordings, `ru.webm` and
`en.webm` (Opus, one language each), and a short `speech.mp4` with spoken
audio. Use multi-sentence speech with a known reference and no music.
Set `PLUMB_TEST_SPEECH` to this directory. With `PLUMB_TEST_INSTALL` and
`PLUMB_TEST_LIBRARY` pointing to the matching disposable installation, run
`npm run test:desktop -- --tinyasr`. This opt-in test downloads the real
39.2 MB package. It exercises cancellation, installation, provider selection,
automatic and manual dictation through IPC, an unsent Chat video, two restarts
and removal with the transcript preserved. Never put keys in this profile.

Add `PLUMB_TEST_RECORD=1` to exercise dictation in both the editor and Chat
through WebView2's virtual microphone. In the same fixture directory, include a
short `ru.wav` in mono 16 kHz PCM16 and its complete UTF-8 reference text in
`ru.txt`. The harness adds silence around the speech, sets one-pass playback,
and stops capture based on the fixture duration. The phrase must match in both
editable fields word for word, ignoring case and punctuation.

The harness blocks external WebView requests. To verify native offline behavior
separately, install the model in Settings or from the microphone offer on an
isolated test machine, then take that machine offline and restart. Exercise the
microphone in both composers, a note audio block, and audio and video in Chat.
Record network attempts from the native process and its children, inspect the
saved results after reopening and check that cancelling a long file preserves
its completed parts. Record time to first load, input duration, inference time,
peak working set and UI interaction latency. For each language report total
word edits over reference words on the same fixtures, with the normalization
rules. Repeat on each supported macOS architecture. WebView traffic alone
cannot establish the native network result.

### Stage 2 transfer

Use a fresh disposable library and the Windows smoke setup below with `PLUMB_TEST_DOWNLOADS` set to the actual Downloads directory. Run `npm run test:desktop -- --transfer`. The test uses WebView2 file drag events, the real Rust commands, the supplied synthetic KakDela ZIP and a restart. It leaves synthetic documents in Downloads and copies them into .tooling/desktop-smoke. To test the exported file, set `PLUMB_TEST_REIMPORT` to the absolute path of that ZIP and rerun with a second empty test library. This second pass also exercises transfer-media.zip and a folder drop. Use the same binary revision. See [the manual protocol](transfer.md#manual-acceptance) for native picker, media, PDF and interrupted-operation checks that need additional evidence.

### Stage 2.2 acceptance

Use the [disposable Windows setup](#stage-2-transfer), including the matching app directory override, real Downloads location and separate WebView2 profile. Use Node 24, Python 3.11+ and PyMuPDF for independent inspection. Reserve room for the seed, Downloads, smoke copy, two libraries, their WALs and temporary transfer files. Keep synthetic profiles out of Git.

1. Run both ordinary transfer passes, the PDF checker and the [previous-stage protocol](#stage-1-parity). Check one selected workspace as well as all workspaces. Save a backup after reimport, add a note, restore and compare. Repeat the [manual matrix](transfer.md#manual-acceptance) in English and Russian at 1180×780 and 680×520, light and dark.
2. With PLUMB_TEST_LARGE=1, run the [large procedure](#stage-21-acceptance). The default generates the legacy stored v1 seed. PLUMB_TEST_IMAGE=1 adds one shared 4096×3072 BMP of 36 MiB plus header in a v2 seed. Combine with PLUMB_TEST_ZIP64=1 for the 4,097 MiB file and PLUMB_TEST_CANCEL=1 for cancellation and retry. Keep image and ZIP64 flags through comparison and clean reimport, clearing the cancellation flag. Require the editor to display the original dimensions.
3. Separately set only PLUMB_TEST_LARGE=1 and PLUMB_TEST_STRESS=1. Generate with python scripts/transfer-library.py, run npm run test:desktop -- --transfer and compare the closed library with python scripts/transfer-library.py PATH. Set PLUMB_TEST_REIMPORT to the absolute .tooling/desktop-smoke/stress-export.zip and repeat in a fresh library. The fixture has 32,003 records, two spaces, five long Unicode folder names, shared files, a Journal entry and a 17 MiB note. Quotation marks force the encoded text beyond 192 MiB. Check the ZIP CRCs and the total size of .json members with Python zipfile. Run npm run rust:test -- --lib v2_large_central_directory_round_trip -- --ignored for 65,536 Markdown members with long paths, ZIP64 count fields and a directory larger than 40 MiB.
4. Sample RSS for the app and its WebView2 children every 250 ms, recording both native and combined peaks. Record logical sizes of .note-import-* contents plus IPC temporary files, and the marker-matched .partial in Downloads separately. Hard links share blocks. Samples can miss short peaks. Keep SQLite and WAL sizes separate. Use the same records with different binary volumes to compare memory.
5. Interrupt the isolated app during the native copy when the private marker and matching partial exist. Restart with the same library. Require both files to disappear and the source count and hashes to match. Repeat while saving an import. Verify SQLite rollback or one committed receipt, no extra media, a successful retry and no second append after an interrupted reply. Deny writes on a disposable directory and repeat with permissions restored.
6. For real space exhaustion use a disposable Windows VM with a small mounted NTFS VHDX or a macOS VM with a size-limited APFS disk image. In a separate account direct Downloads there, then repeat with the app directory there. Limit free space before copying, after staging and during database publication. Never fill the system drive. Check the old archive, closed database and media hashes, restart and retry on a volume with enough space.
7. For release validation disconnect network adapters in the isolated test OS. Stage 2 accepts a VM-wide Internet block with before, during and after probes on Windows. Use physical Explorer or Finder drops and native pickers, including cancellation. On an interactive Mac running macOS 13 or later use the same synthetic inputs with WKWebView and inspect both PDFs in Preview. In each viewer select, copy and search mixed Latin, Cyrillic, 漢 and 😀. Activate HTTP and HTTPS and verify the full address. Observe mailto and tel handoff with test handlers, cancelling before sending or dialing. Record OS, WebView, viewer, SHA and results. CI compilation supplies no evidence about these interactions.

#### Final technical acceptance

30 December 2026. Clean start at 3924a71812447c0c60b712335bc84f9a3ab032e4 on stage-2-portability, main 59a2a1c and KakDela 3352679. Plumb stayed at 0.17.0. All runs below used Windows NT 10.0.26300, WebView2 159.0.4402.78 and an isolated release-mode Tauri executable with an app directory override. These runs do not establish installer or Mac UI behavior.

| Revision | Checks and observations |
| --- | --- |
| eb74690 | A 32,003-row fresh round trip took 38.582 / 60.327 / 31.290 s for import, export and reimport. Peak native / combined RSS on the first pass was 436.2 / 1,343.7 MiB. The ZIP had 32,133 members, 114,232,982 Markdown and 18,930,817 index bytes. Export now runs the clean import planner before writing. Other checks ran concurrently. |
| eb74690 | A 4,357,382,469-byte ZIP64, 1,003 rows, 4,097 and 5 MiB files and the 36 MiB BMP took 24.790 / 24.564 / 24.825 s, with 39.6 / 1,006.2 MiB peak RSS on the first pass. Both datasets passed CRC, closed database and hash comparisons after import and clean reimport. Both ZIP64 cancellations and retries passed. The separate 65,536-file ZIP64 Rust test passed. No physical 64 GiB run. |
| 54a5eab | Added the media fragment check. All 14 active store transfer tests passed including exact limits in both page orders. Repeated the legacy high-resolution warning, changed-file rejection and retry, backup/restore, file and folder picker open/cancel, eight language/theme/viewport cases, T15, E22, N25, L01, L05 and two Markdown byte comparisons. The broken PNG initially passed load and decode without showing a warning. |
| 4503aa5 | The editor now requests a one-pixel bitmap from the loaded surface and releases it. On clean reimport N0000 showed the working BMP and an unavailable preview with a download action for the broken PNG. All 1,003 bodies and four original hashes matched on both passes. Repeated the ordinary KakDela, one-workspace, reimport and media flows. MuPDF verified both 12-page PDFs (809c5b29), all four URI targets, selection text, 120 rows and one searchable occurrence each of 漢 and 😀. Chrome 159.0.8154.113 copied the mixed sample including both symbols on eb74690 with the same PDF writer. |

The first Explorer probe stopped before mouse-down because Windows reported Chrome at the item coordinates. The [automated transfer acceptance](#automated-transfer-acceptance) below supersedes that result. Earlier open items in this log are historical snapshots.

The full frontend suite passed 1,366 tests with four skipped. Eight reference files passed 129 tests. An early Windows sandbox run at eb74690 failed 19 Rust tests including OpenSSL signal-pipe access errors. Outside the sandbox the final native code at 54a5eab passed 247 with eight ignored and 13 credential failures in AI, subscriptions and CalDAV. All three isolated credential probes failed. The Windows CI job now provisions a private fixed 96 MiB NTFS VHDX, validates the disk and runs the same two volume probes as APFS. Check both job logs for the current PR head. Native volume tests and manual app acceptance are separate.

#### Automated transfer acceptance

30 December 2026 · Plumb 0.17.0 · PR [#23](https://github.com/Rutboy/plumb/pull/23). Clean starting point `2c1a2d6`, application code `4503aa5`, KakDela `3352679`. The app and lockfiles are unchanged. The [audit](product-parity-audit.md#d--данные) separates functional parity from platform coverage. Windows desktop acceptance and a successful automated macOS build and test run are the stage gate. Interactive macOS coverage remains a release obligation. No owner test session is needed.

**Windows desktop.** Windows 10.0.26300, WebView2 159.0.4402.78, schema 27. The isolated Tauri release binary had SHA-256 `f3e00d27b60eb23559c646bb3df25b21e8d6ae3f9b826db631c2f4dd4ae01478`. The following runs used synthetic profiles. The native gesture run used English, light theme, 1180×780 and a 2560×1440 desktop. The separate RU/EN, light/dark, 1180×780 and 680×520 matrix, native file and folder open/cancel, backup/restore and T15/E22/N25/L01/L05 passed on the same transfer implementation.

| Probe | Observed result |
| --- | --- |
| [Explorer](../scripts/transfer-explorer.ps1) | Windows kept Chrome in front of the earlier probe. Activate each window with temporarily attached input queues, focus the UI Automation ListItem, convert the WebView drop centre to screen coordinates and verify both root HWNDs and the cursor. The successful run used (291, 219) → (1538, 560). TXT, MD, the folder with A/B/Plan.markdown and 2026-03-01.md, then transfer-media.zip produced four receipts and five notes after restart. Plan was in B under A. The day had one divider and one append. Seven attachments, one invalid date skipped, two image warnings and SQLite integrity OK. A separate native drop of kakdela.zip produced eight records and one receipt. |
| Scope | Imported the existing one-of-two, two-of-three and all-three exports into three clean profiles. Checked ZIP CRCs, record counts (5, 1,003, 1,004), dates, one receipt each, database integrity and 2, 4, 4 original SHA-256 digests. Mapped by source name. N0000 linked to the restored local N0002 and remote Target. Only the last profile contained ThirdMarker. Its Markdown was empty as exported. The earlier two nonempty byte comparisons also passed. |
| Scale and interruption | Final 32,003-row import/export/reimport took 36.507 / 21.713 / 24.163 s. The 4,357,382,469-byte ZIP64 took 23.970 / 16.818 / 20.275 s. CRC, body, date, placement, link and three original digest comparisons passed. Cancellation left no published output. Restart removed a private partial after forced exit. Termination during import after WAL growth from 32,992 to 8,602,592 bytes left zero notes, stage directories and managed media on reopen. Retry committed once. The unreadable PNG downloaded intact (34,603,449 bytes, SHA-256 `610dea6e33c2012f684cbf2d9f40a629f7352262599df360098f8394706304f7`). The 64 GiB boundary has accounting coverage only. |
| [PDF handlers](../scripts/verify-transfer-uris.py) | MuPDF 1.28.7 read both 12-page PDFs from fixture 809c5b29. Windows ShellExecuteExW invoked a unique temporary class and verb for each annotation. Ten exact matches across the two documents, including a split HTTPS label in each. Targets were `https://example.org/plumb?q=1#test`, `http://example.org/path%23name?p=%25#end`, `mailto:qa@example.org?subject=Plumb%20test` and `tel:+12025550123`. No default association changes, messages or calls. This tests Shell dispatch of the actual annotation targets. Chrome click interception covered HTTP(S) separately. Default mail and phone applications were deliberately excluded. |

To reproduce the gesture run, use [the smoke setup](#stage-2-transfer) with a fresh library and an idle interactive desktop. Run `npm run test:desktop -- --transfer --explorer` with no large or reimport flags. Allow room for Explorer on the left and Plumb on the right. The harness stops if another window covers either endpoint. Four reports are saved under `.tooling/desktop-smoke/explorer-*.png`. For handler verification use the ordinary two-pass smoke and run `python scripts/verify-transfer-uris.py FIXTURE` after the [PDF checker](#stage-21-acceptance). Only the four synthetic addresses are accepted.

**Windows VM.** [Windows Server 2022 x64 log](https://github.com/Rutboy/plumb/actions/runs/52799042744/job/163433274575#step:14:1), `dc02dc7`, WebView2 131.0.2903.86. The normal build passed 260 Rust tests with eight ignored. The two additional native NTFS probes reported error 112. [The hosted script](../scripts/transfer-vm.ps1) then rebuilt with the disposable directory override, with both test libraries and redirected Downloads on the validated fixed 96 MiB NTFS VHDX. It uses the same outbound Internet block as [offline checks](../scripts/offline.ps1). The VM probe reached GitHub before isolation, failed before Plumb launched and after the last restart and PDF render, then succeeded after removal of the firewall rule. Network adapters stayed up. Loopback was available for WebView2 automation. This establishes Internet isolation, without claiming physical disconnection or testing LAN access. The script restored Downloads and the CI job detached the image.

[The running app test](../scripts/transfer-volume.mjs) used CDP drops, separately from Explorer above. It imported nested Markdown, TXT and the media ZIP with a file enlarged by 10 MiB. Both failures displayed “Transfer failed. Check pending saves, paths, files and free space.” With 4,194,304 bytes free, export left the output directory unchanged, the source text and media hashes intact and no private partial. After releasing space the ZIP passed all CRCs. With 786,432 bytes free after staging in the second library, import left zero notes, receipts and published attachments. Closing the preview removed the stage. Retry restored four records with one receipt after restart. The ZIP SHA-256 stayed `2dd98fc8c79c9e5806565c08fb2250e998e939890c61c0a6e8cc353d8679b24d`. Five local images rendered, Gallery.md matched the stored bytes and PyMuPDF 2.3 opened and rendered Gallery.pdf with its text and images while offline. No network or disk settings on the development machine were changed.

**macOS automation.** [macOS 15.8.3 Intel, 24H241](https://github.com/Rutboy/plumb/actions/runs/52799042744/job/163433274669) passed Clippy, 258 Rust tests with seven ignored, release compilation and two additional [128 MiB APFS probes](https://github.com/Rutboy/plumb/actions/runs/52799042744/job/163433274669#step:15:1) with error 28. The [WKWebView startup check](https://github.com/Rutboy/plumb/actions/runs/52799042744/job/163433274669#step:16:1) launched the built binary with no library and observed the frontend bootstrap create exactly one workspace and zero notes. The renderer version was not captured. The [full run](https://github.com/Rutboy/plumb/actions/runs/52799042744) passed all six jobs, including 1,366 frontend tests with four skipped on Linux.

Before a Mac release, run the interactive rows below on macOS, including Finder, picker cancellation, workspace mapping, large and damaged media, audio playback, Preview text and URI actions, adapter-down transfer, interrupted operations, storage errors in the UI, backup and clipboard. The automated results cover neither these interactions nor a packaged installer. This stage does not require the product owner to perform them.

The final CI harness also applies temporary outbound blocks for Plumb and each installed WebView2 executable on all profiles, covering remote addresses beyond the VM Internet rule. It removes those rules in the same cleanup path. Each independent media scenario runs with the VM Internet block and a connectivity probe before launch and after exit. Only between scenarios, once Plumb has exited, the VM reconnects for the Actions runner. The transfer export, reimport and PDF checks share one continuous offline interval.

#### Final platform checklist

Use the implementation SHA in the evidence above or the PR head after confirming `git diff IMPLEMENTATION HEAD -- src src-tauri package.json package-lock.json` is empty. In a disposable account check out the commit, follow [platform setup](#windows-x64) or [Mac setup](#macos-apple-silicon-and-intel), install the wasm target and run `npm ci`. Build with `npm run build:desktop -- --no-bundle -- --locked` and launch `src-tauri/target/release/plumb` (Windows adds .exe). For each clean import use a fresh account or rebuild with the [directory override](#codex) and a unique identifier. Never restore over a real library. No service credentials are required.

For every row record SHA, OS build, WebView2 or WebKit build, viewer version where applicable, fixture, language, theme, viewport, input method, expected and actual outcome, pass/fail and a screenshot or log. Repeat affected UI checks in RU/EN, light/dark, 1180×780 and 680×520, mouse and keyboard. Record Escape, focus return, progress, cancellation and errors. The rows cover WKWebView on a real Mac. Use this matrix for remaining macOS release validation and Windows regressions. Use [manual fixtures](transfer.md#manual-acceptance) and steps 1–7 above for the detailed assertions.

| Case | Preparation and actions | Expected result and evidence |
| --- | --- | --- |
| Launch, pickers and drop | Start empty. Open Storage, cancel both native pickers, select tests/fixtures/kakdela.zip and map both sources. In Finder or Explorer drag a loose TXT and a folder containing A/B/Plan.markdown and 2026-03-01.md. Repeat with tests/fixtures/transfer-media.zip. | Capture the native selection and report. Expect the counts in manual steps 2–3, A/B hierarchy, a Journal day, both same.txt files, working audio and no duplicate drop. |
| Scope and original bytes | Add a third workspace with one marker note. Export one, two, then all three. Inspect ZIP paths. Import each into a clean profile. Export the marker separately as Markdown. | Save member lists, Markdown byte comparison and original hashes. Only selected notes appear. Check wiki links and explicit cross-space links with both endpoints selected. |
| Large and damaged | Generate and compare the two large cases above. Separately set PLUMB_TEST_LARGE=1 and PLUMB_TEST_DAMAGED=1 only, generate with `python scripts/transfer-library.py` and repeat both passes. Open N0000 and download the unavailable original. | Save the 32,003-row and ZIP64 comparisons and the damaged case's four hashes. The 36 MiB BMP displays at 4096×3072. The 33 MiB PNG has valid header, CRC and seal but invalid IDAT. Expect a stable message and working Download. Check the note remains editable. |
| PDF and handlers | Use the long mixed-script sample in scripts/transfer-smoke.mjs, manual step 6 and both note types. In Preview or Chrome select, copy to plain text, search and activate all four annotations. Use recording test handlers for mail and phone in the disposable account. | Attach both PDFs, copied text, search hits and received URIs including query and fragment. Require 漢 and 😀 exactly once. Cancel before sending or dialing. |
| Offline | After building, disable network adapters in the isolated OS, verify connectivity is absent, restart and repeat the picker, ZIP, Markdown and PDF flows. | Capture adapter state, progress, successful reports and opened local outputs. A proxy alone does not qualify. |
| Recovery | Follow steps 5–6 above with the large seed. Cancel, force-quit the isolated app during staging and publication, restart, retry. Repeat under real pressure on a separate mounted NTFS or APFS test disk. | Record the actual OS error, before/after hashes, private files and receipt count after reopening. Require no partial publication or duplicate append and a successful retry. |
| Backup and regressions | Back up the imported profile, add a marker, restore, restart. Follow [stage 1](#stage-1-parity) steps 1–5 using Command on macOS. | Compare the restored notes and media with the pre-marker state. Save the T15, E22, N25, L01 and L05 clipboard, conflict, identity and Markdown evidence. |

The large comparison script requires the Windows harness marker. For a manually created isolated library, close the app and copy its database, WAL if present and media into a **separate disposable comparison directory**. Create an empty .plumb-smoke-profile only in that copy, then pass the copy to the Python comparison with the generation flags unchanged. For the two-space fixture map Alpha to the empty default workspace and Beta to a new one. Keep this data separate from the three-workspace scope test.

#### Stage 2.2 historical evidence

**Windows observations, 30 December 2026, Plumb 0.17.0.** Separate synthetic WebView2 profiles passed the real KakDela ZIP, one and two workspace exports, reimport, five image formats, two same-name files, M4A playback, folder placement, Journal append, picker selection and cancellation for files and folders, eight language/theme/size combinations and native backup and restore. T15, E22, N25, L01, L05 and two Markdown byte comparisons passed. Drag was injected through CDP. External requests were blocked inside the test process.

Both the light note and dark Journal PDFs had 12 pages and passed MuPDF checks for 120 rows, 90 Cyrillic samples, last input, images, margins and all four schemes. MuPDF extracted and found both fallback characters. PDFium omitted both from extracted text. Chrome 159 selected and copied the mixed Cyrillic and Latin heading and followed HTTP and HTTPS links with queries and fragments preserved under local interception. System handler dispatch remains open.

An initial stress import exceeded the 180 s smoke timeout during repeated full scans of the search index. After process termination, reopen found zero notes, no staged files and no managed media. Inserting new text directly fixed the scans. A subsequent run committed all 32,003 records and passed database comparison, but the normal 7.5 s click deadline expired during workspace refresh. The stress case now waits explicitly for Done to become enabled. Termination during a ZIP64 export left a private partial which was removed on reopen with all 1,003 source records intact.

**Measured runs on Windows NT 10.0.26300, WebView2 159.0.4402.78.** The 32,003-record ZIP had 32,133 entries, 114,232,982 Markdown bytes and 18,930,817 index bytes. The 1,003-record ZIP64 had 1,011 entries and 4,357,382,469 bytes. Both passed independent CRC checks. Both clean reimports matched all Markdown after ID substitution, two workspace groups, five folders, the Journal date, destination IDs, three shared attachment sizes and SHA-256 values. The large BMP opened at 4096×3072. Both cancellations and retry passed with the ZIP64 seed. The smaller control used a56e9d3. The first table retains the earlier stress and ZIP64 measurements for comparison.

| Pass | Import / export, seconds | Native / combined peak RSS, MiB | Stage plus spool / Downloads partial, MiB |
| --- | --- | --- | --- |
| 1,003, legacy v1 control, 262 MiB of files | 5.383 / 5.029 | 73.8 / 899.1 | 277.3 / 279.5 |
| 1,003, v2 control reimport | 9.757 / — | 54.0 / 680.6 | 279.5 / — |
| 32,003, seed and export | 74.223 / 64.813 | 1,624.1 / 5,394.6 | 561.8 / 435.7 |
| 32,003, clean reimport | 50.683 / — | 205.9 / 1,336.0 | 539.0 / — |
| 1,003, ZIP64 seed and export | 19.273 / 20.932 | 54.2 / 1,039.3 | 4,155.5 / 4,155.5 |
| 1,003, ZIP64 clean reimport | 25.874 / — | 91.7 / 754.4 | 4,155.5 / — |

After a56e9d3, the transfer path moved raw Markdown into separate files, batched the versioned workspace read and started newly imported branches above 1,000 records collapsed. An earlier restart missed the 20 s smoke deadline. Profiling on the same disposable library measured 39.3 s with all five branches expanded and 6.8 s with them collapsed. The updated smoke passed with the original start deadline. Expanding very large branches may still be expensive.

| Follow-up | Import / export, seconds | Native / combined peak RSS, MiB | Stage plus spool / Downloads partial, MiB |
| --- | --- | --- | --- |
| 32,003, seed and export | 38.671 / 22.732 | 363.3 / 1,241.3 | 535.0 / 435.7 |
| 32,003, clean reimport | 33.267 / — | 135.9 / 1,110.7 | 534.7 / — |
| 1,003, ZIP64 seed and export | 18.455 / 13.706 | 38.0 / 977.8 | 4,172.5 / 4,155.5 |
| 1,003, ZIP64 clean reimport | 19.825 / — | 50.7 / 769.1 | 4,172.5 / — |

The 32,003 pass includes waiting for the UI refresh before timing import completion. The smaller pass stops the import clock at the report. Combined memory includes shared pages and opening the workspace. Large text and normal workspace refresh are still expensive. Compare the binary-heavy pass with the smaller binary control in stage 2.1. The streamed files did not require their full size in resident memory.

The reference checkout passed 129 tests in eight import, export, dialog and PDF files. Plumb passed 1,360 frontend tests with four skipped, including 23 focused transfer tests. Local Rust reported 245 passed, 13 failed and eight ignored. The same credential-dependent tests as stage 2.1 failed in AI, subscription and CalDAV suites, including the three isolated credential probes. The separate ZIP64 directory test passed. The full local native suite remains red.

**Volume tests.** Set PLUMB_TEST_SMALL_VOLUME to an empty directory on a dedicated local test volume of 8 to 128 MiB. Never use a normal data volume. Run npm run rust:test -- --lib exhausted_volume_ -- --ignored --test-threads=1 --nocapture. The probe must receive StorageFull. One test checks an existing download, partial cleanup, attachment and Markdown staging and retries. The other requires SQLite WAL support. It leaves about 512 KiB free for a 2 MiB import, checks rollback and the missing receipt, releases pressure and verifies a single committed note after retry, reopen and replay. The macOS CI step creates a private APFS image, checks its mount and capacity and detaches it on exit.

On Windows the production ZIP writer, attachment staging and Markdown spool hit real error 112 on a separate 8 MiB WSL tmpfs. The previous ZIP survived, private files were cleaned and retries on a larger volume succeeded. The WSL network path returned SQLITE_BUSY at WAL setup, so this run does not establish SQLite behavior on a full local NTFS volume. Use a disposable VM for the remaining native Windows check.

**Open at 3924a71.** Interactive macOS, physical drag, system-wide offline runs, handler dispatch and Windows native volume acceptance remain pending. A 64 GiB physical round trip would require more than 320 GiB for five copies before temporary storage. The production budget test accounts for 64 GiB plus one byte and actual ZIP64 I/O is exercised above 4 GiB. Keep acceptance open.

### Stage 2.1 acceptance

Use the stage 2 setup above, the same desktop build and a fresh disposable library per pass. The regular smoke now switches documents during PDF export. Its reimport pass prepares two long control documents with images, audio and files. With PyMuPDF available outside the application, run `python scripts/verify-transfer-pdf.py FIXTURE` using the ID logged after “Verified managed image PDF”. Inspect the page PNGs in .tooling/desktop-smoke and select and copy in a second viewer. Activate the example.org annotation and verify the query and fragment. The check script extracts text without OCR and requires the last marker, 120 distinct rows, 90 Cyrillic samples, headings, lists, task, quote, code, labels, images, margins and URI destinations. The application does not depend on Python.

For a large test run `python scripts/transfer-library.py`. Set PLUMB_TEST_LARGE=1, unset PLUMB_TEST_REIMPORT and run `npm run test:desktop -- --transfer`. Compare the closed library with `python scripts/transfer-library.py PATH_TO_TEST_LIBRARY`. Repeat in a fresh profile with PLUMB_TEST_REIMPORT pointing to .tooling/desktop-smoke/large-export.zip. Run the same comparison again. PLUMB_TEST_CANCEL=1 adds cancellation and retry to the first pass. Do not mix this mode with the normal fixture. Set PLUMB_TEST_ZIP64=1 during both generation and comparison to use a 4,097 MiB file. Keep at least 25 GiB free across the input, two libraries and Downloads for that test.

**Windows WebView2, synthetic Tauri build, 30 December 2026.** The seed and exported ZIP each represent 1,003 records, two workspaces, five folders, a Journal date, 18,112,447 bytes of exported Markdown and two shared files of 257 and 5 MiB. Both files are referenced from one space. Independent read-only SQLite checks compared all bodies, destination IDs, date, placement and SHA-256. Python zipfile verified CRC. Wall time includes UI and IPC. RSS was sampled at 250 ms intervals on the application and its WebView2 children. The sum includes shared pages and other UI work. It is not a measurement of private allocations.

| Pass | Time | Peak sampled native RSS | Peak sampled combined RSS |
| --- | --- | --- | --- |
| Seed import and export | 10.302 s and 5.573 s | 67.6 MiB | 873.0 MiB |
| Clean reimport | 10.762 s | 52.2 MiB | 659.7 MiB |
| ZIP64 seed import and export, 4,102 MiB of files | 28.884 s and 21.864 s | 55.3 MiB | 967.1 MiB |
| Clean ZIP64 reimport | 39.416 s | 52.9 MiB | 713.5 MiB |

The ZIP64 variant also passed both independent database and media comparisons. Killing the synthetic app during a later ZIP64 export left a private partial that was removed on reopen. Both workspaces still held all 1,003 records. A separate cancellation pass left no published ZIP, temporary export or staged import and succeeded on retry. Native tests include failed publication, SQLite page exhaustion, corrupted ZIP, fixed ZIP64 footer, digest mismatch, killed writers, receipt replay, migration and restore. Actual disk exhaustion during a large Downloads write and a physical 64 GiB ZIP were not exercised.

| Contract | Windows evidence | macOS |
| --- | --- | --- |
| File and folder picker, cancel both | Native dialogs automated with Windows UI Automation | Pending |
| File and folder drop | WebView2 drag events with real paths, physical Explorer gesture pending | Pending |
| KakDela and Plumb ZIP, M4A playback | Two desktop passes with restart, Journal merge and five image types | Pending |
| Large library | See table and comparison above | Pending |
| PDF | English light and Russian dark, 12 pages each, six images, independent MuPDF inspection. Chrome 159 selected text and navigated to the expected query and fragment with the request intercepted offline | Pending |
| Offline | WebView loopback proxy and denied external requests. OS disconnect pending | Pending |
| Previous stage and backup | T15 clipboard, N25, E22, L01, L05, Markdown bytes, native backup and restore | Pending |

**Historical stage 2.1 status.** The current evidence and remaining release checks are in [automated transfer acceptance](#automated-transfer-acceptance) and the [platform checklist](#final-platform-checklist).

### Stage 1 parity

Use a disposable library and WebView profile. On Windows follow the override build procedure above with a unique identifier and an absolute app directory. Set PLUMB_TEST_INSTALL and PLUMB_TEST_LIBRARY to the matching executable and directory. Run `npm run test:desktop -- --parity`. The harness verifies the media root, replaces the test session's clipboard, holds an independent SQLite write lock, interrupts its own process with a pending conflict and restarts it. Use a disposable desktop session with no valuable clipboard content.

For stage 1.1 set `PLUMB_TEST_DOWNLOADS` to the actual Windows Downloads directory before this run. Require two byte comparisons from `save_note_markdown`, after keeping the draft and after restarting with the saved choice. The harness removes each matching synthetic export. Without this variable the export check is skipped. The race uses a second writer's rename plan, editor input and IPC dispatch in one renderer turn, then another rename while the comparison is open. Verify the new path, retained UUID, task planning, attachment bytes, history, search and backlink navigation.

Repeat manually on Windows and macOS with the corresponding build and a fresh app directory. Use Ctrl on Windows and Command on macOS. Record OS, WebView version, build, language, steps and actual results. Compare the synthetic note rows and ordered checklist JSON through a read-only inspection of the closed test library.

1. In workspace A create two identical tasks and a nested checked child. Schedule the first for tomorrow and make it repeat every two days. Record its ID, date, series, occurrence and successor. Select its whole block using the handle, cut with X and paste with V after a paragraph. Repeat with a pause until Saved, then paste twice. Verify the first move preserves all metadata and nesting. Every copy has a fresh ID without planning. Repeat with C, Undo and Redo, and paste into another note and a Journal day. Restart and check the same identities. Also verify the scheduling action that moves a Journal subtree between dates.
2. Enter a text mention, select by keyboard and pointer, reopen and activate it. Check exact workspace results. Include an email, URL, code, escaped example and wiki alias as negative controls. Follow explicit links to workspace B and an empty day. Verify the startup workspace remains A and a deleted target leaves the current view open.
3. Rename a parent of two nested folders, move the subtree, then move one of two same-title targets to the root. Include aliases, table cells, date-like titles, Archive and Journal sources, a planned task, attachment and unsaved editor text. Check the UUIDs, backlinks, search, exported Markdown and pre-change history after reopening.
4. Use a second test connection or the harness to advance a note revision and task epoch. Compare both titles and texts, defer, try navigation, change the stored text again and confirm that another decision is required. Test both choices and inspect history. Hold a writer lock for longer than five seconds and verify ordinary Retry, then repeat during a choice. Delete the target during comparison and save the draft as a copy. Interrupt the isolated app after deferral, reopen and recover the text. Check light and dark themes, Russian and English, keyboard focus and compact tabs.
5. Bind `[[Old/Plan|План]]` to one of two Plan notes. Edit the open source during a folder rename. Rename again to New while comparing. Confirm the fresh comparison, keep the draft, restart and inspect the downloaded file outside Plumb for `[[New/Plan|План]]` and the local edit. Repeat with the saved choice and inspect rejected text in history. Try removing and retargeting the local link. Record actual clipboard behavior separately on macOS with Command-X/V, Undo and Redo in WKWebView.

### Calendar import checks

Install the locked npm packages before Cargo. `build.rs` invokes `scripts/build-ics.mjs` to bundle the parser into Cargo's output directory. Jiff embeds IANA data. QuickJS-NG uses the platform C toolchain. The installed application needs neither Node nor a timezone download.

Run `npm test -- src/lib/calendar/ics src/components/meetings/calendar-import-dialog.test.tsx tests/calendar.test.ts tests/calendar-view.test.tsx` and `npm run rust:test -- --lib calendar_import`. Include the full Rust suite for schema upgrades, backup, attachments and Chat. The native fixture includes a 5,000-event file. Use the disposable WebView2 profiles below. The meetings smoke drops synthetic ICS files and captures settings in both locales, themes and sizes. The workspace smoke verifies damaged files, publication, duplicates and restart. Use `npm run test:desktop -- --calendar-import` for the Windows file picker and crash-recovery checks. Use a disposable executable, matching `PLUMB_TEST_INSTALL` and `PLUMB_TEST_LIBRARY`, and a visible interactive Windows desktop. The harness verifies the native media root before writing fixtures. It opens and cancels the system picker, selects a generated ICS, removes the file after preview and kills only the test process at the ready and queued boundaries. It verifies replay, a local edit, a linked audio note, separate visibility in two workspaces and partial import and rule replacement across five launches. The test WebView blocks external requests. Separately check physical Explorer or Finder drop, the macOS picker and system-offline behavior on each target.

### Meetings smoke

For CalDAV run `npm run rust:test -- --lib caldav` and `npm run rust:test -- --lib subscriptions`. The Windows and macOS transport fixtures require OpenSSL (Git for Windows supplies it), a working native credential store with free space, and local loopback sockets. They generate a temporary CA, trust it only inside a scoped test task and resolve a synthetic host via the OS localhost resolver. No root is installed. The fixture and resolver exception are compiled only in Rust tests.

On Windows, use a fresh isolated executable and matching library for `npm run test:desktop -- --calendar-wire`. The harness runs the TLS tests, copies their entire sanitized backup into an empty profile, checks both read-only calendars in WebView2 and disconnects CalDAV offline before reopening. This complements the crash-boundary fixtures below. The meetings smoke also opens both account settings entry points and checks compact layouts, rejected URLs and focus restoration. Real provider checks require explicitly authorized disposable accounts. Keep live account data out of screenshots and logs.

Stage 4.1 uses `npm run rust:test -- --lib subscriptions::accounts` for the scheduler, empty and partial listings, collection and account denial, and timezone metadata. Run the full native suite for schema 23 upgrades and withdrawal across restores. The Windows calendar-wire smoke checks paused sync, a preserved timestamp, disabled controls and offline events in both themes and languages at desktop and compact widths.

On the Windows development host, a synthetic Credential Manager probe returned Win32 error 8 on a second 1,000-byte entry while a 2,048-byte entry existed. The same 1,000-byte write succeeded after the temporary entry was removed. Four 128-byte writes succeeded together. This demonstrates sensitivity to available credential storage on that host. It does not establish a universal byte limit. Use temporary namespaces, remove only the test entries and leave the prior binding intact on write failure. No plaintext fallback is available.

For subscriptions run `npm run rust:test -- --lib subscriptions` and the full migration suite. The OS tests write temporary entries in a dedicated namespace. Use `npm run test:desktop -- --subscriptions` with a disposable Windows executable and matching disposable library as above. It stages a generated link in the real vault, supplies a synthetic prepared document between processes, then exercises preview recovery, read-only details, audio notes, link replacement and disconnect. The test never fetches a real calendar. The separate Rust transport tests handle synthetic response codes and stream limits. The meetings smoke checks URL errors, focus return and layout in both languages and themes.

On Windows run `npm run rust:test -- --lib -- windows_credentials isolated_os_credentials isolated_subscription_credentials isolated_caldav_credentials`.
The adapter tests inject specific primary-store errors and exercise real user-scoped
DPAPI and temporary registry values. The three end-to-end credential tests keep
the system store enabled. Record whether the machine can create new Credential
Manager entries. A successful [DPAPI path](storage.md#device-credentials) verifies
Plumb operation under error 8 but does not establish that the Windows service
can save new credentials. Never remove unrelated entries to make room for a test.

Run `npm run test:desktop -- --workspace` for the integrated calendar, series,
Journal, workspace links, folder setting and restart checks. Run
`npm run test:desktop -- --meetings` with an explicit disposable
`PLUMB_TEST_LIBRARY` for the focused Russian/English and light/dark checks.
Use a fresh library with the default calendar. The script seeds an event on
a fixed date, exercises grid selection, focus return and compact layout, then
reopens the pending audio note from the Journal after restarting. It drops a
synthetic WAV into the editor. Set `PLUMB_TEST_RECORD=1` to also record through
the simulated microphone before the second upload. The test also edits event details, rejects an HTTP call link, and attaches and detaches a second note while preserving its document. Both scripts leave test
fixtures in the isolated library.

### Calendar authorization and recurrence regression

Run `npm run rust:test -- --lib -- calendar_access chat_grants_do_not simultaneous_denials explicit_import floating_time_in_chat` and the full native suite. Run `npm run rust:test -- --lib -- imported_seed_wall imported_same_day discovery_and_writes_with_task_local_credentials` for civil-minute conversion, rollback and the independent loopback DAV write cycle. The latter uses task-local test credentials and delete locators. Keep the unmodified OS-backed scenarios in the full test run. The three-calendar fixture uses a task-local synthetic secret and real loopback TLS. The separate OS tests still require a writable credential store. The Chat loopback fixture examines outgoing JSON and revokes permission between rounds. Verify exact local counts, partial imported counts and a missing direct ID. Check that the calendar row count stays unchanged after a projected range read.

Run `npm test -- src/components/calendar-settings.test.tsx src/components/meeting-dialog.test.tsx`. Use `npm run test:desktop -- --calendar-access` with a fresh Windows executable, matching PLUMB_TEST_INSTALL and an absent PLUMB_TEST_LIBRARY directory. The harness verifies the native media path, then seeds an offline account inventory between launches. It checks both settings entry points, a failed save and retry, scope expansion, removal, reselection, restart, reconnection and revocation. No account secret is seeded. The regular `--calendar-import` scenario also cancels a rule change, replaces a weekly rule, and verifies all seven days, the original UUID and linked audio note across a fifth launch. Check edited and deleted days and restore without consent in the native regression suite. Run the Meetings, workspace and Chat WebView2 checks in separate profiles. Use authorized disposable accounts for live provider checks.

### External integration acceptance

Use the [configured profiles](architecture.md#external-request-boundaries)
and record each product and platform separately. The Windows smoke harness
blocks external requests. Run live checks in an isolated normal desktop build
with its own application ID and fresh absolute library path. Use separate
libraries for Yandex Calendar and Yandex 360. Verify the resolved media root
before adding fixtures. Use a disposable KakDela database and storage root.

An ordinary desktop connection requires an account dedicated to testing.
The initial connection can select the primary calendar or several collections
and start background reads. A fresh library alone does not restrict those
requests. If consent covers only one empty calendar in an existing account,
use a separate operator-controlled process without the scheduler. Require
explicit discovery permission, an unambiguous collection and a successful
empty check. Reject REPORT outside that collection and object requests
outside the new test UID before sending. Stop if any boundary cannot be
enforced. Do not copy calendar names, addresses or credentials into logs.

1. Before entering any secret, run `npm run rust:test -- --lib -- isolated_os_credentials isolated_subscription_credentials isolated_caldav_credentials credential_write_failure_keeps_previous_connection discovery_and_writes_with_task_local_credentials --test-threads=1`.
   The first three exercise the OS store. The last two isolate error handling
   and DAV transport. If only the OS tests fail, repeat on a clean OS profile
   without deleting existing credentials. A transport test using a temporary
   in-memory credential cannot certify the OS store.
2. Keep live credentials out of CI, command lines, screenshots, traces and
   reports. Use the approved dedicated accounts and spending limits. Check
   both model IDs before generation. Count each dispatch, including retries,
   speech segments, tool continuations, web calls and proof checks. Compare
   usage with the provider ledger. Mark missing charges as unknown. Stop on
   unexpected data disclosure or an unresolved paid request.
3. Use the [fixed bilingual dialogues](external-memory-cases.md) in both
   products. Inspect memory before and after each turn, the operation receipt
   and the validity of any source. Test editor actions, conversation history,
   local search, proof links, public search, documents, speech, media,
   confirmed actions and cancellation on the same fixtures.
4. For ICS keep one feed unchanged as a control. Publish a second revision of
   the other feed with a moved occurrence, addition, edit and removal. Observe
   a scheduled refresh, failure and recovery, then replace its URL, disconnect,
   restart and restore. Check retained materials and the new secret requirement.
   For CalDAV follow the provider drill below and the
   [calendar evidence checklist](meetings-parity.md#приёмка-внешних-календарей).
5. Record a case ID, build SHA and version, OS, architecture, WebView version,
   provider, model or server version, safe profile alias, initial state,
   expected and observed outcomes, request count, cost and sanitized evidence.
   Use PASS, FAIL, BLOCKED or a justified NOT APPLICABLE. Keep service results
   separate from local tests and from other providers.

#### Disposable independent HTTPS drill

After the normal Rust and frontend setup, use Python 3.14 in an isolated virtual environment with OpenSSL on PATH (Git for Windows also works). Run from the repository root.

```sh
python -m pip install --only-binary=:all: radicale==3.9.4
python scripts/calendar-drill.py
```

This optional test dependency is outside the application. The [drill](../scripts/calendar-drill.py) binds an ephemeral loopback port, uses a disposable CA and temporary Radicale storage and removes them on exit. The [native tests](../src-tauri/src/subscriptions/accounts/independent.rs) use a task-local certificate and synthetic DAV credentials. An independent client reads the created and moved event, then changes its title using the current strong tag. Plumb must refuse a stale delete, return the same receipt, refresh and delete only on a fresh intent. The second resource is a recurring series. Verify a series edit, an occurrence move and cancellation, and retention of the linked note and WAV across deletion, reopen and restore. The driver requires two distinct resource paths, seven conditional PUTs including the competing edit, two conditional DELETEs and final 404s.

Use `python scripts/calendar-drill.py --drop-create-response` for the [stage 5.3 loss check](release-validation.md#calendar-lifecycle-and-chat). The loopback server disconnects exactly once after accepting the first creation. Check the original receipt and confirm there was no second creation on that path.

A second test reads a fixed control and a changing HTTPS feed with an outage, malformed version, revision of the same UID, moved instance and access denial. Run the normal app separately to verify scheduling, native credential persistence and lifecycle on both platforms. Keep any provider-specific test outside CI.

### CalDAV write acceptance

Run `npm test -- src/lib/calendar/caldav src/components/meeting-dialog.test.tsx src/components/meetings/dav-move.test.tsx src/components/calendar-settings.test.tsx` and `npm run rust:test -- --lib -- caldav subscriptions::accounts`. Use the full Rust suite for upgrades, backups, history and attachment integrity. The TLS fixtures exercise conditional headers, server normalization, missing proofs, narrower resource privileges, response loss, retry limits and projection. The Meetings desktop smoke exercises receipt fencing through Tauri by delivering a synthetic request after its check and again after restart. The calendar-wire smoke covers offline restored calendars. It does not certify remote writes on a real provider.

Follow KakDela's [provider drill](https://github.com/Rutboy/kakdela/blob/3352679a0c42151764ebebb6d788dff994d4bc78/docs/meetings-v2-p81-provider-drill.md) separately on Yandex Calendar, Yandex 360 and a versioned independent CalDAV server. Require explicit permission, disposable accounts, synthetic data, an independent client, empty, writable and read-only calendars. Record the build SHA, OS, server version, test aliases and synthetic run ID only.

1. Check discovery, separate rights, selection, workspace isolation, reconnect and revocation. Verify unknown privileges, weak validators and resource restrictions fail safely.
2. Create and edit timed, multi-day, DATE and recurring events. Verify DST, floating identities, drag and resize, instance move and cancellation, series edits, notes and audio using both clients.
3. Force an ETag race, refresh explicitly and verify the retained draft. Interrupt a write, reopen offline, reconnect and check for a single remote resource. Restore snapshots before, during and after dispatch. Confirm there is no replay.
4. Only with separate permission and test inboxes, check organizer and guest confirmation, cancellation and actual notification delivery. Delete only the synthetic resources identified by the run ID. Verify retained materials and unaffected calendars.

### Synthetic media fixtures

Run `node scripts/media-corpus.mjs .tooling/run-1` with FFmpeg and ffprobe on the test host PATH. Use a fresh output directory for each run. The generator needs the libvpx, libopus, libvorbis and libmp3lame encoders. These are fixture generation tools only. Keep the output outside Git.

The generator independently decodes each source track and checks its tone. Compare the **application's decoded output** against `fixtures/cases.json` using the middle half-second of the one-second signal. Track indices are zero-based among audio streams. Expect 880 Hz in second.mp4, first.mov and fallback.mov. The latter two have unsupported default tracks. Distinguish silence (0 Hz) from missing and unsupported tracks (null). Video lasts three seconds. Only the audio should determine playback length. Also check false.mp4 (WAV), truncated.mp4, damaged.mp4 and short-metadata.mkv (100 ms declared duration).

Add `--limits` on a disposable volume with 5 GiB free for MP4 inputs one byte below, at and above 1 GiB and WAV inputs one sample below, at and above three hours at 16 kHz. These sparse files test input boundaries. Measure recording resources separately over three hours of live system capture.

### Windows audio test environment

For a standalone check of the virtual microphone, manually dispatch CI with `windows_audio_probe=true` and installers off. This mode runs the probe in place of desktop builds. Run normal PR checks separately. A dedicated GitHub-hosted Windows VM with no capture devices runs [the probe](../scripts/windows-audio-probe.ps1). Never run it on a user machine. It uses [Synchronous Audio Router 0.14.0](https://github.com/eiz/SynchronousAudioRouter/releases/tag/v0.14.0) exclusively on the disposable VM. Its MIT kernel driver and GPL user tools are outside the Plumb distribution. The probe checks the MSI digest and publisher, requires a valid Microsoft driver catalog and builds the test host and clock at a pinned revision. The host loads the installed x64 ASIO library directly after comparing it with the verified installer contents. Keep system driver signing and privacy protections enabled.

The probe requires a fresh test account with microphone access off, machine access on and no managed microphone policy. First verify that playback works while WASAPI capture returns access denied with zero valid frames. The probe then uses [Windows Settings](../scripts/windows-audio-access.ps1) to switch access on for the test account, checks the WinRT decision and restores the original denial in a finally block. It never writes privacy registry values. Require two cycles of endpoint creation, synthetic playback and verified WASAPI capture. Inspect the valid frame counts and discontinuities for each cycle. Cleanup unregisters the test clock, uninstalls the driver and stops services started by the probe. The VM is discarded afterwards. This only qualifies the audio source. Verify Plumb consent, device changes, WebView2 capture and three hours of recording separately.

To run the [Plumb capture check](../scripts/system-audio.mjs), set both `windows_audio_probe=true` and `windows_audio_capture=true`, with installers off. Allow five hours for the build, the three-hour recording and finalization. Use the same disposable VM constraints as above. The job builds the Windows executable with a separate library, starts a single SAR endpoint pair and plays a synthetic 440 Hz tone through Windows. It requires the real WebView2 capture path, with no fake-device or automatic permission flags. It uses UI Automation for the Plumb microphone dialog, checks denial, retry, pause, resume, stop, playback and restart, then waits for automatic stop without advancing the clock.

Inspect the log for RSS (working set) and private bytes summed over the process tree, renderer private bytes, temporary file counts and sizes, acknowledged bytes, peak pending payload and final M4A size. Working sets can count shared pages more than once. Directory entries on NTFS can lag an open file. The acknowledged size counts bytes after disk sync. The queue estimate counts compressed bytes from MediaRecorder delivery to a successful IPC response, excluding framing. Require every byte acknowledged, a peak of at most 8 MiB, at most 128 MiB recorded and at most 120 MiB saved. Compare samples throughout recording and during save, and investigate sustained memory growth. Check the duration and independent signal measurements near both ends, replay after restart and confirm restoration of the Windows setting. Run the [device check](../scripts/audio-devices.mjs) separately with `windows_audio_probe=true`, `windows_audio_devices=true` and installers off. Check that the OS blocks capture in Plumb before enabling the test account. With access enabled, require a single active recorder during a competing start, loss of the virtual input while recording, an explicit error with a recoverable draft, and a failed start while no device exists. The test retries the save, checks the tone, uses editor dictation on a different Windows default input, then Chat after reconnecting the first device. The VM host removes and recreates its own synthetic endpoints. For editor dictation the VM creates two simultaneous synthetic inputs. The [Settings driver](../scripts/windows-audio-input.ps1) reads the Windows default via WinRT, selects the other input in Sound settings and verifies the change. Check the default reported by WebView2 and the actual MediaRecorder track against that choice. Restore the initial choice before removing the pair. Then reconnect the original single input for Chat. Require the device history to show three nonempty recordings and release of all three tracks.

#### Recording IPC memory control

Run `npm run test:desktop -- --recording-memory` on Windows with the isolated
release executable and an absent test library as above. Allow at least 128 MiB
of scratch space. The [control](../scripts/system-audio.mjs) submits two equal
batches of 10,588 synthetic payloads of 8,313 bytes through the binary recording
command. These approximate the chunk count and mean payload in the first
three-hour WASAPI run. Each batch awaits every acknowledgement and discards
its own draft. Neither batch accesses the microphone or publishes audio.

The first batch runs with Playwright and request interception attached. The
second starts after disconnecting CDP. External CPU and memory sampling uses
the same process tree. Verify the same document time origin after reconnecting,
88,018,044 committed bytes in each batch and zero remaining temporary files.
Compare renderer private bytes before, during and after the detached run.
This isolates the observer's effect on IPC. Use the real-time Windows capture
above for device behaviour, timing, actual chunk sizes and final media.

### Audio AI smoke

Use a fresh disposable library per scenario. Run `npm run test:desktop -- --ai` with `PLUMB_TEST_RECORD=1` for the microphone, dictation and disconnected retry controls. Run `npm run test:desktop -- --audio-ai` for a synthetic transcript and ready summary across process restarts. The latter seeds SQLite only between processes in the guarded smoke library. It checks insertion, reopen, duplicate avoidance, English/light and Russian/compact dark controls and transcript replacement. Neither smoke sends paid requests.

On an isolated Windows profile with a fresh library override, run `npm run test:desktop -- --video` with the small corpus in `.tooling/corpus/fixtures` and the independent test FFmpeg in `PLUMB_TEST_RECORDING_ENCODER`. The test drops an MP4 into the journal, cancels and then confirms a MOV replacement through the native file dialog, saves a copy, checks the bytes, duration and selected signal, removes the MOV and checks playback after restart. The downloaded synthetic M4A stays in `.tooling/desktop-smoke`.

On the disposable Windows CI transfer VM, `--recording --consent` keeps the synthetic WebView2 device and disables automatic approval. The desktop pointer clicks Record in the foreground window. The test checks the trusted click, finds the native Plumb dialog by process, verifies the microphone question with UI Automation and clicks Cancel via the Windows TaskDialog message. The [dialog driver](../scripts/smoke-microphone.ps1) uses the custom button IDs of the locked rfd version and waits for the dialog to close. It checks denial and allows a second request from a fresh click. This exercises the application permission callback. After an interrupted recording, the same test fills only the dedicated 96 MiB NTFS image, checks the failed save, and downloads the retained audio through the native dialog to a separate volume. It frees the space, retries in the editor and compares both decoded signals with the independent fixture decoder. Windows privacy controls and device removal still require a test endpoint on the Windows audio stack. The separate `--chat` run checks voice cancellation and a mixed file and audio drop.

Run `npm run test:desktop -- --chat-video` with a fresh disposable library and the same small corpus as `--video`. It drops three videos into Chat, removes the external test copies, restarts Plumb and compares the originals and extract versions with the persisted draft. Check that the MOV with an unsupported default track yields audio, silent AAC has samples, and the video without an audio track has none. No Chat run should start. The native corpus tests independently check the selected signal and the second decode.

Use separate empty libraries for the [note media regressions](../scripts/media-notes.mjs) on the same offline Windows VM. Run `npm run test:desktop -- --media-notes` with `PLUMB_TEST_RECORD=1` and the small corpus. Check WAV playback and removal, E-AC-3 video in a regular note, stopping a synthetic WebView2 recording while paused in a meeting, replacing it with MOV audio and reopening the library. Run `npm run test:desktop -- --media-files` for PNG editing, pixel and download checks and a text attachment saved across restart. Neither scenario measures OS microphone access.

With a fresh test library, the small corpus and `PLUMB_TEST_RECORD=1`, run `npm run test:desktop -- --media-cancel`. Cancel deletion, try navigating away and close the window while recording. The take must remain available to finish. This test tries replacing it with an unsupported MOV and cancels a longer import first through the UI and then by closing the application. It verifies the original bytes, playback and absence of partial files after restart. On the disposable CI transfer VM only, `--media-guards` runs the same sequence with a supported MOV on a full NTFS test image. Only the VM scenario verifies disk exhaustion.

After `npm run test:desktop -- --recording` with `PLUMB_TEST_RECORD=1` and a dedicated fresh library override, use the same test library for `cargo test --locked --manifest-path src-tauri/Cargo.toml ai::decode -- --ignored`. It checks actual WebView2 WebM input and streams a three-hour synthetic WAV. Allow about 346 MB of temporary storage. Also check real OS permission grant, denial and microphone removal on both desktop systems before claiming hardware coverage.

## Chat search upgrade on Windows

Use the isolated release build procedure above with a unique identifier and an absolute `PLUMB_TEST_LIBRARY` **under this checkout's .tooling directory**. Use an empty, non-linked path. Build 0.18.0 (6963ba9) and the candidate with the same override and keep both executables separately. When copying the Windows executable keep `plumb-ffmpeg.exe` and `plumb-ffprobe.exe` beside it for the mixed attachment test. Finish other debug Rust test runs before `--chat-search` so the linker can replace the test binary. Run these commands from the candidate checkout with Cargo and the Windows SDK on PATH.

1. Point `PLUMB_TEST_INSTALL` to the 0.18.0 executable and run `npm run test:desktop -- --chat-search-seed`. The old app creates a schema 27 note and history. The harness adds a synthetic completed conversation when the process has exited.
2. Switch `PLUMB_TEST_INSTALL` to the candidate and run `npm run test:desktop -- --chat-search`. WebView2 verifies the upgrade, opens the old source, creates, edits and moves a new note. Between launches the [ignored native test](../src-tauri/src/tests/chat_search.rs) backs up and restores the verified disposable library, then runs the twelve [loopback scenarios](../src-tauri/src/ai/chat/tests/search_acceptance.rs) on it. The test binary alone has the provider fixture. The last two scenarios switch BOARD → LIST → BOARD through the store mutation. Check the same task and note UUIDs, a null column and one matching task in LIST, then the original column and the exact group count in BOARD. After restart the app opens a note at 680×500 and follows the earlier LIST citation to the original checkbox. Both links are exercised in English and Russian with each theme.
3. Keep the report `.chat-search-report.json` in the fixture. Use separate fresh libraries for the existing `--chat` and `--transfer` suites. Never run this protocol on a personal library.

## Storage regression

Run `npm run rust:test` for historical schemas, media, failure injection and child-process termination. The barriers exist only in the Rust test binary. On Windows the junction test uses Windows PowerShell. Use separate disposable libraries with the Windows smoke setup above for each of the following commands.

- `npm run test:desktop -- --storage` terminates the app after a confirmed write and after a conflicting edit, verifies recovery into a separate note and reopens it.
- `npm run test:desktop -- --storage-window` terminates the app at several delays after input. The output distinguishes SQLite persistence from a surviving WebView buffer. Results depend on the machine and load.

Both runs terminate only their own child process. Use a build with a unique identifier and an explicit `PLUMB_TEST_LIBRARY`. See the [storage audit](storage-audit.md) for the separate native folder dialog check.

## Workspace regression

Run `npm run test:desktop -- --workspace` with the same executable and library safeguards above and a separate empty test library for each run. The comparison fixture uses 19 October 2026 in Europe/Moscow. The harness checks the WebView's IPC media root before writing and stores local screenshots under `.tooling/desktop-smoke`. The regular smoke and workspace smoke each require their own starting state. On Windows the harness controls WebView2 through a local debugging port and rejects outbound traffic. CDP supplies disk-backed ICS files to the native drop handler. Verify the operating system file chooser separately. The workspace run closes the process and reopens it with the same disposable WebView profile and library to check preferences, board placement and saved content.

Run `npm run test:desktop -- --workspace-preference` with an explicit, empty disposable library and the matching Windows executable. It checks the General settings Select in Russian and English, light and compact dark layouts, keyboard focus, a real SQLite write failure and retry, the running editor, manual switching, process restart, fallback after deleting the selected workspace, and recovery from another workspace after restart. Run `npm run rust:test -- workspace_preferences` for the migration and backup cases.

## Editor regression

The main Windows smoke now drives the system mouse and keyboard. Run it on an unlocked interactive desktop with the Plumb window fully visible. Keep other applications out of the way and leave the pointer idle. PowerShell and Win32 input must be available. The driver stops if focus changes. The test verifies cancellation, committed moves, saved revisions, undo/redo, native selection and Ctrl+K, file transfer, close and restart. A separate CDP drop supplies a real disk-backed test file. Repeat the Explorer gesture separately for OS acceptance.

Use the same disposable library safeguards as above. Keep a copy of the test executable outside the Cargo target directory if another build will run. Each build can replace that directory's executable and change its library.

```powershell
npm run test:desktop -- --grip
npm run test:desktop -- --editor-audit
npm run test:desktop -- --editor-audit editor-block-move.spec.ts
$env:EDITOR_PERFORMANCE_STAGE4 = 'true'
npm run test:desktop -- --editor-audit editor-memory.spec.ts
$env:EDITOR_AUDIT_BENCHMARK = 'true'
npm test -- tests/editor-audit --maxWorkers=1 --testTimeout=180000
```

The audit runs serially in the actual WebView. Each scenario creates a workspace. The fixture checks that the editor has settled and cleared its recovery buffer before the next scenario. When testing a round trip, assert the expected SQLite content before reloading the WebView. A reload before the commit can legitimately open the recovery dialog on the next launch.

The audit uses the system clipboard and changes settings inside the test profile. Run only one clipboard or system input suite at a time on the same desktop, including across isolated WebView profiles. Set `PLUMB_TEST_DOWNLOADS` to the actual Downloads directory for byte comparisons. The memory test collects heap snapshots. Keep those, the screenshots and all profiles in the ignored `.tooling` directory. See the [editor audit](editor-audit.md) for the coverage and limitations.

## Performance profiles

See the [performance audit](performance-audit.md) for the workload, results and budgets. From the Plumb root with Node 24, run the following independent profiles. The native test generates a synthetic database in a temporary directory.

```powershell
$env:PLUMB_PERFORMANCE = '1'
npm test -- tests/performance.test.ts --maxWorkers=1 --reporter=verbose --silent=false
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --lib library_profile -- --ignored --nocapture
```

For Windows, use an optimized executable with a separate application ID. The profiler checks the resolved media root on a blank launch before creating fixtures. It refuses to start with an existing library. Close the other test instance first. Never choose a real library or a junction to one. The harness requires an interactive desktop, WebView2, PowerShell with CIM access, and a writable ignored directory. Allow the application to remain visible.

```powershell
$perf = Join-Path (Get-Location) '.tooling/perf'
New-Item -ItemType Directory -Force -Path $perf | Out-Null
$env:PLUMB_TEST_LIBRARY = Join-Path $perf 'library'
@{identifier='app.plumb.perfaudit';app=@{appDirectoriesOverride=$env:PLUMB_TEST_LIBRARY}} |
  ConvertTo-Json | Set-Content -Encoding utf8 .tooling/perf/profile.json
npm run build:desktop -- --config .tooling/perf/profile.json --no-bundle -- --locked
if ($LASTEXITCODE) {throw 'Build failed'}
$env:PLUMB_TEST_INSTALL = (Resolve-Path src-tauri/target/release/plumb.exe).Path
npm run test:desktop -- --performance
npm run test:desktop -- --performance --actions
npm run test:desktop -- --performance --listeners
npm run test:desktop -- --performance --ipc-memory
npm run test:desktop -- --performance --retention-control
npm run test:desktop -- --performance --soak
```

Each successful invocation moves its own generated libraries into a fresh `run-*` directory. After an interruption inspect and preserve the failed test directory before retrying. The optional second isolated build uses `.tooling/perf/candidate/library` and a distinct identifier. Run the profiles sequentially. The default profile includes forced termination of its own child. The interaction test uses a disk-backed synthetic ICS file. The listener regression checks four batches of 16 workspace changes with the system theme. The IPC memory control reads 160 full snapshots with CDP attached, detaches for another 160 and checks the same document after reconnecting. The loopback reject proxy stays enabled during this interval. The soak runs for at least 7,200 real seconds after startup. For a summary, pass one or more run directories to `node scripts/performance-report.mjs`. Its JSON lines contain count, median, nearest-rank p95, maximum and per-stage process counters. Keep all generated databases, resource samples, logs and WebView profiles out of Git.

The retention control replays 250 shorter cycles with the debugger detached. Inside the synthetic WebView a DOM edit goes through the editor observer and autosave. The driver reads the checkpoint title over the loopback target listing and samples the process tree every 25 cycles. It reconnects once to check the document identity and committed revision. Compare the process counters with the full soak to assess measurement overhead. Only the full soak measures two hours of uninterrupted work.

### Editor AI smoke on Windows

Use the disposable WebView2 executable and library procedure above with a **separate, empty app directory override** and matching `PLUMB_TEST_LIBRARY`. Run `npm run test:desktop -- --ai`. The test checks the media root, disconnected editor, settings return, two languages, both themes, compact layout, synthetic OS credentials and restart. It issues no generation with a stored key and removes test credentials on success. A failed run may leave entries under the test directory’s credential namespace. Use that isolated build’s settings to remove them. Rust transport tests use a loopback fixture. Live generation requires separate approval for keys and spending.

### Chat smoke on Windows

Build with a unique Tauri identifier and absolute disposable data override as in the installed checks. Set `PLUMB_TEST_INSTALL` and `PLUMB_TEST_LIBRARY` to that executable and library. Run `npm run test:desktop -- --chat` with `PLUMB_TEST_RECORD=1` for synthetic microphone input. The harness verifies the native media root and disconnected provider before seeding completed and interrupted responses between processes. It also switches memory off, reopens the disposable profile, verifies the persisted setting, checks a synthetic preference citation, clears memory with the keyboard, checks focus return and verifies the historical citation is locked. It drops a synthetic CSV and WAV together, checks file-only send while disconnected, reopens the draft after removing both external originals, then checks the details dialog and keyboard focus after removal. It exercises sidebar search, editing and deletion, draft and scope persistence, switching Ask to Auto with a pending proposal, manual Apply and note survival after conversation deletion. It follows citations to a note, Journal entry, task, board and meeting, checks focus on return and handles a trashed source. It also checks unused web evidence, selections, note creation, both languages, both themes and compact layout. Use a fresh library for each run because the fixture includes a fixed Journal date. Provider tests run against loopback fixtures with `npm run rust:test -- ai::chat`. No provider key or live inference is needed. The Chat loopback tests use an in-memory credential fixture. The separate OS credential test has its own temporary namespace with cleanup on exit.
