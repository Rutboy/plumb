# Plumb · release validation

## Plumb 0.9.0

The prerelease was published on 26 December 2026 UTC. Tag `v0.9.0` points to commit `5b08a55af0dbe37bbeb0253fbfab976cae733a7d` on `main`. The branch advanced by fast-forward and retains all commits from `codex/chat-core-083`. This validation record was committed after publication. [Release](https://github.com/Rutboy/plumb/releases/tag/v0.9.0) · [Tagged commit](https://github.com/Rutboy/plumb/commit/5b08a55af0dbe37bbeb0253fbfab976cae733a7d)

All packages came from one installer build. The Windows and macOS artifacts have identical source ZIPs. The archive comment matches the full commit SHA and all 806 files match the Git tree. The NSIS installer and the macOS APP report version 0.9.0. CI verified the bundled license notices, the unsigned NSIS payload including offline WebView2, and the ad-hoc signature and signed audio-input entitlement on both Mac architectures in the DMG and APP ZIP. [Installer build](https://github.com/Rutboy/plumb/actions/runs/52000931891) · [Windows artifact](https://github.com/Rutboy/plumb/actions/runs/52000931891/artifacts/17934146116) · [macOS artifact](https://github.com/Rutboy/plumb/actions/runs/52000931891/artifacts/17935065896)

| Published file | SHA-256 |
| --- | --- |
| `Plumb_0.9.0_x64-setup.exe` | `98c592eafcd32f1a092b8d776db4e5be995485e126584bd1f6fb8a9bf385841b` |
| `Plumb_0.9.0_universal.dmg` | `897f7c0e1a959a0d66f83cea2caeba40e3fc89ac90686c9ffd6a906bfea2af29` |
| `Plumb-universal.app.zip` | `1b92274a8eeed0a64d26b9dd0ae3c9007a55b7e08a94090278cad962412c54bf` |
| `plumb-source.zip` | `6351141c2c33e9540f467979ca398e44a1adf3c00b0d4f34315e30f5c023a2bb` |
| `SHA256SUMS` | `245c0e64ec6ad6b909aaa5bf26a6406cf039d5bb9906f522fa69720902d9de5e` |

After publication, all five files downloaded without GitHub authentication using the direct links in the tagged README. Every downloaded file matched the accepted build and GitHub's published digest. The four payload files also matched the downloaded checksum manifest. [SHA256SUMS](https://github.com/Rutboy/plumb/releases/download/v0.9.0/SHA256SUMS)

### Automated checks for 0.9.0

| GitHub Actions run | Result |
| --- | --- |
| [CI on main](https://github.com/Rutboy/plumb/actions/runs/52000932548) | Frontend, TypeScript, lint, formatting, build, versioning, dependency licenses and secret scanning passed. Rust formatting, Clippy and native tests passed. Dependency Review runs on pull requests. |
| [CodeQL](https://github.com/Rutboy/plumb/actions/runs/52000932310) | JavaScript and TypeScript, Rust and Actions analysis passed. |
| [Installed acceptance](https://github.com/Rutboy/plumb/actions/runs/52006392065) | 11 of 11 passed, attempt 2. |
| [Installed latest](https://github.com/Rutboy/plumb/actions/runs/52006394295) | 7 of 7 passed, attempt 3. |
| [Installed upgrades](https://github.com/Rutboy/plumb/actions/runs/52006396227) | 10 of 10 passed, attempt 2. |
| [Installed offline checks](https://github.com/Rutboy/plumb/actions/runs/52006398258) | 4 of 4 passed, attempt 1. |

The repeated jobs had no hosted runner assigned on earlier attempts. All 32 installed checks used packages from the same installer build. They exercised notes, tasks, meetings, reopen and backup workflows. Installed Windows also covered Chat, drafts, memory and editor AI controls. The provider tests saved, replaced, reopened and deleted synthetic OpenAI and OpenRouter credentials. Inference and routing used test fixtures in the source suite.

| Starting point | Windows x64 | macOS Apple Silicon | macOS Intel |
| --- | --- | --- | --- |
| Clean installation | Passed | Passed | Passed |
| Published 0.2.9, original EXE or DMG | Passed | Passed | Passed |
| Published 0.2.7, original EXE or DMG | Passed | Passed | Passed |
| Rebuilt 0.2.8 and 0.2.5 fixtures | Passed | Passed | Passed |
| Rebuilt 0.2.3 fixture | Passed | Outside installer matrix | Outside installer matrix |

Installed upgrades used synthetic libraries and verified schema 18, matching records and matching attachment bytes. The native regression separately opened and restored synthetic libraries built from the historical migrations. It verified the upgrade from schema 17, including Chat history, drafts, search preference, receipts and memory, after reopening and restoring. The storage suite also checked SQLite integrity, foreign keys, backup recovery and a populated restore across 49 strict tables.

The candidate uses ZIP 9.10.1 in the document extractor with regenerated dependency notices. The update resolves the open ZIP advisories reported at the start of release acceptance. [Dependency update](https://github.com/Rutboy/plumb/commit/5b08a55af0dbe37bbeb0253fbfab976cae733a7d)

The available acceptance environment did not cover manual SmartScreen, browser quarantine and Gatekeeper checks, physical microphone testing, macOS 13 runtime testing, or installation on Windows without WebView2. CI assessed a synthetically quarantined Mac app and verified the signed microphone entitlement. The clean Windows runner already had WebView2. Paid provider inference was outside this acceptance run.

## Plumb 0.2.9

[Plumb 0.2.9 — Alpha](https://github.com/Rutboy/plumb/releases/tag/v0.2.9) was published as a prerelease on 24 December 2026. The product owner reported no issues during a manual macOS check and approved publication. No specific architecture, package or scenario is inferred from that report. See the [alpha notes](alpha-notes.md) for known limitations.

## Release identity

Tag `v0.2.9` points to [`b41db1928332bfe5e6b39c82aa2308630ce776f1`](https://github.com/Rutboy/plumb/commit/b41db1928332bfe5e6b39c82aa2308630ce776f1) on `main`. Both packages came from [CI run 51527132135](https://github.com/Rutboy/plumb/actions/runs/51527132135). The macOS job ran on retry after the first attempt failed to acquire a runner.

| CI archive | Attempt | SHA-256 |
| --- | --- | --- |
| [Windows x64 · 17744554638](https://github.com/Rutboy/plumb/actions/runs/51527132135/artifacts/17744554638) | 1 | `dff5ba4997f75202aab73a37e5c8b6e6903bf51c86fedbb8b0aa509162946259` |
| [macOS · 17747290216](https://github.com/Rutboy/plumb/actions/runs/51527132135/artifacts/17747290216) | 2 | `f3afe9a25e6f9ec2c6bf33fc61353e0b0e7c3f23b53d0a3fb99fec8560319730` |

Both CI archives contained identical source ZIPs. The ZIP comment matched the full commit SHA and all 614 files matched the Git tree. The project version, Windows installer and macOS app reported 0.2.9. The published [SHA256SUMS](https://github.com/Rutboy/plumb/releases/download/v0.2.9/SHA256SUMS) combines both CI manifests using the release filenames. All five public downloads were fetched without authentication and verified against the files prepared from CI.

| Release asset | SHA-256 |
| --- | --- |
| `Plumb_0.2.9_x64-setup.exe` | `7a4ad7d57ef325a8b66e8fab0dc2d6db6f92a85a098f6aeea123484f987ef5cc` |
| `Plumb_0.2.9_universal.dmg` | `1e977bc4e9cb484d0513176e1f684cca7d7fe48c1609a4b3e3fbfc219bb9ce6c` |
| `Plumb-universal.app.zip` | `ea0af3989adcf0dd2a4875ac3c6f191c62f80a019d804a4b8539cadf5c666879` |
| `plumb-source.zip` | `11c6223d6f485faf882a4e2195707e81b4c6556033d46d8b12b9023e9bf28a5a` |
| `SHA256SUMS` | `f95665c29796d9e3ab938ad470cc046ea1b814ab01a8bae7949a4fbeb143e4ad` |

## Automated acceptance

All 25 jobs passed on the final packages across Windows x64, Apple Silicon and Intel Macs.

- [Installed acceptance](https://github.com/Rutboy/plumb/actions/runs/51533837987) passed 11/11, including first launch and library checks on both Mac architectures.
- [Upgrades](https://github.com/Rutboy/plumb/actions/runs/51533843962) passed 10/10, including upgrades from the published 0.2.7 and the unpublished 0.2.8 baseline.
- [Offline checks](https://github.com/Rutboy/plumb/actions/runs/51533841086) passed 4/4, covering Windows workspaces and backups and reopening notes on both Mac architectures.

The [macOS packaging job](https://github.com/Rutboy/plumb/actions/runs/51527132135/job/159253391135) verified the ad-hoc signature and signed audio-input entitlement on both architectures in the DMG and APP ZIP. This fixes the incomplete bundle signature in 0.2.7 and restores microphone permission requests after the 0.2.8 regression. CI does not establish physical microphone behavior or the Finder outcome for browser downloads.

For future builds, follow the [installed acceptance procedure](build.md#installed-acceptance) on the same commit. A rebuild, rerun or signature change requires fresh evidence for the resulting bytes. CI artifact links expire.

## Historical evidence

- 0.2.5 [source](https://github.com/Rutboy/plumb/commit/2a315920e2ecc94f4f13d808a7c9d29b2e4f914e), [last QA revision](https://github.com/Rutboy/plumb/commit/8b9aa512d065cf88ad1f26aae771418ecec747bc), [Windows](https://github.com/Rutboy/plumb/actions/runs/50866296218/artifacts/17466603969), [macOS](https://github.com/Rutboy/plumb/actions/runs/50866296218/artifacts/17466692957) and [installed tests](https://github.com/Rutboy/plumb/actions/runs/50869651901). Withdrawn after the confirmation defect.
- 0.2.6 [final report](acceptance-0.2.6.md) preserved from [96c6b66](https://github.com/Rutboy/plumb/commit/96c6b66ecf93de3fd9f5fa786097c7efa919bc5c). Its branch names are historical. See the [original change notes](https://github.com/Rutboy/plumb/blob/e868f930fe242feeca6760aab71dab4f8c21d25c/docs/alpha-notes.md). Only [build 50878644461](https://github.com/Rutboy/plumb/actions/runs/50878644461) received that installed acceptance. [Build 50907711006](https://github.com/Rutboy/plumb/actions/runs/50907711006) was for comparison only. Artifact downloads expire.
- 0.2.7 [published release](https://github.com/Rutboy/plumb/releases/tag/v0.2.7). The owner reported successful Windows installation and launch after the SmartScreen warning, and a Gatekeeper block on macOS after Internet download.
- 0.2.8 draft. The universal DMG opened on Apple Silicon after **Open Anyway**, and a saved note reopened offline. The microphone check failed. The draft was not published.
- Strict byte-for-byte reproducibility (criterion 9) remains open pending an explicit owner decision. The prior comparison found differences in Windows timestamps and debug identifiers, APP ZIP metadata and DMG bytes. Do not normalize away differences or transfer test results between packages.

## macOS browser and Finder acceptance

The following checklists are for repeat testing. They do not document individual results from the owner’s manual check.

Run on clean Apple Silicon and Intel profiles, including macOS 13 at the support floor. Use the exact final DMG from the [published release](https://github.com/Rutboy/plumb/releases/tag/v0.2.9) or the corresponding draft when testing a future candidate. Record the GitHub URL, OS version, architecture, browser, hash, and result of each step. Keep Gatekeeper enabled.

1. Download the DMG in the browser. Compare its SHA-256 with CI and read its quarantine attribute with `xattr -p com.apple.quarantine "Plumb_0.2.9_universal.dmg"` from the download directory. Confirm the attribute exists before opening.
2. Open the DMG in Finder, drag Plumb to **Applications**, eject the image and double-click the installed APP. Record the warning text and whether **System Settings → Privacy & Security → Open Anyway** is offered. If appropriate for a verified download, use it and confirm that the main window opens. Record a failure if the app still cannot open. [Apple Support](https://support.apple.com/en-us/102445)
3. Create and save a synthetic note, quit with **Command-Q**, reopen and check its contents. Quit again, disconnect the network, reopen and check the same note.
4. On a separate profile with a working 0.2.7 installation and a test library, create a complete backup. Replace the APP in **Applications** using the browser-downloaded DMG. Record whether macOS requires another approval and verify notes, attachments, settings and the ability to restore the backup. If installing 0.2.7 for the baseline is blocked on that profile, record the blocker and use an existing working test installation. For the APP ZIP, also confirm quarantine, Finder extraction, strict signature validity and first launch from a clean profile.
5. Check native file selection, save and cancel dialogs, Finder drops and attachment access. Compare with the [installed-product checks](build.md#installed-product-checks).
6. For each container on both architectures use a fresh profile with a working microphone. Press **Record** and confirm the system prompt. Deny access, check that the error leaves the note intact and no empty attachment appears. Enable Plumb under **Privacy & Security → Microphone**, relaunch if prompted, retry and allow any WebView prompt. Record a short test, pause, resume, stop and play it. Quit with **Command-Q**, reopen offline and play the same attachment again. Record each result separately, including any missing prompt.

CI checks the APP from both final containers with `codesign` and `lipo` and verifies the installed copy from the DMG before launch. The `spctl` log is a diagnostic on a separate copy with a synthetic quarantine attribute. An ad-hoc signature can pass `codesign` while Gatekeeper declines trust in `spctl`. Record the actual Finder outcome separately.

## Windows and cross-platform owner checks

Use synthetic libraries on clean machines. Record the OS, architecture, hash, outcome and any prompts for each package.

- [ ] Download the final EXE from GitHub in a browser with SmartScreen and Defender enabled. Check the SHA-256 and record the prompt and outcome. Run the graphical NSIS offline on Windows x64 as a standard user, launch twice, upgrade from 0.2.7, uninstall preserving data, and reinstall. Use a fresh image already missing WebView2 for the offline runtime test.
- [ ] Check Windows DPI at 100%, 125% and 150%, moving between monitors, Explorer drag and drop and a lower-memory PC (8 GB). Watch WebView2 private memory over a long session.
- [ ] On each desktop, deny and grant microphone access, record, pause, play through real speakers and reopen. After a failed save, cancel both replacement paths, retry the original, then repeat and accept a replacement. Check cancellation of discard and restore. Verify corrupt backups leave live notes intact before a valid retry.
- [ ] After Windows trusted signing is available, check the exact signed files per the [SignPath validation plan](signpath.md#after-approval). Obtain separate owner approval before publishing any newly signed build.

## Signing modes

**Windows.** CI builds unsigned NSIS alpha packages. Trusted signing is conditional on [SignPath approval](signpath.md). Use the same candidate provenance and installed acceptance for any future signed build.

**macOS.** Alpha packages use Tauri ad-hoc signing without Apple credentials. A future Developer ID mode can supply a protected identity and notarization configuration at the existing Tauri bundle step and require ticket and publisher verification before hashing. [Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/)
