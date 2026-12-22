# Plumb 0.2.7 · release validation

**Internal testing only. Public distribution is blocked.** The [alpha notes](alpha-notes.md) describe the change. This PATCH keeps the 0.2.6 confirmation fixes and protects a failed recording when another file is selected or dropped. Storage schema 11, the backup format and permissions are unchanged.

## Candidate identity

Use [CI](https://github.com/Rutboy/plumb/actions/workflows/ci.yml) on main with installers enabled, then [installed and offline acceptance](build.md#installed-acceptance) on the same SHA. Record the full SHA, CI run and attempt, both artifact IDs and archive digests, four file hashes, QA job links and platform details together outside Git. Keep one copy of the identical source ZIP and include the [change notes](alpha-notes.md). The source ZIP comment must equal the full SHA. Recheck the archive against Git. A rebuild, rerun or signature change needs new hashes and installed tests. CI compilation alone does not establish installed behavior.

### Historical evidence

- 0.2.5 [source](https://github.com/Rutboy/plumb/commit/2a315920e2ecc94f4f13d808a7c9d29b2e4f914e), [last QA revision](https://github.com/Rutboy/plumb/commit/8b9aa512d065cf88ad1f26aae771418ecec747bc), [Windows](https://github.com/Rutboy/plumb/actions/runs/50866296218/artifacts/17466603969), [macOS](https://github.com/Rutboy/plumb/actions/runs/50866296218/artifacts/17466692957) and [installed tests](https://github.com/Rutboy/plumb/actions/runs/50869651901). Withdrawn after the confirmation defect.
- 0.2.6 [final report](acceptance-0.2.6.md) preserved from [96c6b66](https://github.com/Rutboy/plumb/commit/96c6b66ecf93de3fd9f5fa786097c7efa919bc5c). Its branch names are historical. See the [original change notes](https://github.com/Rutboy/plumb/blob/e868f930fe242feeca6760aab71dab4f8c21d25c/docs/alpha-notes.md). Only [build 50878644461](https://github.com/Rutboy/plumb/actions/runs/50878644461) received that installed acceptance. [Build 50907711006](https://github.com/Rutboy/plumb/actions/runs/50907711006) was for comparison only. Artifact downloads expire.
- Strict byte-for-byte reproducibility (criterion 9) remains open pending an explicit owner decision. The prior comparison found differences in Windows timestamps and debug identifiers, APP ZIP metadata and DMG bytes. Do not normalize away differences or transfer test results between packages.

## Owner checklist

Use synthetic libraries on clean machines. Record the OS, architecture, hash, outcome and any prompts for each package.

- [ ] Windows client x64 with and without WebView2 already installed. Run the graphical NSIS offline as a standard user, launch twice, upgrade, uninstall preserving data and reinstall. Use a fresh image without the runtime. Leave existing installations and OS protections intact.
- [ ] Check Windows DPI at 100%, 125% and 150%, moving between monitors, Explorer drag and drop and a lower-memory PC (8 GB). Watch WebView2 private memory over a long session.
- [ ] Test Apple Silicon and Intel including the oldest supported macOS 13 configuration. Check Finder, native pickers, keyboard shortcuts and reopening after Command-Q.
- [ ] On each desktop, deny and grant microphone access, record, pause, play through real speakers and reopen. After a failed save, cancel both replacement paths, retry the original, then repeat and accept a replacement. Check cancellation of discard and restore. Verify corrupt backups leave live notes intact before a valid retry.
- [ ] After signing, repeat installation and upgrade from normal browser downloads with SmartScreen and Gatekeeper enabled. Recheck licenses, hashes and source. Obtain separate owner approval before publication.

## Signing preparation

Keep routine CI unsigned. Use an approval-protected signing environment on a reviewed commit. Limit credentials to signing jobs, avoid PR and QA access, mask secrets and remove temporary keys and keychains even on failure.

**Windows.** The publisher needs a trusted Authenticode code-signing identity, access to the protected key or signing service, and an RFC 3161 timestamp service. Configure [Tauri signing](https://v2.tauri.app/distribute/sign/windows/) with the provider's signCommand or certificate thumbprint and timestamp URL. Use SHA-256 for file and timestamp. Sign the app before packaging and sign NSIS. Check publisher, chain and timestamp on both with [SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool) verify /pa /v.

**macOS.** Use an authorized Apple Developer Program team, Developer ID Application certificate and private key. Import the encrypted P12 into a temporary keychain through protected APPLE_CERTIFICATE and APPLE_CERTIFICATE_PASSWORD secrets. Select the team identity and hardened runtime, verify entitlements and sign the universal APP and DMG. For notarization supply an authorized App Store Connect API key, issuer and key ID, or Apple ID, team ID and app-specific password. Follow [Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/) and [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution). Wait for acceptance, staple and validate tickets on the APP before archiving and on the DMG before hashing. Verify with codesign, stapler and spctl on both architectures.
