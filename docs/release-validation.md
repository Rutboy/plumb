# Plumb 0.2.9 · release validation

**0.2.9 is pending acceptance and publication approval.** This patch adds the macOS audio-input entitlement to the ad-hoc signature. During 0.2.8 acceptance, macOS denied microphone access before prompting because the signed bundle lacked the entitlement. Repeat acceptance on the final 0.2.9 packages.

The [published 0.2.7 prerelease](https://github.com/Rutboy/plumb/releases/tag/v0.2.7) remains available. The [alpha notes](alpha-notes.md) describe its features and limitations.

## Candidate identity

Use [CI](https://github.com/Rutboy/plumb/actions/workflows/ci.yml) on `main` with installers enabled. Run the [installed acceptance and upgrades suites](https://github.com/Rutboy/plumb/actions/workflows/installed.yml) and [offline checks](https://github.com/Rutboy/plumb/actions/workflows/offline.yml) with that build run ID on the same commit.

Record the full SHA, build run and attempt, both artifact IDs and archive digests, the four file hashes, signing status, acceptance job links and platform details. Keep one copy of the identical source ZIP and its full SHA in the ZIP comment. Recheck the archive against Git. When combining files for release, list their final asset filenames in one `SHA256SUMS` and compare every digest with the verified CI output. A rebuild, rerun or signature change requires fresh evidence for the resulting bytes.

### Historical evidence

- 0.2.5 [source](https://github.com/Rutboy/plumb/commit/2a315920e2ecc94f4f13d808a7c9d29b2e4f914e), [last QA revision](https://github.com/Rutboy/plumb/commit/8b9aa512d065cf88ad1f26aae771418ecec747bc), [Windows](https://github.com/Rutboy/plumb/actions/runs/50866296218/artifacts/17466603969), [macOS](https://github.com/Rutboy/plumb/actions/runs/50866296218/artifacts/17466692957) and [installed tests](https://github.com/Rutboy/plumb/actions/runs/50869651901). Withdrawn after the confirmation defect.
- 0.2.6 [final report](acceptance-0.2.6.md) preserved from [96c6b66](https://github.com/Rutboy/plumb/commit/96c6b66ecf93de3fd9f5fa786097c7efa919bc5c). Its branch names are historical. See the [original change notes](https://github.com/Rutboy/plumb/blob/e868f930fe242feeca6760aab71dab4f8c21d25c/docs/alpha-notes.md). Only [build 50878644461](https://github.com/Rutboy/plumb/actions/runs/50878644461) received that installed acceptance. [Build 50907711006](https://github.com/Rutboy/plumb/actions/runs/50907711006) was for comparison only. Artifact downloads expire.
- 0.2.7 [published release](https://github.com/Rutboy/plumb/releases/tag/v0.2.7). The owner reported successful Windows installation and launch after the SmartScreen warning, and a Gatekeeper block on macOS after Internet download.
- 0.2.8 draft. The universal DMG opened on Apple Silicon after **Open Anyway**, and a saved note reopened offline. The microphone check failed. The draft was not published.
- Strict byte-for-byte reproducibility (criterion 9) remains open pending an explicit owner decision. The prior comparison found differences in Windows timestamps and debug identifiers, APP ZIP metadata and DMG bytes. Do not normalize away differences or transfer test results between packages.

## macOS browser and Finder acceptance

Run on clean Apple Silicon and Intel profiles, including macOS 13 at the support floor. Use the exact final DMG as a direct download from a draft GitHub Release accessible to the owner. Record the GitHub URL, OS version, architecture, browser, hash, and result of each step. Keep Gatekeeper enabled.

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
- [ ] After Windows trusted signing is available, check the exact signed files per the [SignPath validation plan](signpath.md#after-approval). Obtain separate owner approval before public publication.

## Signing modes

**Windows.** CI builds unsigned NSIS alpha packages. Trusted signing is conditional on [SignPath approval](signpath.md). Use the same candidate provenance and installed acceptance for any future signed build.

**macOS.** Alpha packages use Tauri ad-hoc signing without Apple credentials. A future Developer ID mode can supply a protected identity and notarization configuration at the existing Tauri bundle step and require ticket and publisher verification before hashing. [Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/)
