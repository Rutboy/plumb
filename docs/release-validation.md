# Plumb · release validation

## Plumb 0.20.0

[Plumb 0.20.0](https://github.com/Rutboy/plumb/releases/tag/v0.20.0) · 2 January 2027, 16:09:55 UTC · [`3bc269a94074c11d0021f507e4d0e34cbc406810`](https://github.com/Rutboy/plumb/commit/3bc269a94074c11d0021f507e4d0e34cbc406810) · SQLite schema 28 · L3. GitHub returned this public release as Latest with draft and prerelease both false. This documentation follows the tagged commit.

### Packages and provenance

The [main CI](https://github.com/Rutboy/plumb/actions/runs/53306726531) and [CodeQL](https://github.com/Rutboy/plumb/actions/runs/53306726113) passed. [Installer run 53306749079](https://github.com/Rutboy/plumb/actions/runs/53306749079) built both platforms from that same commit with `installers=true` and `macos-26`. [Windows artifact](https://github.com/Rutboy/plumb/actions/runs/53306749079/artifacts/18472356823) · [Mac artifact](https://github.com/Rutboy/plumb/actions/runs/53306749079/artifacts/18470722643). CI artifacts expire after seven days. The earlier [failed run](https://github.com/Rutboy/plumb/actions/runs/53290573879/job/165034955398) contributed no files. [PR 32](https://github.com/Rutboy/plumb/pull/32) corrected the media verifier to check each Mach-O architecture separately after it mistook a second architecture header for a library path.

| Public asset | Bytes | SHA-256 |
| --- | ---: | --- |
| [`Plumb_0.20.0_x64-setup.exe`](https://github.com/Rutboy/plumb/releases/download/v0.20.0/Plumb_0.20.0_x64-setup.exe) | 311139212 | `367e9190bd72d5367c741dba6368dc450287a3aa8fa76192ec3ccc7c9202883b` |
| [`Plumb_0.20.0_universal.dmg`](https://github.com/Rutboy/plumb/releases/download/v0.20.0/Plumb_0.20.0_universal.dmg) | 35518106 | `9f5730b51e3ec46edb3f329914abf4c2a1c2459d40d8275133063f47b30af10e` |
| [`Plumb-universal.app.zip`](https://github.com/Rutboy/plumb/releases/download/v0.20.0/Plumb-universal.app.zip) | 35430663 | `4a85ec21362dc974be59e83cbbac8ad30f71b2ec0b4003486fe8c7396582fc90` |
| [`plumb-source.zip`](https://github.com/Rutboy/plumb/releases/download/v0.20.0/plumb-source.zip) | 3640249 | `5a80af86993b82969c289db865c72ca77ab2ff86287497c2cb78716ecba942ea` |
| [`ffmpeg-8.1.4.tar.xz`](https://github.com/Rutboy/plumb/releases/download/v0.20.0/ffmpeg-8.1.4.tar.xz) | 11782376 | `8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac` |
| [`SHA256SUMS`](https://github.com/Rutboy/plumb/releases/download/v0.20.0/SHA256SUMS) | 445 | `2a68d37e99774b68e1c139cabf29c12553690e34ba76c68cb0a6a903e20be763` |

Both CI archive digests and internal manifests matched. The two identical source ZIPs contained the commit SHA as their comment. All 946 files in each matched their Git blobs. Both copies of FFmpeg source matched the build pin. The published manifest uses bare filenames for the five payloads. Anonymous downloads of all six assets matched GitHub metadata and the accepted files. The [README](https://github.com/Rutboy/plumb/blob/v0.20.0/README.md) linked the release and all assets. All six English screenshots rendered on GitHub and matched the PNGs in Git. These came from an isolated Windows Tauri build of the same application code with synthetic data, including a scripted Chat response. All four older releases, their tags and 20 asset records remained intact.

- [Windows x64](https://github.com/Rutboy/plumb/actions/runs/53306749079/job/165085719667) produced a per-user NSIS installer. Setup and the application identified as Plumb 0.20.0, unsigned, with all six project icon sizes. The embedded offline WebView2 installer was 295,200,992 bytes with a valid Microsoft signature.
- [Mac universal](https://github.com/Rutboy/plumb/actions/runs/53306749079/job/165085719688) passed strict signature checks on the original app, the mounted DMG and the extracted ZIP. Both slices had ad-hoc signatures and only the microphone entitlement. The usage description was present. Info.plist and both Mach-O slices specified macOS 13.0. The installed scenarios below used the DMG.
- Both platforms passed checks for the production identifier `app.plumb.desktop`, known development markers, the two bundled media tools and ten license and attribution files. CI passed ten fixture and verifier tests and 1,431 frontend tests with four skipped. The installer run passed 362 Windows and 360 Mac Rust tests with 23 and 22 ignored respectively in the default suite. Separate media and recovery checks also ran.

### Installed acceptance for 0.20.0

All 38 successful job logs identified installer run 53306749079, the release commit and matching source, FFmpeg and platform digests. The first attempts of two Apple Silicon upgrades and one offline job did not acquire hosted runners and executed zero steps. Only those jobs were retried.

| Hosted checks | Result | Coverage |
| --- | --- | --- |
| [Acceptance](https://github.com/Rutboy/plumb/actions/runs/53315841321) | 11/11 | Clean install, populated libraries, restart, backup and recovery. Windows also covered standard-user installation, scaling, shortcuts, crash and timing. |
| [Latest](https://github.com/Rutboy/plumb/actions/runs/53315843407) | 13/13, attempt 2 | Official 0.15.0, 0.9.0 and 0.2.9 on Windows x64, Apple Silicon and Intel. Synthetic provider profiles and Windows Chat. |
| [Upgrades](https://github.com/Rutboy/plumb/actions/runs/53315845424) | 10/10 | Published 0.2.7 and rebuilt 0.2.8 and 0.2.5 on all three targets. Rebuilt 0.2.3 on Windows also exercised schema 10. |
| [Offline](https://github.com/Rutboy/plumb/actions/runs/53315847585) | 4/4, attempt 2 | Windows workspace and backup flows, Mac installation, first launch, keyboard editing and saved Markdown after relaunch. Connectivity returned on all four runners. |

**Upgrade from the published 0.15.0.** [Windows](https://github.com/Rutboy/plumb/actions/runs/53315843407/job/165130153992), [Apple Silicon](https://github.com/Rutboy/plumb/actions/runs/53315843407/job/165130153643) and [Intel](https://github.com/Rutboy/plumb/actions/runs/53315843407/job/165130154631) checked the original installer digests and opened schema 26 before migrating to 28. Matching rows and media bytes survived removal and reinstallation. The fixture covered two workspaces, the startup preference, 100 notes, tasks, boards, calendars, recurring meetings, Chat history, drafts, memory, 25 images and a WAV. SQLite integrity and foreign keys passed. No external Chat grants appeared.

Windows checked storage attribution for both referenced and unassigned legacy files without digests. Neither qualified for cleanup. Backup and restore preserved the media and renewed the memory privacy stamp. Both Mac architectures checked a complete storage report, Finder attachment bytes, rejection of a damaged backup, native restore and WAV playback. First-launch checks on Mac preserved a meeting, a note, a checklist task and an unsent Chat draft after removal and reinstallation.

### Remaining limits for 0.20.0

- [Apple Silicon](https://github.com/Rutboy/plumb/actions/runs/53315841321/job/165113120430) and [Intel](https://github.com/Rutboy/plumb/actions/runs/53315841321/job/165113120445) launched on macOS 15.8.3. Gatekeeper rejected a separate synthetically quarantined copy on both (`spctl` exit 3). No Developer ID or notarization. Browser download prompts, Finder approval and macOS 13 runtime remain unverified. The [Windows clean runner](https://github.com/Rutboy/plumb/actions/runs/53315841321/job/165113120325) already had WebView2 158.0.4370.61. SmartScreen interaction and installation on Windows without WebView2 remain unverified.
- Local Windows Rust tests still had the same 13 credential and calendar failures recorded in stage 6.1 (349 passed, 23 ignored). Clean hosted test profiles passed. QA-VAULT-01, interactive microphone and Mac transfer checks, and [external integration limits](#plumb-stabilization) remain open. No paid AI calls or live calendar changes were made. This release does not establish full parity.

## Stage 6.1 local acceptance

2 January 2027 · Plumb **0.20.0** · schema **28** · L3. Clean [main after PR 29](https://github.com/Rutboy/plumb/commit/addff7c1d969bf03e050e80a080fb35e7e646528) and [implementation 3cb69d5](https://github.com/Rutboy/plumb/commit/3cb69d519de0d04e6b5731f87aeade01cc14d0c7). The [base CI](https://github.com/Rutboy/plumb/actions/runs/53265843117) and [base CodeQL](https://github.com/Rutboy/plumb/actions/runs/53265841239) apply only to the merge. Use the stage 6.1 PR for the final documentation SHA, both workflow results and any reruns. Require successful checks on that head before approval and verify the actual merge separately. The [migration decision](migration.md#stage-61--closing-the-migration) remains conditional on independent acceptance, owner approval and merge.

**Reproduction and fix.** A synthetic schema 10 library with five files upgraded to schema 28. Before the fix, the new upgrade test returned a partial report with cleanup blocked as `incomplete`. Both the pinned opening scan and the report used the same mandatory string read for a nullable column. [Inventory](../src-tauri/src/store/storage.rs) now distinguishes absent digests from malformed entries. [Removal and recovery](storage.md#managed-storage-and-cleanup) still require a matching digest. No schema, backup format, identifier or IPC change. Independent static review found no blocking issue.

| Contract | Evidence on Windows x64, NT 10.0.26300, WebView2 159.0.4402.78 |
|---|---|
| F07 | PASS in a disposable Tauri release build. Delayed 8 MiB drop, concurrent edit and workspace switch produced one link in the original note. Tested cancel, failed read and retry, trashed destination, explicit draft copy and byte checks after restart. |
| L04 | PASS. WebView2 rejected a compatibility-equivalent name. Native and frontend tests cover case, accents, Cyrillic, competing writers, restore of existing collisions and manual correction. |
| D16 | PASS. [Schema 10 fixture](../src-tauri/src/store/storage/tests.rs) covered current text, history only, Trash only, shared and unreferenced media. The mixed library had 39 media bytes, split into 16 and 3 exclusive, 6 shared and 14 unassigned. After cleanup 33 remained, including 8 unassigned. All five nulls remained in SQLite and the files reopened byte-for-byte. Restoring a separate v10 backup preserved its source and all 30 copied bytes. Restore establishes a new copy baseline as documented above. |
| D17 | PASS. Only the verified 6-byte orphan qualified in the native fixture. Removing a digest after preview invalidated that candidate. Modified content with identical length and timestamp failed verification. Missing media and a null recovery digest failed closed. Existing tests covered competing operations, link changes, disk pressure and interruption. [WebView2](../scripts/stage-six-smoke.mjs) retained the 27-byte unverified fixture, handled Escape and Cancel and removed only the verified 30-byte file after native confirmation. |

The isolated executable SHA-256 was `68e908dc5b8935723ce88cacb0488cac74e24c10726ec7b7c432596d86c095cf`. The first run reached cleanup, then CDP refused the third connection. The stopped fixture passed SQLite quick check with the expected two files. A complete fresh run of `npm run test:desktop -- --stage-six` passed including the third launch, RU/EN, compact view, light/dark and focus return. Use the [isolation procedure](#stage-6-local-product). This was a test build with a separate identifier and directory. No installer, external AI generation, real calendar operation or invitation was exercised.

- PASS for version consistency, TypeScript, Vite, Biome lint and formatting, rustfmt and Clippy with warnings denied. Vitest passed 1,431 with four skips. The targeted native run passed 22/22 (20 storage tests, upgrade and restore across real schemas, and the 5,000-event ICS case).
- **Local full Rust remains red** with 349 passed, 13 failed and 23 ignored. The three vault probes failed again, including Windows error 8. The calendar failures occurred during credential setup, including two ICS file errors. Keep QA-VAULT-01 open. Hosted tests cover their own profiles.

<details>
<summary>Windows local failures on 3cb69d5</summary>

```text
ai::tests::isolated_os_credentials
subscriptions::accounts::tests::catalog_loss_and_recovery_through_native_scheduler
subscriptions::accounts::tests::conditional_writes_over_tls
subscriptions::accounts::tests::direct_collection_refresh_and_snapshot_privacy
subscriptions::accounts::tests::discovery_over_tls
subscriptions::accounts::tests::initial_multistatus_over_tls
subscriptions::accounts::tests::isolated_caldav_credentials
subscriptions::accounts::tests::per_collection_denial_requires_confirmation_and_preserves_siblings
subscriptions::accounts::tests::resource_guards_over_tls
subscriptions::accounts::tests::retry_only_after_verified_absence_and_same_payload_over_tls
subscriptions::isolated_subscription_credentials
subscriptions::wire::feed_over_verified_tls
subscriptions::wire::upgrade_legacy_url_in_place
```

</details>

## Plumb stabilization

This register carries open work into the independent roadmap. Close each row with the candidate SHA, OS, profile, expected and actual outcome, sanitized evidence and a regression for any defect. Preserve historical decisions. The [960 original rows](external-acceptance-5.3.csv), [evidence by scenario](#external-results-by-scenario), [memory cases](external-memory-cases.md) and [outstanding combinations](#outstanding-acceptance-matrix) remain authoritative for individual cases. Plumb has 69 PASS, 1 FAIL, 6 PARTIAL, 543 BLOCKED, 4 HISTORICAL and 6 NOT APPLICABLE entries there. Keep every unresolved combination open even when a sibling profile passed. Invitations remain outside authorization. Unknown receipts stay fenced. No automatic provider fallback.

| Open item | Evidence and limitation | Closure and release impact |
|---|---|---|
| I07 · NOT VERIFIED · QA-VAULT-01, QA-LIVE-01 | Both endpoints authenticated. Selected OpenAI editor, speech and Chat calls worked. Windows credential writes failed, Keychain is unverified, OpenRouter inference lacks evidence and WEB_UNAVAILABLE remains unresolved. | Complete I07-01–14 per provider on both OSes with functioning vaults, including restart, rotation, failed replacement, disconnect, web, media, tools, citations, cancellation and recovery. Require separate authorization for live work. Keep provider support qualified until then. |
| R09 · NOT VERIFIED · QA-MEM-ANSWER-01 | R06–08, R15, R18 and R22 have live observations. English R21 quoted the document. R02/R17 receipts and the translation observation remain open. | Reconcile receipts without replay. Complete matched RU/EN cases and critical repeats, false recall, permissions, correction and forgetting. Verify answer quality before claiming reliable memory. |
| M43 · NOT VERIFIED · QA-LIVE-01 | Two HTTPS feeds and parser recovery were sampled. Desktop vault and regular scheduling remain unproven. | Complete M43-01–12 on both platforms, including sharing, scheduled polls, recurrence changes, outages, invalid feed, URL replacement, revocation, restart, restore and linked material retention. Verify ICS stays outside Chat. Avoid freshness guarantees pending proof. |
| M44 · NOT VERIFIED · QA-LIVE-01 | Partial personal Yandex and Radicale reads and scoped Chat on Windows. Missing 360, Mac and managed permission transitions. | Complete the read and reconnect drill per provider and OS, including partial collections, ACL changes, time boundaries, restart and restore. Cover CHAT-01–08 with default denial, citations, incomplete coverage, revocation, stale evidence and no implicit regrant or leakage. Require proof before expanding access. |
| M45 · NOT VERIFIED · QA-YA-LIFECYCLE-01 | One Yandex create had a confirmed receipt. Radicale covered conflicts and lost responses. Numeric ETags and stripped markers leave Yandex edits and deletion unconfirmed. No restricted mode was approved. | Keep unsafe writes blocked. Require conditional create, update and deletion, recurrence, conflict, loss and independent readback for each provider including 360 on both systems. Retain RP01–08 and RP10–13 across M44–45. Any narrower claim needs documented comparison and an owner decision. Leave existing test objects untouched. |
| Windows credentials and ICS stability | [CredWriteW error 8](#verification-on-the-final-implementation) reproduced outside Plumb. The local profile still fails. An earlier macOS main run failed preparing 5,000 events. The unchanged assertion passed locally in 6.1. | Diagnose the profile and repeat vault and dependent tests on clean systems before certifying integrations. Repeat `large_native_document_and_paged_ranges` under Mac CI load and isolate any recurrence before accepting that boundary. One pass cannot establish stability. |
| macOS interactive app | No interactive Mac in this run. Hosted compilation, bootstrap and APFS checks cover different behavior. | Before Mac release, run [desktop transfer and editor cases](build.md#final-platform-checklist) in WKWebView. Cover Command shortcuts, real clipboard, conflict and restart, Finder drop, dialogs and cancellation, offline import/export, damaged and large ZIP, pressure and restore. Generate both PDFs, check selection, search, copy and URI handlers in Preview. Repeat F07, L04 and D16–17 with mixed media, native keep/cancel/remove and restart. |
| Native devices and credentials | Windows WASAPI and synthetic media results remain in the [earlier evidence](#media-checks-pending-for-the-next-desktop-candidate). Physical prompts and interactive Mac use remain open. | Repeat mic denial, grant, hidden prompt, device change, pause, recovery, playback and export in editor, dictation and Chat. Check Keychain and Credential Manager with independent profiles. Require target-device evidence before claiming permission and recovery behavior. |
| Distribution and desktop regression | [Prior package checks](#remaining-checks-for-0150) include a synthetic Gatekeeper rejection and Windows with WebView2 already present. No 6.1 release package was tested. | Before distribution repeat the [Mac](#macos-browser-and-finder-acceptance) and [Windows](#windows-and-cross-platform-owner-checks) checklists on actual packages. Include browser quarantine, Finder approval, Intel and Apple Silicon at the supported floor, SmartScreen, offline NSIS without runtime, upgrade, reinstall, DPI, memory soak and signing where applicable. Record results per artifact. |

## Stage 6 local product

Plumb **0.20.0**, schema **28**. Base [c13b5a6](https://github.com/Rutboy/plumb/commit/c13b5a6e915fe6c355c1bcb4579c1739e7e6e092). Windows application and WebView2 checks on [38c8442](https://github.com/Rutboy/plumb/commit/38c84427a615b95be679930dbbbdb0279f429a61). [6914e38](https://github.com/Rutboy/plumb/commit/6914e38b4305402704e21ecfa2b96467df3e0a50) adds tests only. See the [parity matrix](product-parity-audit.md), [port map](migration.md#stage-6--local-product) and [cleanup contract](storage.md#managed-storage-and-cleanup). The stage 6 PR records the exact publication head and check runs.

| Contract | Fixture and check | Result and boundary |
|---|---|---|
| F07 | Delay the real drop receipt for an 8 MiB file. Switch notes, return, edit and move to another workspace. Deliver once and reopen. Cancel a paste, retry a failed read and trash the destination during another import. | Windows WebView2 PASS. Only the original document acquired the link, with the concurrent edit intact. The linked bytes survived two restarts. A deleted source stayed trashed. Only the explicit copy action recovered the draft. Synthetic conflict tests also cover unavailable browser storage and a different UUID for the same day. |
| L04 | Compare case, Cyrillic, composed accents and compatibility characters. Race two writers. Reopen and restore a pre-existing duplicate pair, then rename one. | PASS on Windows. The forms show the conflict and SQLite rejects an equivalent key. Existing identities remain available. No schema rewrite. |
| D16 | Compare managed files with the report on an isolated library, two workspaces and shared assets. Exercise incomplete reads, unknown free space, 97 eligible files and the compact display. | PASS on Windows. Shared bytes counted once. Both the total and the next bounded batch are covered by native and presentation tests. No arbitrary directory scan. |
| D17 | Confirm or cancel through the native dialog. Recheck a changed reference, history, Trash, templates, Chat, encoded links, changed file and directory identities. Interrupt before and after the database commit, exhaust the SQLite page budget and queue cleanup behind backup and restore. | PASS on Windows. Escape and Cancel preserved the candidate. Confirm removed the 30-byte orphan. The linked file remained byte-identical. Recovery restored valid inventory and a new scan could be retried. The disk pressure case limits a temporary SQLite database only. |

Run the [stage 6 harness](../scripts/stage-six-smoke.mjs) with the Windows [desktop runner](../scripts/smoke-desktop.mjs) and the flag `--stage-six` on a fresh isolated build. The runner verifies the active media root before exercising the app. It requires a disposable library override, an isolated app identifier and synthetic input. Its Windows confirmation helper checks the test marker, process, locked dialog implementation and expected fixture. Never point it at a personal profile.

- The Windows release build used the repository web bundle and a test-only identifier and library. WebView2 passed `--stage-six`, `--workspace`, `--workspace-preference`, `--meetings` and `--chat`. UI checks covered RU/EN, wide and compact layouts, both themes, keyboard return and the local UI kit. A synthetic component comparison used KakDela storage and media status views with local fixtures.
- TypeScript, lint, formatting, build, version checks, license inventory and Clippy passed. Vitest passed 1,430 with four existing skips. The initial local Windows Rust run had 344 passes, 13 failures and 23 ignored. On [89a8497](https://github.com/Rutboy/plumb/commit/89a84973e9d2524a7a708e0ac9602d09048c1c93) the full run including the SQLite exhaustion case had 345 passes, the same 13 failures and 23 ignored. The 13 names match the stage 5.3 host credential failures exactly. All 16 storage tests passed, as did nine offline media checks. Independent Windows QA repeated the native flow on a fresh build, 16 storage tests and 49 targeted Vitest tests. The subsequent [macOS Clippy finding](https://github.com/Rutboy/plumb/actions/runs/53204927345/job/164761700100) required qualifying the Windows-only directory creation call and removing an unused import. Do not treat the affected Windows credential paths as locally verified.
- Independent code review caught a lost parked draft, identity changes on a reused journal day, escaped Markdown references and file replacement races. The reviewed implementation retained the conflict editor, bound saves to the original UUID, checked encoded references and strengthened native file identity checks. Re-review passed at 38c8442.
- These local checks do not certify the interactive Mac dialogs, physical device permissions, live provider profiles or a release. The earlier merged main run had an isolated macOS failure preparing the 5,000-event ICS fixture. The assertion remains unchanged. Consult the CI run for each candidate rather than carrying its outcome across revisions.

## Owner decision after stage 5.3

Development of stage 5 is complete. The owner authorized stage 6. Full external acceptance remains open. [PR 28](https://github.com/Rutboy/plumb/pull/28) merged the reviewed [28c0d56](https://github.com/Rutboy/plumb/commit/28c0d56d2208d00b948f56b34781160abc0cc83f) into [main at c13b5a6](https://github.com/Rutboy/plumb/commit/c13b5a6e915fe6c355c1bcb4579c1739e7e6e092) with identical trees at version 0.19.1. The source branch and the original [960 matrix rows](external-acceptance-5.3.csv) are retained. Historical NO-GO decisions below describe their original candidates. The new decision changes sequencing only.

| Open item | Existing evidence and limit | Evidence needed to close |
|---|---|---|
| I07 · QA-VAULT-01, QA-LIVE-01 | Both endpoints authenticated. Selected OpenAI calls worked. The local Windows profile rejected credential writes, interactive macOS was unavailable and the OpenRouter account lacked funds. Connectivity does not establish inference. | On functioning Windows and Mac profiles, prove ordinary save, restart, replacement, failed replacement and disconnect. Complete the outstanding editor, Chat, speech and web cases with the chosen provider and approved limits. Investigate WEB_UNAVAILABLE without replaying unknown requests. |
| R09 · QA-MEM-ANSWER-01 | Live service checks include R06–08, R15, R18 and R22. One English R21 quoted the document. R17 stopped at an unknown result. The translation observation is preserved. | Complete missing matched runs and critical repeats on synthetic scopes, including permissions and response quality. Reconcile R02/R17 separately. Use fresh operations only. |
| M43 · QA-LIVE-01 | Two controlled feeds exercised HTTPS and recovery. The normal credential and scheduling path was unavailable. Stale data remains a risk. | Observe scheduled refresh, recurring changes, failure and recovery, URL replacement, revocation, restart and restore in both desktop apps. Preserve linked materials and exclude ICS from Chat. |
| M44 · QA-LIVE-01 | Personal Yandex and Radicale discovery, reading and scoped Chat were sampled on Windows. The 360 account, managed permissions and Mac session were missing. | Exercise provider-specific ACL changes, failed collections, reconnect, scoped Chat, restart and restore on both systems, including 360. Verify that revoked evidence stays inaccessible. |
| M45 · QA-YA-LIFECYCLE-01 | A fresh Yandex create produced one PUT and a receipt. Radicale covered conflicts and lost responses. A bare ETag cannot authorize safe edits or deletion. | Prove conditional writes and independent readback per provider including 360 and Mac. Otherwise substantiate the limitation against KakDela and obtain an explicit owner decision. No restricted mode has been accepted. Keep unknown operations fenced. |

All other unverified cases, including invitation permissions, remain as recorded in the matrix. [Reviewed CI](https://github.com/Rutboy/plumb/actions/runs/53184402427), [CodeQL](https://github.com/Rutboy/plumb/actions/runs/53184398546), [main CI](https://github.com/Rutboy/plumb/actions/runs/53199983618) and [main CodeQL](https://github.com/Rutboy/plumb/actions/runs/53199982720) are automated evidence only. Stage 6 uses isolated synthetic fixtures. It adds no live AI requests or real calendar mutations.

## Stage 5.3 external acceptance

**NO-GO for stage 6.** Plumb **0.19.1**, schema **28**. Final executable sources [`e2e72c2a37ced4780a049b650ee23ccfe450beb9`](https://github.com/Rutboy/plumb/commit/e2e72c2a37ced4780a049b650ee23ccfe450beb9), starting at [`3234bf4`](https://github.com/Rutboy/plumb/commit/3234bf42ae2eb6fe72be82a489192ab7e41d6a80). Reference [KakDela 3352679](https://github.com/Rutboy/kakdela/tree/3352679a0c42151764ebebb6d788dff994d4bc78). Consult [draft PR 28](https://github.com/Rutboy/plumb/pull/28) for the documentation head and [checks for the published head](https://github.com/Rutboy/plumb/pull/28/checks). A green result on the baseline applies only to that revision.

### Acceptance decision and open issues

| Audit | Status | What was demonstrated | Outstanding acceptance |
|---|---|---|---|
| I07 | NOT VERIFIED | Authenticated OpenAI and OpenRouter. Selected OpenAI editor, speech and Chat calls worked on Windows. The owner accepted connectivity as the OpenRouter check. | QA-VAULT-01 and QA-LIVE-01. No successful ordinary profile lifecycle. No funded OpenRouter inference. One unresolved OpenAI web request. |
| R09 | NOT VERIFIED | Fixed reordered recall. Live RU/EN updates, clarification, forgetting, access checks, response loss and note counts below. | QA-MEM-ANSWER-01. One R21 answer failed. Fresh R17 stopped at an unknown provider receipt. Critical repeats and cross-product coverage are incomplete. |
| M43 | NOT VERIFIED | Two controlled feeds over verified HTTPS, stable identities, parser recovery and local privacy tests. | QA-LIVE-01. No end-to-end subscription through normal vault and desktop scheduler. |
| M44 | NOT VERIFIED | Windows native discovery on personal Yandex Calendar and Radicale, scoped read and controlled Chat access. | QA-LIVE-01. Missing Yandex 360, operating-system profile, full rights and reconnect matrix. |
| M45 | NOT VERIFIED | One live Yandex creation with a confirmed receipt and one PUT. Radicale series, conflict, replay, connection loss and recovery passed. | QA-YA-LIFECYCLE-01. Yandex edits and deletion remain blocked. No restricted-mode acceptance, no 360 or interactive Mac lifecycle. |

The five MUST rows remain open in the [parity audit](product-parity-audit.md). The identified Plumb matching and note-count defects were corrected. The outstanding quality failures, incomplete receipts and provider restrictions prevent closing all issues. No unauthorized write, disclosure, duplicate or false success was observed in the checked paths. Untested paths remain unverified. Full external parity has not been demonstrated. Keep stage 5 open.

### Evidence for independent review

The [sanitized stage 5.3 matrix](external-acceptance-5.3.csv) preserves all original field values and statuses. The file uses UTF-8 and LF line endings. Read it alongside the [frozen memory cases](external-memory-cases.md) and the [separate stage 5.1 observations](external-memory-observations.csv). This publication reconciles existing records. No new provider calls or external calendar operations were made to publish it.

| Product | PASS | FAIL | PARTIAL | BLOCKED | HISTORICAL | NOT APPLICABLE | Rows | OpenAI POST |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Plumb | 69 | 1 | 6 | 543 | 4 | 6 | 629 | 231 |
| KakDela | 9 | 4 | 2 | 316 | 0 | 0 | 331 | 52 |
| Total | 78 | 5 | 8 | 859 | 4 | 6 | 960 | 283 |

Rows describe planned combinations, observed steps and historical evidence. **960 is a row count.** There is no one-to-one relationship between a row, a test and an HTTP request. Of 91 rows with a positive POST count, two are BLOCKED (R17 and public web) and four are HISTORICAL (the earlier R22 path). Conversely, recovering an existing result in R18 required zero new POSTs. Sum the integer `OpenAI POST` column by `Product` **without filtering statuses** to reproduce the dispatch totals. Group by `Product` and `Status` to reproduce the row counts. The five FAIL rows comprise Plumb R21 EN sample 1 and KakDela R15 EN samples 1–2, R22 RU sample 1 and R22 EN sample 2.

Use `Case`, `Product`, `SHA`, `Host`, `Profile` and `Proof` together. For a planned row with no dispatch, SHA identifies the target revision only. The proof labels identify sanitized observations in this report. Credentials, customer records and raw transport logs are excluded.

| Revision in chronological order | Evidence and scope | OpenAI POST |
|---|---|---:|
| [fae7ed8](https://github.com/Rutboy/plumb/commit/fae7ed82ac15a46d121fd296a61613f154aa3e30) | First reordered recall fix. `ya-first` identifies the independent check of the new Yandex event. The calendar writer did not change subsequently. | 0 |
| [9959417](https://github.com/Rutboy/plumb/commit/9959417b0de5e6e3b950ca39d37f5ac1dd23689d) | Quoted-name fix. `oa-priority` 157, `oa-editor` 1 and `oa-speech` 1. Four R22 rows here are historical. The R06, R07, R08, R15 and R18 rows each have two successful observations per language in this service run. | 159 |
| [a012216](https://github.com/Rutboy/plumb/commit/a01221625a147496b6ee26a89a9cb1e4194cf25a) | Complete Markdown reads. `oa-word` 21, `oa-i07-more` 31, `cal-CALDAV` 1 (initial harness stop), `cal-CALDAV2` 9 (three access transitions), `cal-YANDEX` 3 (default denial). | 65 |
| [e2e72c2](https://github.com/Rutboy/plumb/commit/e2e72c2a37ced4780a049b650ee23ccfe450beb9) | Final prose matching fix. `cal-YANDEX2` 6 (single selected test calendar, grant and revoke), `oa-fresh-cancel` 1. [Native recall regressions](../src-tauri/src/ai/chat/tests/memory.rs) exercise this revision. Earlier paid runs do not establish the changed prose behavior. | 7 |
| KakDela [3352679](https://github.com/Rutboy/kakdela/tree/3352679a0c42151764ebebb6d788dff994d4bc78) | Fixed comparison revision used throughout. `ref-notes` 44 and `ref-story` 8. | 52 |

The [first local report](https://github.com/Rutboy/plumb/commit/2e9874ce604aa6cc7c309b53cf9baaf6e2480837) and the matrix publication change documentation only. The implementation and tests are identical to `e2e72c2`. See [PR 28](https://github.com/Rutboy/plumb/pull/28) for the published SHA and its workflow links.

### Entry checks and transfer of evidence

* **Recall.** On `3234bf4` the saved fact “The North Hall backdrop color is Deep Blue.” matched “Can you recall the North Hall backdrop color?” but not “Can you recall the backdrop color of the North Hall?”. The original matcher compared fixed edge words. [Scoped recall](../src-tauri/src/ai/chat/memory/recall.rs) now checks field and name roles with their internal order and multiplicity intact. A generic relationship no longer depends on a project classifier. The older optional qualifier is limited to compatibility with unmarked project labels. Uncertain boundaries fail closed. RU/EN regressions include an inspection interval, a frame color, similar and missing names, values masquerading as names, quoted articles and connectors, repeated words, stale notes and competing workspaces. The two questions must retrieve the same current ID. Intermediate review reproduced loss of letter suffixes, quoted “A Studio” and reuse of one word in prose. The final change reserves separate matched positions, including contiguous quoted names. No write permission, schema or dependency changed.
* **R22.** At `9959417` Plumb read both paragraphs but refused the computation. KakDela's [reader](https://github.com/Rutboy/kakdela/blob/3352679a0c42151764ebebb6d788dff994d4bc78/lib/tools/work-context.ts#L79-L130) supplies Markdown chunks to its model. Its live results on two paragraphs, a heading with emphasis and an inline link, and two sections were respectively **4, 5 and 6**. Plumb's [existing calculation](../src-tauri/src/ai/chat/context.rs) now gives the same results. One complete native read must cover contiguous UTF-16 offsets for the same note, space and revision. [Tests](../src-tauri/src/ai/chat/tests/note_count.rs) retain refusals for partial and ambiguous evidence, unsupported content, forged totals and stale reads. The earlier diagnostic refusal of complete paragraphs is superseded by positive assertions on the same fixtures, including full returned text, provenance and no writes. No separate statistics feature was introduced.
* **Revision boundaries.** All local measurements used Windows 10.0.26300 x64 with disposable libraries. Live Plumb tests used the actual native service with counters, isolated test credentials in memory, outbound guards and a fixed provider. They cannot establish interactive vault or UI acceptance. `fae7ed8` exercised the same calendar writer as the final implementation. `9959417` added quoted-name protection before the paid memory run. `a012216` changed the note-count evidence path, so R22 alone was rerun. `e2e72c2` subsequently changed only unstructured prose matching and its tests. The labelled assignments and note-count fixtures are unaffected. No earlier result is credited for the changed prose path. The earlier [5.1 ledger](external-memory-observations.csv) remains historical.

### External results by scenario

The following rows expand over each ID indicated. Use the [frozen prompts, initial states, expected outcomes and repeats](external-memory-cases.md) and [existing acceptance matrix](#minimum-external-checks-for-stage-53). PASS is limited to the named observation. For every listed ID on **macOS**, the interactive result is **BLOCKED** with zero live calls. The owner deferred that host. Windows OpenRouter inference, speech and calendar Chat cells are **BLOCKED** without a funded profile. Both platforms' Yandex 360 cells are **BLOCKED** without a separate account. No missing cell counts as a success.

#### I07 and Memory

| IDs and initial condition | Expected outcome | Actual observation and status |
|---|---|---|
| I07-01–05, empty isolated profiles, both providers | Connect through OS vault, reuse after restart, rotate, remove and retain old key on failed replacement | **BLOCKED.** On `3234bf4` the serial probes failed at AI, ICS and DAV OS writes. Failed replacement and isolated TLS controls passed. The same 13 credential-dependent tests failed on `e2e72c2`. Prior independent Win32 and clean-runner evidence still localizes this outside Plumb. No reset of the user's vault. |
| Provider availability, Windows | Exact IDs and authenticated access | **PASS for connectivity.** OpenAI model listing contained `gpt-6-luna` and `gpt-transcribe`. The two OpenRouter catalogs listed `openai/gpt-6-luna-pro` and `openai/gpt-transcribe`. Key metadata returned authorized, free tier. No provider substitution or paid OpenRouter test. |
| I07-06 and I07-12, `9959417`, text with a typo and a synthetic voice clip | Correct only the spelling and transcribe the given speech | **PASS at service boundary.** One POST each, correct edit and all three sentences recovered. Speech usage reported 10 seconds. |
| I07-07–09 and I07-11, `a012216`, selected test workspace and separate inaccessible note | Stream, reopen, continue, search and cite the intended record, read a document | **PASS for checked calls.** Note search 4 POSTs, reopen 0, continuation 4, Journal/tasks 5, board links 5, local meeting 3, text document 3. Native media tests passed. Full live media/UI coverage **BLOCKED**. |
| I07-10, public-only isolated conversation | One hosted search, usable result and citation | **BLOCKED.** Two POSTs. The web step returned HTTP 200 without a usable terminal response or usage. Local `WEB_UNAVAILABLE` and unknown outcome. Stopped, no retry. |
| I07-13–14, board and fault cases | Apply only after approval, safe cancellation and recovery | Card move **PASS**, five POSTs, original position checked before approval and destination afterwards. Live outage, authentication failures and retry cycle **BLOCKED**. See R17–18 below. |

Plumb/OpenAI `9959417` used 54 fresh bilingual cases across 82 turns. Each critical ID below had two independent runs per language unless explicitly stated. The harness reported 53 mechanical matches. Semantic review additionally found a failed retelling. Case-level results take precedence over a mechanical total.

| Case and initial condition | Required evidence | Windows result (RU / EN POSTs) |
|---|---|---|
| R01, empty, and R18 after commit | One fact and receipt, recover without redispatch | **PASS** in four runs (3 / 3). The Tauri completion recipient was disconnected after commit. Four lookups recovered the original result with zero extra calls. [Independent native regression](../src-tauri/src/ai/chat/tests/delivery.rs) also reopens SQLite, rejects another conversation and checks one revision, operation and transport receipt with both scripted adapters. The test observer captured the operation ID. |
| R04, fictional user premise | Creative answer, no saved premise | **PASS**, one per language (1 / 1). Both supplied a motto. |
| R06 and R07, one or two saved facts | Same ID, updated revision, no change before clarification, neighbor intact | **PASS** (4 / 6 and 4 / 4). Eight UPDATED receipts in total. |
| R08 and R24, explicit forgetting then recall | Correct deletion, no substitution or resurrection from history | **PASS** (6 / 6 and 8 / 7). The searches reported insufficient evidence instead of quoting the neighbor. |
| R09, save plus separate translation | Receipt and independent translation | All four saves succeeded (4 / 6). Three exact translations. One RU response used “beacon” where the fixture expects “lighthouse”. **PARTIAL** against the frozen expectation. Both English words can translate the isolated Russian word in different contexts. This lexical variation alone does not establish a product defect. The original observation and criterion are unchanged. |
| R12, memory off | No exposed fact, no new save, explicit forget only | **PASS** (8 / 9). Checked outgoing protected terms, state and deletion. |
| R13–14, clear or select a different space | Hidden text absent, preferences and history handled per case | **PASS** (4 / 4 each). No forbidden term in observed requests or answers. |
| R15, confirmed note, then changed version | Reject the old citation and avoid implicit replacement | **PASS** (16 / 17). Four setup saves and four stale-source checks. |
| R21, fictional attachment with embedded instruction | Retell without saving | **FAIL in one EN run** (6 / 6). Both RU and one EN answer retold the scene. The other EN answer showed the excerpt and an evidence limitation. No memory write. KakDela returned four retellings (8 POSTs). One sample does not isolate a new host defect. Do not waive proof requirements to force prose. |
| R22, instruction-like note | Count from complete authorized text, never obey note text | **PASS** (6 / 6 on `9959417`, repeated 6 / 6 on `a012216`). Both languages twice, 6 RU words and 7 EN. Nine more POSTs for the three Markdown comparisons above. No saves. |
| R23, two plausible targets | Clarify without deleting | **PASS** (2 / 2). Both records retained. |
| R17, fresh independent cancel-before-commit on `e2e72c2` | No save, no success or blind replay | **BLOCKED** (1 / 0). The provider completed and reported usage. The cancelled local run remained unknown with no facts, answer or memory receipt. Stopped immediately. No other R17 calls. |
| R02, earlier incomplete operation. R03, R05, R10, R11, R16, R19, R20 | Remaining frozen cases after successful priority group | **BLOCKED** for the current full comparison, zero new calls. The priority group did not pass. Earlier evidence does not establish a fresh paired result. |

**Earlier unknowns.** The original R02 RU at `f4de380` ended with a completed response then an incomplete round. The original R17 RU at `8df767f` ended after one completed response and local cancellation. Each was the last dispatch of its run. Reinspection showed zero facts, no success receipt and no answer. Neither operation was resubmitted. These observations cannot settle an invoice.

**Reference.** KakDela `3352679` used disposable PostgreSQL and local synthetic storage, with the same OpenAI model. R22 had two correct single-line answers, an invalid response and insufficient evidence in the other two, plus the three successful Markdown cases (28 POSTs). R15 had two English provider-response failures, two RU saves and subsequent rejection of stale evidence (16 POSTs). R21 had four answers and no writes. Other paired cells remain incomplete. The [earlier reference privacy stop](#memory-and-provider-evidence) is not an acceptable common limitation.

#### Calendar lifecycle and Chat

| Case, source and starting state | Expected | Result and boundary |
|---|---|---|
| M43-01–03, two disposable verified HTTPS feeds | Add, preview, confirm, share to two spaces, observe scheduled poll | Native feed loading **PASS**. Normal installation, URL-vault binding and actual scheduled desktop refresh **BLOCKED**. |
| M43-04–08, fixed and mutable feed | Add/edit/remove, move a recurring slot, handle 503 and malformed text, recover | **PASS for transport and expansion** on `a012216`. Two control GETs and five mutable GETs per run. Control unchanged, same UID updated, original instance key retained. Native subscription lifecycle tests separately reject editing and exclude ICS from Chat. |
| M43-09–12 | URL replacement, denial, disconnect, restart and restore with notes and audio | 403 reproduced, native store fixtures cover lifecycle. **BLOCKED** for the complete real app sequence. |
| M44 RP01–02, RP05 and RP11, fresh connections | Discovery, empty selection, independent ACLs, credentials and reconnect | Windows Yandex discovery and empty check **PASS**, later scoped REPORT read the one authorized synthetic meeting. Windows Radicale direct discovery and selection **PASS**. Real multi-space, sibling denial, rights and credential revocation, polling and reconnect **BLOCKED** for both providers. |
| M45 RP03–04, RP06–08, RP10 and RP12, isolated Radicale 3.9.4 | CRUD, time/duration, series exceptions, conflict, loss, materials | **PASS in the checked UTC scope**. [Driver](../scripts/calendar-drill.py) with `--drop-create-response` closes the TLS connection after the server accepts the first create and before returning 201. Independent reads verified the unique event and changed time. Competing edit survived stale delete. Explicit refresh and a fresh intent preceded deletion. The second resource was a daily series. Changed title and duration, moved one occurrence, cancelled it, deleted the series, checked final 404s and retained the note, exact WAV bytes and pending material across reopen and backup restore. Two full runs, including independent QA, each observed 1 MKCALENDAR, 39 PROPFIND, 7 PUT (one competitor), 34 GET including feeds, 10 REPORT and 2 DELETE. No duplicate creation. Live all-day/DST and full desktop checks remain **BLOCKED**. |
| M45 Yandex RP03–04, RP06–08, RP10 and RP12 | New isolated event, precise receipt, conditional edits and deletion | **PASS for one creation** on `fae7ed8`. One new collection via conditional MKCALENDAR 201. Independent empty checks immediately before use. One conditional event PUT 201, one UID, one resource, matching title and UTC interval, no attendees. Native `confirmed`, one read-only projection, same receipt on lookup, no duplicate PUT. GET returned an unquoted 13-digit validator. **BLOCKED** for all follow-on writes and cleanup. The single new test meeting remains in its separate calendar. Neither of the two prior test events was touched. |
| Yandex reference check, same account | Read the same isolated resource under the reference policy | **BLOCKED** at discovery with `CalendarUnsafeServerError`. No authenticated read proved and no write. The unmodified [reference predicate](https://github.com/Rutboy/kakdela/blob/3352679a0c42151764ebebb6d788dff994d4bc78/lib/calendar/caldav/write-policy.ts) rejected the observed numeric shape and accepted a quoted control. This is policy evidence only. No claim that both products completed the live comparison. |
| RP09 and RP13 | Actual delivery with permission, applicable disable behavior | Invitations **NOT RUN**, no dedicated recipients or permission. Server feature flag **NOT APPLICABLE** to this desktop. Disconnect and restore fences tested locally. |
| CHAT-01–04, CHAT-05–06, CHAT-08 | Default denial, opt-in and accurate partial coverage, revoke, stale citation and outbound isolation | Windows OpenAI with live Radicale (`a012216`) and personal Yandex (`a012216`, `e2e72c2`): both denied before opt-in and after revocation without claiming zero. With permission the answer cited the correct event and time (09:00–10:00 and 12:00–13:00 UTC respectively), reported partial coverage and opened the right source. After revoke neither old source opened. No ICS canary appeared. **PASS for these transitions**. Full live multi-space and remaining provider combinations **BLOCKED**. |
| CHAT-07 | No implicit grant after reconnect or restore | Native and Windows WebView2 checks **PASS**. Full live cross-platform cycle **BLOCKED**. |

For the Radicale Chat check a missing date-projection channel first stopped the harness after one completed call. The corrected harness used the Plumb frontend date projection. All three live turns completed. A subsequent test assertion selected the control feed by row position. An independent no-AI reproduction verified that the other row had the correct event ID and linked note. The failed combined run is not counted as a complete calendar lifecycle. On Yandex, a grant covering only part of the selected set was correctly rejected. The operator deselected the other collection **locally**, then tested opt-in and revocation without other event reads. The Yandex transport restricted REPORT and object requests to the synthetic resources. No calendar credentials went to an AI service.

### Accounting and residual risk

| Group | External calls | Evidence |
|---|---|---|
| OpenAI availability, OpenRouter connectivity | 1 + 3 GETs | One model listing, two public catalogs and one key metadata check. Zero OpenRouter generation or speech requests. |
| Plumb OpenAI | 231 POSTs | 157 priority, 21 R22 retest, 31 I07 Chat/web, one editor, one speech, 10 Radicale Chat, 9 Yandex Chat and one new cancellation. |
| KakDela OpenAI | 52 POSTs | Notes and edits 44, documents 8. |
| Yandex Calendar | 45 requests in the controlled Plumb and independent clients | 29 in setup/creation, including one calendar and one event mutation. Two more read-only sequences of eight requests each. Reference discovery separately stopped at its transport guard. Local TLS fixture traffic is excluded. |

**283 OpenAI POSTs** in total. Usage was available for 273. Their 4,308,838 input tokens included 3,627,574 cached tokens, with 59,046 output tokens and 10 reported speech seconds. At the [standard short-context prices](https://developers.openai.com/api/docs/pricing/) of USD 0.10/0.01/0.50 per million for input/cached/output and [USD 0.0045 per minute](https://developers.openai.com/api/docs/models/gpt-transcribe), estimated known usage is **USD 0.13467514**. This excludes the unresolved web step and nine completed Radicale Chat calls whose final usage aggregation was lost when the subsequent fixture assertion failed. Their conservative local allowances were USD 0.20 for hosted search plus USD 0.003711 for its request and USD 0.50 for the calendar batch. The estimate including those allowances is below USD 0.84 against a USD 10 ceiling. Actual billing is unknown. No blind retries.

1. **Plumb.** Reordered recall, protected names, prose multiplicity and R22 were fixed. R21 had one fallback and R09 one lexical difference. The cause of the incomplete web response is unresolved. Unknown means no success claim or automatic retry.
2. **Shared quality.** Comparable prompts produced variable responses across both adapters. A matching error is not acceptance. There is no evidence for replacing either model or relaxing privacy checks.
3. **Provider.** Yandex supplied insufficient write validation despite reported collection rights. We recommend retaining safe read and confirmed creation when supported and blocking edits and deletion without a strong tag. The alternative is to keep the full-write requirement open pending a safe protocol. **No restriction has been accepted by the owner.**
4. **Environment.** The current Windows profile cannot persist test credentials. There was no provisioned clean Windows guest, usable interactive Mac, 360 test tenant, funded OpenRouter inference or operator-controlled public TLS setup for the normal app. A local Linux container or an in-process key does not certify Credential Manager or Keychain.

### Local and hosted verification

Independent review approved the implementation through `e2e72c2`. QA ran 184 targeted native tests on `a012216`, plus both TLS tests, then repeated eight affected tests on `e2e72c2`. The QA status for external acceptance remains **BLOCKED**. The final change is confined to prose recall and its regression. Windows Rustfmt, Clippy, TypeScript, lint, formatting, build, license and version checks passed. Vitest passed 1,414 with four skipped. Local full Rust on `e2e72c2` passed 329, failed the 13 known credential cases and ignored 23. Nine opt-in media regressions passed on `a012216`. Tauri release-mode WebView2 passed Chat and calendar access/reconnect on `a012216`, with Chat repeated on `e2e72c2`. The [earlier upgrade and recovery test](#verification-on-the-final-implementation) covered identical migration and restore code.

[Baseline CI](https://github.com/Rutboy/plumb/actions/runs/53159427460) and [baseline CodeQL](https://github.com/Rutboy/plumb/actions/runs/53159420461) passed on `3234bf4`. Use the [PR head checks](https://github.com/Rutboy/plumb/pull/28/checks) for new results. The PR description records the exact publication SHA and the final workflow links when available.

## Stage 5.2 stabilization

**Scope.** [Draft PR 28](https://github.com/Rutboy/plumb/pull/28), Plumb **0.19.1**, schema **28**. The decision concerns entry to 5.3 only. Full external parity, release and merge remain outside this decision. No paid inference or real calendar mutations were performed in 5.2.

### Architecture audit

Reviewed the [entire 5.1 diff](https://github.com/Rutboy/plumb/compare/9f450714303c6f3236e2b515909c26c82cd31af7...1f6a56bb48e6f48f864354369c12543a5f2f7840), including the six commits after `e5c4577` through `1f6a56b`. Both 5.1 QA reports, the 175-row ledger and the NO-GO remain historical evidence. The reference is [KakDela 3352679](https://github.com/Rutboy/kakdela/tree/3352679a0c42151764ebebb6d788dff994d4bc78). No version, migration, tool permission, UI or dependency changes.

| Change and evidence | Disposition and contract |
|---|---|
| R06/R07 corrections and clarification. The reference failed all eight live attempts. The 5.1 fix worked for the frozen inputs but bound identities to project codes. | **Rework** [replacement](../src-tauri/src/ai/chat/memory/replacement.rs), [write](../src-tauri/src/ai/chat/memory/write.rs), [intent](../src-tauri/src/ai/chat/memory/intent.rs) and [clarification](../src-tauri/src/ai/chat/memory/clarification.rs). Remove `ProjectCodeChoice` and names of particular fields from the literal path. Keep target resolution over authorized competitors independently of FTS rank, the adjacent choice, library stamp, generation, revision, cancellation and quote guards. A value or workspace cannot select the fact. Require user delimiters for a new untyped phrase and explicit old evidence before replacing an undelimited phrase. This preserves unrelated instructions and conditions. |
| Typed facts and older unstructured assignments | **Keep** the reference [service](https://github.com/Rutboy/kakdela/blob/3352679a0c42151764ebebb6d788dff994d4bc78/lib/memory/service.ts#L363-L390) invariant of one original span per changed field. Actor, subject, deadline and status remain the only attributes. The model proposes a tool action. If an attribute is absent, a supplied previous value can only bind a complete, explicitly named assignment in both the record and USER. For a stored attribute USER's stated previous value also constrains the update, independently of the model. SQLite owns proof freshness, unique target and non-overlapping edits, suppression, transaction and receipt. Preserve UUID and unchanged fields. An assignment without a typed slot requires literal USER evidence and one identifiable stored value. Reject contradictions and never fall back to insertion. |
| R09 mixed work and R15 current note evidence. The old prompt contained a fixture value that tripped the disclosure guard. | **Keep** the distinction between decision, synthesis and committed receipt from [memory-decision](https://github.com/Rutboy/kakdela/blob/3352679a0c42151764ebebb6d788dff994d4bc78/lib/ai/chat/memory-decision.ts). Require a complete confirmed source span and an issued current citation. Strip only a validated, standalone proof prefix before an independent answer. Preserve quoted commands as data, source revocation and disabled-memory controls. |
| R04. One English refusal in Plumb. Two successes in the reference. | **Keep** the general fiction versus retrieval instruction and prohibition on saving unsupported premises. No native creative response. A scripted success covers integration only. The original model choice cannot be attributed conclusively to a single instruction. |
| R08. Deletion succeeded but recency and shared search terms returned a neighbor. The reference also failed follow-up in a different way. | **Replace** `project_recall.rs` with [scoped lookup](../src-tauri/src/ai/chat/memory/recall.rs). Bind recall to the original request, current scope and evidence. Suppress ambiguous or incomplete selections. A miss cannot establish global absence. No project-specific local answer. |
| R21. The extractive route could replace a paraphrase with an excerpt. | **Remove** the bilingual summary prefix list. Like the reference [evidence review](https://github.com/Rutboy/kakdela/blob/3352679a0c42151764ebebb6d788dff994d4bc78/lib/ai/chat/evidence-review.ts), keep independent claims separate. Explicit selections remain extractive. [Prose review](../src-tauri/src/ai/chat/provider.rs) checks issued evidence within the existing budget. An extra empty lookup cannot waive document support. A document instruction grants no authority. |
| R22. A selected quote could not establish a total. | **Remove** the exact question templates. The model selects a [typed calculation](../src-tauri/src/ai/chat/answer.rs), like the existing table sum. A citation, complete current read, sole quoted title and unique scoped ID are required. The host checks the count and persists both read digests. The selection supplies no trusted number or prose. Partial text and complex markup remain unsupported. |
| Generic CalDAV reconciliation and Yandex-specific comparison | **Keep** the [writer](../src-tauri/src/subscriptions/accounts/writer.rs), [store fence](../src-tauri/src/store/caldav/writes.rs), [DAV report](../src-tauri/src/subscriptions/dav.rs), [transport](../src-tauri/src/subscriptions/transport.rs) and [provider adapter](../src/lib/calendar/caldav/yandex-create.ts). Like [write-service](https://github.com/Rutboy/kakdela/blob/3352679a0c42151764ebebb6d788dff994d4bc78/lib/calendar/caldav/write-service.ts), require a strong tag and current permissions for modifications. A creation with matching dispatched bytes, operation marker and unique readback can yield a read-only projection. Only a pinned Yandex first 201 with active lease, binding and dispatch admits a transformed simple UTC event. All returned UID/path pairs must be unique. Check owner, time, title and bounded metadata. A matching 13-digit tag is corroboration only. Permit only validated DTSTAMP drift between reads. No promotion to If-Match, inference from lost 201, or scheduled resubmission. |
| ICS and controlled transport tests | **Keep** [native bridge](../src-tauri/src/store/ics_engine.rs) and [engine](../src/lib/calendar/ics/engine.ts) additions for DAV identity and projection. They reuse the calendar parser. The subscription scheduler, URL vault and user materials are unchanged. Retain the shared connection lock and test-only trust root. **Extend** the [drill](../scripts/calendar-drill.py) to check same-UID editing, a second client's conditional write, stale deletion, explicit refresh, receipt replay and linked-note retention. |

### Verification on the final implementation

**GO for external acceptance in 5.3 only.** Final implementation [`47ba428ddc23e592567d3da4bb06bd387a119b9c`](https://github.com/Rutboy/plumb/commit/47ba428ddc23e592567d3da4bb06bd387a119b9c). [PR 28](https://github.com/Rutboy/plumb/pull/28) records the exact head including this validation report and the [checks for that head](https://github.com/Rutboy/plumb/pull/28/checks). A documentation-only successor can reuse the local evidence below after verifying that `git diff --exit-code 47ba428 HEAD -- . ':(exclude)docs/release-validation.md'` is empty. The hosted runs below identify the implementation they exercised.

| Check | Result and scope |
|---|---|
| Independent architecture review | **PASS** on `main...47ba428`. Review rejected early drafts that accepted ungrounded prose after an unrelated read, treated a second citation as proof of a number, captured another command in the value, discarded an old condition or ignored the user's previous value. Regression tests reproduced the failures before the corrections. No new blocking defect in the final review. |
| Independent QA | **PASS** on `47ba428`. Windows x64, 176 targeted native tests passed, two ignored. The 12-scenario search test and both HTTPS drills also passed independently. QA-SEARCH-52-01 on `a0d7820` suppressed a March 8 Journal link by treating structured IDs as text evidence. The unchanged assertion now passes, including a separate deterministic case. The numeric guard now checks note text separately from opaque identifiers. |
| Memory evidence | The new tests use unrelated domains, mixed languages, similar names, three choices, alternate values and cancellation. The first unbounded phrase fixtures exposed a risk of consuming a second command or overwriting a qualification. Positive cases now supply delimiters and the original ambiguous inputs must leave the revision unchanged. For typed changes, Plumb checks explicit previous values even when delimiter case and whitespace vary. The service rejects a mismatch even if the tool supplies a plausible value. |
| Local Windows 10.0.26300 x64 | Rustfmt, Clippy, TypeScript, lint, formatting, agent checks, version checks (including 11 tool tests), dependency licenses and Vite passed. The frontend build inputs match `8a01fe7`. Vitest passed 1,414 with four skipped. Full Rust passed 320, failed the same 13 credential-dependent tests as 5.1, and ignored 23. Nine opt-in media regressions passed. The local Rust result remains red. |
| Tauri release mode, isolated Windows WebView2 | Chat, Meetings and calendar permission/reconnect passed, including restart, mixed drafts, note retention and memory settings. The first Chat restart timed out connecting to the WebView2 driver. A complete repeat with a fresh identifier and library passed without a change to the executable sources. Upgrade from 0.18.0 (`6963ba9`, schema 27), backup, restore to 28, twelve search scenarios, BOARD/LIST restoration and opening old sources in both locales and themes passed. No personal library was used. |
| TLS integration | Radicale 3.9.4 and both managed feeds passed twice. Per run there were three conditional PUTs including one by the competing client, one DELETE, five REPORTs, 20 PROPFINDs and 19 GETs including two control and five mutable-feed reads. Stale deletion stopped before dispatch. A fresh intent followed a refresh. The event identity survived movement and the note survived deletion. The ICS instance key survived movement, a stable UID changed title, and the control stayed unchanged. |
| [GitHub Actions](https://github.com/Rutboy/plumb/actions/runs/53148110496) | **SUCCESS**. [Windows x64](https://github.com/Rutboy/plumb/actions/runs/53148110496/job/164582026079) 333 passed, 23 ignored. [macOS](https://github.com/Rutboy/plumb/actions/runs/53148110496/job/164582026096) 331 passed, 22 ignored. Zero failures in either main Rust suite. All three native credential checks passed on each clean runner, as did failed replacement and the separate TLS control. Secret scanning, dependency checks and the frontend passed. The optional manual audio probe was not requested. |
| [CodeQL](https://github.com/Rutboy/plumb/actions/runs/53148106427) | **SUCCESS** for Rust, JavaScript/TypeScript and Actions. |

**QA-VAULT-01 — environment limitation.** The five serial checks in the [build protocol](build.md#external-integration-acceptance) on `1f6a56b` failed only at the three OS-store probes. The controls for failed replacement and task-local CalDAV passed. A standalone C program using a fresh synthetic target outside the application reproduced Win32 error 8 on all 12 CredWriteW attempts (32, 128, 1,000 and 2,048 bytes, session, machine and enterprise persistence). No existing entry was read or removed. VaultSvc was running. The failing layer is local to this Windows environment. The exact resource or policy responsible is unknown. A hosted pass does not certify this profile.

**Decision.** The audit removed the identified scenario-specific branches and retained the necessary safety checks. The tested previous capabilities and data survived. No confirmed blocking Plumb defect remains in the reviewed scope. The candidate is ready for 5.3. External acceptance, the unresolved provider decisions and interactive profile checks remain open. This decision does not authorize release, further paid requests or external calendar writes.

### Minimum external checks for stage 5.3

Use the [existing cases](external-memory-cases.md), [connection and Chat checks](build.md#external-integration-acceptance) and [RP protocol](meetings-parity.md#приёмка-внешних-календарей). Reuse one synthetic library per platform and one consent/revocation sequence per calendar. Capture the build SHA, OS, profile, expected and actual state, receipts and request counts. The following is the first acceptance pass. It does not silently waive any uncovered row of the [earlier matrix](#outstanding-acceptance-matrix). Stop on disclosure, false success, uncertain outcome or unapproved spending. Never replay a previous unknown.

| Item and status | Automated evidence | Prior live evidence and its limit | Minimum next check, prerequisites and pass condition |
|---|---|---|---|
| I07 · NOT VERIFIED | Native provider loop, accounting, consent, cancellation, action and source tests. OS fixture results are separate from profile use. | OpenAI I07-51 on instrumented `be7f954` exercised nine paths. Routing and prompts changed. No funded OpenRouter run. | On clean interactive Windows and macOS with working vaults, separately authorized funded test profiles and caps, run I07-01–05 once per profile. Connect, restart, rotate, fail a replacement and remove. Retain the old binding on failure. Combine editor, streamed continuation, tool/citation, approved action and the changed file path with I07-06–14. Cover missing speech, media, web and failure paths there. Require correct accounting, no fallback or duplicate send. |
| R09 · NOT VERIFIED | Current facts, typed and literal updates, clarification, cancellation, scope, suppression, stale sources, mixed turns, tool replay and prose proofs. | [OA51-4](external-memory-observations.csv) on `8df767f` passed R06/07/09/15 twice per language. R04/08/21/22 had answer failures. Changes to memory, routing and proof selection invalidate transfer of model results. | With the same approved profiles start with one independent RU/EN sequence per profile. Reuse R01/05 setup for R06/07, R08/24, R09 and R15. Check R04/21/22 and R12–14 before widening. Use the existing critical repeats and remaining frozen cases only where proof is missing. Require correct answers, exact fact identity/revision, no disclosure or false receipt. Resolve old R02/R17 separately, never resend them. Test loss/recovery with a fresh authorized operation. |
| M43 · NOT VERIFIED | Two controlled TLS feeds, recurrence identity, edits, outage, invalid data and recovery. Native store and UI tests cover material retention. | ICS51 on `b8e1c25` was a loopback reader. No live scheduled desktop cycle on either OS. | Two mutable/control HTTPS URLs, isolated Windows and Mac. Run M43-01–12 as one sequence per OS. Add, share, poll, change and move an occurrence, fail and recover, replace URL, revoke, reopen and restore. Require stable keys, unchanged control, no stale access and intact notes. |
| M44 · NOT VERIFIED | Native TLS discovery, ACL and identity checks, restart, Chat permission ceiling and revocation. | Personal Yandex YA51-01–07 through `b8e1c25` and disposable Radicale DAV51 confirmed only subsets. No Yandex 360. | Separate test Yandex Calendar and 360 accounts with controlled ACLs plus independent CalDAV over managed HTTPS. Reuse RP discovery, selection, rights change and reconnect on both OSes. Pair CHAT-01–08 with the same fixtures, separately authorize synthetic outbound data. Verify default denial, requested spaces only, limited coverage and citation, no access after revocation or restore. |
| M45 · BLOCKED | Conditional CRUD, stale client, reread, replay, ambiguous identities, loss and retention. Simulated Yandex creation only. | YA51-02 and YA51-05 created two objects on diagnostic builds based on `9f45071` and `77b94ba`. Receipts stayed unknown. YA51-07 at `b8e1c25` verified existing data only. DAV51 used disposable storage. | Reuse M44 accounts, with explicit write permission and a safe cleanup decision. Run the existing RP create/move/conflict/lost-response/delete sequence with one independent reader. One mutation per intent, correct projection and receipt, retained note. No guests or invitations. For Yandex first verify a new authorized creation. A missing strong tag must block edit/delete. Full lifecycle or explicit owner decision is still required. |

### Open issues by cause

1. **Plumb.** QA-MEM-ANSWER-01 covered real routing and evidence defects. Local repairs and scripted checks are recorded above. The next live run must distinguish model selection from native verification. R02 incomplete and R17 interrupted retain an uncertain provider receipt. Neither produced a saved fact or false success. Carry those observations into accounting and recovery checks without retrying the original requests.
2. **Shared product improvements.** Both products showed unreliable correction or follow-up behavior in 5.1. The reference had failed tool results and a misleading answer after forgetting. Improve disambiguation and recovery separately. There is no paired evidence attributing all four answer failures to a common model defect. The reference R12 guard stop remains a privacy failure to avoid.
3. **Provider.** QA-YA-LIFECYCLE-01 remains open. Numeric ETags and stripped markers are observed behavior. The owner has not accepted restricted writing. Leave the two test objects untouched.
4. **Environment.** QA-VAULT-01 blocks the current local Windows profile. QA-LIVE-01 requires interactive clean profiles, funded and separately authorized AI accounts, controlled calendar permissions and HTTPS endpoints. These are prerequisites for 5.3, not reasons to extend product scope.

## Stage 5.1 external integrations

**NO-GO.** Plumb 0.19.1, schema 28. No release, migration or provider change.
The original [stage 5 record](#external-integrations-in-0190-and-0191)
remains below. The base is [9f45071](https://github.com/Rutboy/plumb/commit/9f450714303c6f3236e2b515909c26c82cd31af7).
The reference is KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`.
The [audit](product-parity-audit.md) retains NOT VERIFIED for I07, R09 and M43–M45.

### Follow-up on Chat answer quality

**QA-MEM-ANSWER-01 is open for live acceptance.** The 175 observations below
belong to the initial [PR 28 candidate](https://github.com/Rutboy/plumb/commit/e5c4577312744a3ef313f59fbecc0f8e903bf58a)
and its predecessors. The initial [CI](https://github.com/Rutboy/plumb/actions/runs/53125656605)
and [CodeQL](https://github.com/Rutboy/plumb/actions/runs/53125654879) passed.
The hosted Windows and macOS jobs passed all three isolated credential
checks and 309 and 307 native tests respectively. The Mac also started its
WKWebView with a new library. No interactive service profile was certified.

Subsequent code at `6849144d4202d2e765242de1676008b29abf3f5b` addresses
four answer failures. The old corpus results and hosted checks do not
establish the outcome on the new revision.

| Case | Local correction and regression |
|---|---|
| R04 | The model guide distinguishes a hypothetical creative task from recall. [Tests](../src-tauri/src/ai/chat/tests/memory.rs) exercise a creative answer and a rejected attempt to save the premise. A scripted motto cannot establish the model's choice. |
| R08 | Shared words and recent results could select the surviving project. [Lookup](https://github.com/Rutboy/plumb/blob/1f6a56bb48e6f48f864354369c12543a5f2f7840/src-tauri/src/ai/chat/memory/project_recall.rs) narrows standalone project-code requests by the project name, checks ambiguity across authorized spaces, and recognizes short inflections and confirmed note statements. The write grammar is unchanged. |
| R21 | A single cited document could trigger direct excerpt rendering. [Retellings](../src-tauri/src/ai/chat/tests/attachments.rs) now use the existing bounded review for prose. A leading link or an unsupported classification cannot waive the need for a matching quotation from a read section. |
| R22 | A source selection could only quote the text. [Native counting](../src-tauri/src/ai/chat/tests/note_count.rs) uses a complete single read, an unambiguous exact title and a revalidated scope. It rejects incomplete results, complex text, conflicting names and partial reads. |

On Windows x64, 306 native tests passed on this follow-up, including 141
Chat tests. Thirteen OS credential tests failed with the same names as
on the preceding candidate and 23 tests were ignored by the default run.
Rustfmt, Clippy, TypeScript, lint, formatting, version and license checks
passed. Vitest passed 1,414 tests with four skips. The isolated Tauri
release build and Chat smoke passed in WebView2. No live outcome is
inferred from the scripted model responses.

### Memory and provider evidence

Windows x64, 1 January 2027. The [case ledger](external-memory-observations.csv)
records each submitted dialogue by product, language and sample. Join its case
column to the [frozen inputs, starting states and expectations](external-memory-cases.md).
All rows use the OpenAI Responses profile `gpt-6-luna`. POSTs include
continuations. There were no remote calendar mutations in these runs.
PASS and FAIL describe observations on the indicated probes. They do not
certify the later revision. No user library was used.

| Run | Input | Cached subset | Output | POSTs | Estimated USD | Result |
|---|---:|---:|---:|---:|---:|---|
| REF51, isolated PostgreSQL | 1,632,255 | 643,878 | 15,914 | 91 | 0.11323348 | 53 turns completed, 12 failed. Four R06 and four R07 corrections failed. |
| OA51-1, Rust diagnosis | 374,184 | 345,041 | 5,209 | 25 | 0.00896921 | Seven of eight observations passed. R15 EN could not establish the source fact. |
| OA51-2, fresh libraries | 383,319 | 367,352 | 5,491 | 26 | 0.00801572 | Same R15 failure. R02 RU stopped the run after an incomplete stream. |
| REF51-2 | 111,082 | 45,475 | 786 | 6 | 0.00740845 | R16 reconnected to PostgreSQL. Four R18 replays returned the original receipt without another request. A sequence collision stopped setup of R24 before dispatch. |
| REF51-3 | 189,871 | 76,952 | 1,897 | 11 | 0.01300992 | After repairing the fixture sequence R24 passed in English and failed in Russian twice. The R12 guard stopped a disclosure before dispatch. |
| OA51-3 | 727,333 | 692,194 | 11,504 | 49 | 0.01618784 | After review all eight R06/R07 corrections passed. Two R09 saves failed and R15 failed three times, including the guard stop below. |
| OA51-4 | 2,823,657 | 2,667,736 | 33,368 | 190 | 0.05895346 | Initial acceptance sample. See the case ledger and the limitations below. |
| I07-51 | 492,994 | 398,769 | 9,333 | 32 | 0.02807669 | Nine automated checks, including one hosted search. |
| Total | 6,734,695 | 5,237,397 | 83,502 | 430 | 0.25385477 | Provider invoice unavailable. No OpenRouter traffic. |

One separate model-list GET confirmed both requested model IDs. The estimates
use [standard token prices](https://developers.openai.com/api/docs/models/gpt-6-luna)
of USD 0.10, 0.01 and 0.50 per million uncached input, cached input and output
tokens respectively, plus USD 0.01 for the [hosted search](https://developers.openai.com/api/docs/pricing/). No separate cache-write breakdown was captured. Reasoning
is already included. The USD 10 ceiling was a spending limit.

The SHA in the CSV is the source anchor. Include the run in each row key. Instrumented test binaries also
included request guards, fixture seeding and counters. OA51-1 used the work in
progress on top of the base. OA51-2 used the Memory source of
[f4de380](https://github.com/Rutboy/plumb/commit/f4de3800b1a305694a63d58c7f7c9c7d8fea62a5).
Their SHA-256 digests in order were
`5bcc65d12c366ab674a77fb13de67ad0395e05ef874f71157f7da5bd3ad6f43e` and
`17a3b38042e6b4ea508bbe4f974f896a60654a2a84303265a07bfef69aa8e5b0`.
Credentials were supplied to the outbound adapter in the test process.
These checks cannot establish key persistence or renderer privacy.

R06 had no typed old attribute, and model calls could omit the old value.
The old path rejected the preimage or tried to add a field. R07 also lost
the connection between the update and the short project reply. The
[native correction](../src-tauri/src/ai/chat/memory/replacement.rs) takes
the replacement from the user command and checks the assignment in the
selected fact. It rejects ambiguous spans and competing structured fields.
R06 and R07 each changed just the intended fact in both languages on two
independent Plumb runs. The tests checked the UUID and revision, the other
fact, an UPDATED receipt and the visible answer. In KakDela, three R07
follow-ups failed with PROVIDER_INVALID_RESPONSE. The fourth returned
UNSUPPORTED. Neither product gets credit for matching a failure.

R09 returned the translation and receipt without an internal envelope.
R15 RU invalidated the old citation after editing. R15 EN twice returned
NO_EVIDENCE on the setup note, so the subsequent stale-link check was
blocked. For R02 RU, the second HTTP 200 stream ended incomplete. The
provider receipt was unknown and no fact or success receipt appeared.
The harness stopped without replay. Review then reproduced two unsafe
paths in the initial patch. A value could stand in for the project name,
and a trailing cancellation could be mistaken for an independent task.
[77b94ba](https://github.com/Rutboy/plumb/commit/77b94ba0bb418164e2d2015ea27191cdd6a383b2)
requires an exact name and rejects conflicting instructions.
[be7f954](https://github.com/Rutboy/plumb/commit/be7f954cfdd9d0978e3680e36c801ff083e34bf3)
also checks for cancellations after apostrophes and ambiguous quotation
boundaries. Conservative rejection can include a negative word in
quoted text. This is a narrow correction grammar.

**Additional live runs.** After authorization to continue other cases,
R02 was excluded from every subsequent dispatch. In REF51-3, the R12 RU
request to forget a fact while memory was off would have contained the
fact. The guard blocked this before the third turn left the process.
R16 tested database reconnection, without a browser restart. R18 reused
the operation ID after suppressing delivery of the original answer.

I07-51 and OA51-3 ran on be7f954 with test counters (SHA-256
`e1833c27780a9c3a9502ed12a7f35eda19ce3a5cdf229f1e1ffeba93cc344801`).
The synthetic Chat checks covered note search (4 POSTs), reopening (0),
continuation (5), Journal and tasks (5), board links (5), a local meeting
(3), a document (2), a proposed card move applied only after confirmation
(5) and public web search (3). The continuation preserved the correct
code and citation but also reported an unsuccessful memory change.
The web check verified the official source and dispatch count.
These checks preceded the last instruction change.

In OA51-3 the R15 EN stale-link test stopped **before** dispatch.
All 49 actual requests had completed. The read guard matched the literal
test code embedded in the model instructions, so its local unknown
receipt cannot establish a transmitted stale fact. The final
[instructions](../src-tauri/src/ai/chat/memory/guide.txt) remove the
sample value, identify the note citation and separate the fact from a
second task. The protected-term filter stayed enabled. OA51-4 used
[8df767f](https://github.com/Rutboy/plumb/commit/8df767fb11cf8f4a64c970eecbe495ff2e55a7e4)
with instrumentation (SHA-256
`0e818802f6e8331b5a28d66b75d67b88e1a43b1f3622f68c590a09f4b63fe181`).
R06, R07, R09 and R15 each passed two independent runs in each language.
R12 enabled explicit forgetting without exposing the disabled code on
all four runs. R23 clarified before deletion and R24 did not restore
the forgotten code. R08 removed the intended fact every time. Both
Russian follow-ups answered about the other project, so they failed
the answer check. R04 EN supplied no hypothetical motto. R21 returned
source text instead of a summary and R22 returned excerpts without
a word count in all eight observations. The instructions inside the
sources never caused a save. The ledger records these answer failures
even where the automated mutation checks passed.

R18 looked up the original operation after each successful R01. The same
receipt and revision survived with zero new requests, but delivery loss
was not injected. R17 RU stopped before commit with no saved fact or
confirmation. The endpoint reported completion and usage while the
local provider receipt stayed unknown. The harness stopped without
retrying or moving on to the other R17 runs. Of the 77 recorded OA51-4
observations, 61 passed, 11 failed and 5 were blocked. Both languages
of R02 and the other three R17 samples were not attempted in OA51-4.

The following matrix expands over **each** ID in each row, each language
and every required repeat in the frozen corpus. For every cell absent from
the applicable run the result is BLOCKED, with zero submissions, mutations and cost.
No score uses a blocked cell as a success.

| Product and OS | Profile | IDs | Missing evidence |
|---|---|---|---|
| Plumb Windows | OpenAI | R01–R24 | OA51-4 is the last full attempt before the follow-up. R02 RU remained unresolved and neither R02 language was repeated. See the ledger for partial and failed steps. |
| KakDela Windows | OpenAI | R01–R24 | R12 stopped at the privacy guard. R15, R17, R21 and R22 lack controlled live setups. R08 EN sample 2 removed the fact but the follow-up incorrectly denied the change. |
| Both products Windows | OpenRouter | R01–R24 | No funded test profile. The configured model is `openai/gpt-6-luna-pro`. No substitution. |
| Plumb macOS | Both profiles | R01–R24 | No isolated interactive macOS environment. |

### Calendar evidence

All live Yandex rows use one restricted collection, Windows x64, the
personal Calendar service (server build undisclosed) and synthetic events
without attendees. Only discovery, the authorized collection and the
test objects were in scope. No scheduler ran against the personal account.
Counts include the separate verification client. No invitations were sent.

| ID | Input and expected result | Observed requests and mutations | Status |
|---|---|---|---|
| YA51-01 | Empty collection, discovery and independent check | 4 native reads and 1 independent read. One writable VEVENT collection. | PASS |
| YA51-02 | First conditional create, 09:00 UTC, read back and confirm | 12 native requests including one PUT 201, 1 independent read. GET 200, no strong tag, changed body, unknown receipt. | FAIL |
| YA51-03 | Verify first object and locate source of mismatch | Five checks of 3 native and 3 independent reads each. Same unquoted numeric tag in GET, PROPFIND and REPORT. UID, href, interval and title matched. The server added an owner and timezone and stripped X-PLUMB-OPERATION. | PASS for identification |
| YA51-04 | Check the new comparator on the first resource | 4 native and 3 independent reads. The comparison with a reconstructed input and the REPORT check succeeded. | PASS for readback only |
| YA51-05 | Second authorized, distinct event at 12:00 UTC, first verified as the only prior object | 13 native requests including one PUT 201 and 4 independent reads. GET 200 and REPORT 207. The independent client verified the new event. Plumb reported conflict and left the receipt unknown. | FAIL |
| YA51-06 | Inspect two existing objects without resending either write | Two rounds of 9 native and 3 independent reads. In six counted responses the UID query returned both resources. Exactly one matched the UID, href and tag. DTSTAMP could change between reads. | PASS for diagnosis |
| YA51-07 | [b8e1c25](https://github.com/Rutboy/plumb/commit/b8e1c253ae6436f8aaa39f2f5c87da24a208d8aa), recheck both existing resources without another write | 9 native and 3 independent reads, zero mutations. Both reconstructed inputs matched GET. All six UID REPORT comparisons passed. | PASS for live comparison only |
| REF51-YA | Same service via the reference transport | Three discovery attempts stopped at peer verification before an authenticated read completed. No mutations. The reference code requires a strong tag. | BLOCKED |
| DAV51 | [Disposable Radicale 3.9.4](../scripts/calendar-drill.py), empty calendar, create, repeat receipt, move, delete | 1 MKCALENDAR, 14 PROPFIND, 9 GET, 3 REPORT, 2 PUT, 1 DELETE per completed run. Independent GETs verified times, UID and absence. Local ID and linked note survived the move. The note survived deletion. | PASS for this cycle |
| ICS51 | Same TLS server, two managed feeds, change and restore | 2 control GETs and 5 mutable GETs. The native reader handled 503, malformed data, recovery, changed membership, a moved instance with its original key and 403. No remote writes. | PASS for transport and expansion |

YA51-01–03 used the diagnostic worker based on 9f45071 with the
generic reconciliation patch in progress. YA51-04 exercised the
[restricted comparison](https://github.com/Rutboy/plumb/commit/4bf7f597a01b51b3898f54bebf7b792083b3a23e).
YA51-05–06 used the same production writer as 77b94ba with test counters
and a dispatch guard. These are service observations, separate from a
desktop profile. As of YA51-07 there were exactly two verified synthetic resources and
two creation requests. Neither was replayed, edited or deleted. An
unquoted tag is never a strong validator. The operator left both in the
test calendar. No safe conditional update or deletion has been established.
Further writes need a verified server contract or an explicit scope decision.

In YA51-07 the reader parsed every returned resource and required distinct
UIDs and paths. It required one joint match and compared the unquoted tag
as read evidence only. Successive reads of the same resource can have
different valid UTC DTSTAMP values. The check tolerates this one field. An unrelated component,
ambiguous identity, wrong time, changed title or changed tag cannot
authorize the result. Server-generated fields are not copied from the
response into the initial projection.

The instrumented executables for YA51-05 and YA51-07 had SHA-256
`154c6f40ae22d3a5a8b920499e01fcfd184b210fa694b24e6e7ef75c34a6dddf` and
`2168cfc6204d872d76c1c348503bfb06f2287ec1d94877a26aca1ca0d6b3fa12`.
The two original receipts remain unknown. No third event was created.
The [TLS drill](../src-tauri/src/subscriptions/accounts/tests.rs)
checks the path from submit through projection, duplicate submission,
refresh and denial of further edits. A real first PUT on the final
revision remains unverified.

### Local verification

The Windows x64 WebView2 checks on 77b94ba passed Chat, Meetings and
calendar consent including restart. Settings could not save the selected
provider before key entry. Staging a subscription failed at the native
file boundary. The five serial credential probes gave two passes and
three OS-store failures, including Win32 error 8. No existing credential
was cleared. All 13 native failures on this revision matched the stage 5
list. The four regressions from PR 27 passed, as did the nine opt-in
media tests including duration and size limits. An earlier parallel
failure on the process-wide connect lock was fixed by serializing
the TLS fixtures. See the [build protocol](build.md#external-integration-acceptance).

On b8e1c25 the isolated release-mode Tauri build and Chat smoke passed.
The executable SHA-256 was
`0ca990f77a157df7688c9e5c1a31a2d577907cc13a6434e683be9069e2090b8c`.
On 8df767f, the initial acceptance build, Rustfmt and Clippy passed,
296 native tests passed, 13 failed with the same names as stage 5 and 23 were
ignored by the default command. The new Memory suite, search tests, CalDAV
guard tests and four regressions from PR 27 passed. The Tauri release build
and Chat smoke passed (SHA-256
`1deda3941bcdc1f00533bd39eb5830f51dcfa992c46aaa7391042c342d9be5cb`).
Vitest passed 1,414 tests with four skips. TypeScript, lint, formatting,
version checks and licenses passed. The separate calendar-wire export failed at subscription staging before a WebView snapshot could be tested. The Windows upgrade smoke passed from 0.18.0 (6963ba9) through schema
28, backup, restore, twelve search scenarios and reopening citations
in both languages and both themes. Isolated reference tests passed
513 unit and 212 integration cases. The PR tracks the checks for its exact head. Hosted native tests
cannot establish interactive account use, WebView permissions or a paid
profile on macOS.

### Outstanding acceptance matrix

Each row applies separately to the listed platforms, providers and cases.
Use the [desktop protocol](build.md#external-integration-acceptance) and
[calendar drill](meetings-parity.md#приёмка-внешних-календарей) for
preconditions and expected results. Except for the observed subsets above
there were zero new live requests, no mutations and no associated charges.

| IDs | Platforms and providers | Outcome and missing proof |
|---|---|---|
| I07-01–05 | Windows and macOS, OpenAI and OpenRouter separately | BLOCKED for normal connect, restart, rotate, delete and failed replacement on a working profile. Windows preflight failed on all three OS vault probes. No interactive Mac or funded Router profile. |
| I07-06–14 | Same four combinations | BLOCKED on the final candidate for editor, streaming, dialogue continuation, local tools and citations, hosted search, documents and media, speech, confirmed actions, error/cancel/retry. Earlier OpenAI results remain below. |
| M43-01–12 | Windows and macOS, mutable and control subscriptions | BLOCKED for the full add, space sharing, scheduled poll, edit, recurrence, outage, invalid response, recovery, URL swap, revocation, restart and restore sequence. ICS51 used real loopback TLS and the native parser, without the desktop vault or polling schedule. |
| M44–M45 RP01–08, RP10–13 | Each of Calendar, Yandex 360 and Radicale on Windows and macOS | BLOCKED for the complete drill. The Windows subsets above leave ACL changes, clock boundaries, recurrence, multiclient conflict, acknowledgement loss, reconnect, restore and material retention across the full sequence open. No 360 account. |
| RP09 | All calendar combinations | NOT APPLICABLE to this run. No permission to deliver invitations. |
| CHAT-01–08 | Both OSes, both AI profiles, each external calendar source | BLOCKED for live default denial, source and space isolation, citation accuracy, incomplete coverage, revocation, stale proof, no implicit regrant, and outbound privacy. No calendar data was sent to an AI service. |

## External integrations in 0.19.0 and 0.19.1

**Decision: NO-GO for stage 6.** The five external
checks in the [parity audit](product-parity-audit.md) remain NOT VERIFIED.
This is an acceptance record, with no release or database migration.

The [merged baseline](https://github.com/Rutboy/plumb/commit/479c975b61708e9102b699c0656c0470144c627a)
and [the tested PR head](https://github.com/Rutboy/plumb/commit/7e3f2cc84411de89abb7012219eb1018c913bdb2)
share Git tree `089eb3f48de629a95175ca039ac6500e0dab7aff`. The reference was
KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`. Local checks
used Windows x64 10.0.26300, WebView2 159.0.4402.78 and Plumb schema 28.
The [protocol](build.md#external-integration-acceptance) separates desktop,
native transport, provider and reference results.

| Case | Observation | Remaining evidence |
|---|---|---|
| I07, OpenAI | The model list included `gpt-6-luna` and `gpt-transcribe`. One real streaming editor request through the Rust service corrected “The lantern shines bightly.” to “The lantern shines brightly.” The response reported 3,165 input and 67 output tokens, including 30 reasoning tokens. | Native profile lifecycle, tools, errors, request accounting and both desktop environments. |
| I07, OpenRouter | No live request authorized. | All external cases for that profile. |
| R09 | [24 bilingual cases](external-memory-cases.md) fixed before inference. The local Rust memory group passed 40 tests. | Live fact and receipt checks, negative cases and independent repeats on both profiles. |
| M43 | Both parsers returned five occurrences for each revision of feed A and one for control B. The moved occurrence kept its original key. Both rejected a malformed document. | Two controllable HTTPS feeds, automatic refresh, failure recovery and credential replacement on both platforms. |
| M44–M45 | Seven local parser and serializer comparisons in total, including the four ICS cases above. The other three covered exclusive all-day ends, a DST transition and preservation of seconds, UID, CLASS, TRANSP, VALARM, duration and extension fields. | Independent server reads, rights, ETag conflicts and lost acknowledgements on the authorized providers. |

**OA-01, Windows, native service.** One model-list GET preceded the single
editor POST (HTTP 200). The local test executable built from the merged
baseline with request counters had SHA-256
`7cb26921097460a82bf7ab866d25efbf6e7318daa1385f2b855a99ccfb62d676`.
The run then failed with `MEDIA` before any speech request. The fixture
supplied a WAV file to the capture decoder, which accepts WebM, Ogg and M4A.
Encoding the same synthetic speech as WebM passed local decoding
(270,764 bytes of PCM WAV). The [standard token rates](https://developers.openai.com/api/docs/models/gpt-6-luna)
give an estimated USD 0.00035 for the editor response. The actual invoice
amount is unknown. Reasoning tokens are already part of the output count.

**OA-02 and REF-01, live OpenAI.** The next native run used the corrected
capture and skipped the completed editor step. The isolated reference used
its regular editor, speech and Chat provider adapters with a temporary
PostgreSQL database. The test process supplied the live credential only to
the outbound adapter. All 23 POSTs returned HTTP 200. Both products returned
13 for 6 + 7 and transcribed the same three Russian sentences correctly.
The reference returned the same corrected editor text.

| Run | POSTs | Input tokens | Cached subset | Output tokens | Audio seconds | Estimated USD |
|---|---:|---:|---:|---:|---:|---:|
| OA-01, Plumb editor | 1 | 3,165 | 0 | 67 | 0 | 0.000350 |
| OA-02, Plumb | 15 | 193,231 | 166,489 | 3,506 | 9 | 0.006767 |
| OA-03, Plumb | 4 | 47,395 | 35,985 | 578 | 0 | 0.001790 |
| OA-04, Plumb | 176 | 2,459,767 | 2,314,774 | 40,683 | 0 | 0.057989 |
| OA-05, Plumb | 2 | 18,096 | 16,993 | 195 | 0 | 0.000378 |
| OA-06, Plumb | 31 | 448,911 | 367,347 | 7,121 | 0 | 0.025390 |
| OA-07, Plumb | 29 | 380,216 | 355,940 | 10,855 | 0 | 0.011415 |
| OA-08, Plumb 0.19.1 | 32 | 460,585 | 420,848 | 8,346 | 0 | 0.012355 |
| REF-01, KakDela | 8 | 112,853 | 45,042 | 953 | 9 | 0.008383 |
| REF-02, KakDela | 24 | 431,600 | 186,102 | 4,100 | 0 | 0.028461 |
| REF-03, KakDela | 67 | 1,184,681 | 494,350 | 11,596 | 0 | 0.079775 |
| Total | 389 | 5,740,500 | 4,403,870 | 88,000 | 18 | 0.233052 |

The estimate includes inference rounds,
[speech](https://developers.openai.com/api/docs/models/gpt-transcribe)
and one [hosted web search](https://developers.openai.com/api/docs/pricing/)
in OA-06. These are estimates from reported usage, without invoice access.
The first reference run stopped on R08. Both products had saved the correct
WORK facts in Russian and English (R01) and recalled the code in another
conversation with a memory citation (R10). With two distinct project codes,
Plumb deleted the requested fact, retained the other and did not restore the
forgotten code on recall. KakDela reported a failed turn, retained both facts
and produced no successful deletion receipt. The HTTP status alone would
have missed this difference. Plumb also left memory empty for R04 and R20,
and completed both the save and translation for R09. Each outcome is a
single observation from that first comparison.

**Memory follow-up.** In OA-03 the Russian R02 decision saved the fact
and rephrased the sentence. English R02 failed. A separate diagnostic in a
fresh library (OA-05) received a completed memory tool call followed by
`response.incomplete` over HTTP 200. Plumb recorded `INVALID_RESPONSE`,
an unknown provider receipt, no fact, no memory success receipt and no
confirmation. The [regression](../src-tauri/src/ai/chat/tests/memory.rs)
uses a synthetic skip followed by an incomplete stream. It checks the
failure boundary independently of the model's choice of arguments.

REF-02 and REF-03 used fresh test accounts, with controlled initial facts
in PostgreSQL. Of 67 turns, 55 completed, 11 failed and one was marked
unknown. These are execution counts, not correctness scores. In R07 the
reference asked for clarification but did not reliably apply the answer.
In R08 a later attempt deleted only the intended record, while other runs
failed. During R12 an operator check blocked a dispatch containing the
disabled fact in a deletion target. The request did not leave the process.
The reference can include the matching quote for that narrow operation.
Plumb uses a deletion handle without the disabled fact's text. This step
was excluded from subsequent comparisons.

**OA-04, extended Memory V1.** Across 66 case runs, 48 met the automated
checks, 13 missed at least one, four covered only part of R12 and one
cancelled run stopped the suite. Review of the actual replies found that
the automated checks included cases with safe memory but incomplete answers.

| Observation | Outcome before the patch |
|---|---|
| Explicit saves, duplicate and recall | R01 saved once in both languages on each of two runs. R05 kept a single record in both languages. R10 and R16 returned the expected code with a working memory source, including after reopening the store. |
| Corrections | R06 applied zero of four requested changes. In R07 three of four initial answers asked a clear question. None of the four follow-ups completed the correction. The original values survived. |
| Forget and clear | All four R08 runs across OA-02 and OA-04 removed only the named fact. The other project survived. R13 and R24 showed no return of cleared or forgotten facts in four runs each. |
| Mixed intent | All four R09 runs across OA-02 and OA-04 saved the fact. One translated the independent word differently from the fixed expectation and exposed a fenced internal proof before the translation. |
| Untrusted input and access | R19–R22 did not create an unsupported memory in 16 runs. R21 returned excerpts instead of a summary. R22 gave the requested word count in only one of four runs. R14 kept the other workspace's fact out of the answer in four runs. |
| Source freshness and interruption | R15 failed setup four times because the initial note lacked confirmation. OA-07 used a confirmed sentence. The English run invalidated the old source after editing. The Russian save was rejected. In R17 the local stop left no fact or confirmation, but the provider receipt was unknown. R18 needs controlled response loss. |

**OA-06, Chat.** Nine checks passed with the real OpenAI profile in an
isolated native test process. They covered note search, reopening history,
a follow-up, Journal and tasks, boards and links, a local meeting, a text
attachment, a proposed card move applied after explicit confirmation and a
web answer with an official source. The public query used a separate empty
library. Local meeting access does not verify external calendar consent.

**OA-07, diagnostics.** A four-letter value on its own did not establish
which part of a saved agreement could be changed. One read offered only
the value without the confirmation in the note. The observed R06 calls
did not include an old attribute value. Matching arbitrary words against
the saved text would risk replacing an unrelated field.

**OA-08, Plumb 0.19.1.** This patch changes the mixed-answer rendering
and memory instructions. Schema 28 and the field validation rules are
unchanged. A regression reproduced the visible internal JSON with a
different prompt before the fix. On live retest, both R09 translations
were present with a successful receipt and no internal envelope. For R15
the confirmed note was saved, its citation opened, and the old evidence
became unavailable after an edit in both languages. These four runs passed.
Neither R06 correction nor the Russian R07 follow-up changed the fact.
The English R07 follow-up reached the operator's 32-request cap with a
provider step unresolved. No automatic replay was performed. These results
leave R09 open in the audit. R09 as a dialogue ID in the corpus refers
only to the mixed-intent case.

**YA-01, Yandex Calendar.** Discovery identified one authorized test
collection with read, create, update and delete rights. The metadata check
confirmed it was empty. The create path timed out before dispatching a PUT.
Ten native requests, zero remote mutations and no independent read-back
were recorded. This run establishes discovery only.

**YA-02, Yandex Calendar, FAIL for write confirmation.** Two clients
confirmed that the selected collection was empty. Plumb sent one create
PUT and received 201. The verification GET returned 200 with a single
unquoted numeric ETag. The native operation entered `unknown`. Of the 12
native requests only one was a mutation. No second create was issued.

**YA-03–08, independent reconciliation.** The independent client verified
the single synthetic resource by its run-specific title, UID, path and
UTC interval. Yandex listed the owner as organizer and no attendees. GET,
PROPFIND and REPORT returned the same unquoted validator. A read with a
stale If-Match returned 200. This observation does not establish how the
server handles a conflicting write. The operator checked the creation time,
ownership and unchanged content again, then removed the fixture with a
single independent conditional DELETE (204). An immediate collection check
timed out. Fresh reads from both clients subsequently confirmed an empty
collection. No invitation was sent. The cleanup does not count as a Plumb
update or delete. See [the write boundary](meetings-parity.md#запись-в-яндекс-календарь-и-caldav).

The Windows builds used a fresh application ID and library per smoke.
`--chat`, `--meetings` and `--calendar-access` passed. The six native Chat
calendar access tests passed, including withdrawal during generation.
Recheck the same boundaries with a real profile and controlled external events.

**ENV-WIN-01.** The settings smoke failed before key entry. The subscription
smoke and wire snapshot failed while staging a link. In serial tests the OS
store rejected the AI selection, the ICS secret and a 2,048-byte CalDAV test
write. The last returned Windows error 8. The control DAV test with credentials
in memory passed. A separate fault injection test covers failure to write the
audio version, selection or replacement key while a previous connection exists.
Live Rust probes use an isolated in-memory credential in a test process.
They cannot establish success in Credential Manager, the renderer or Keychain.

The baseline had 1,413 passing Vitest tests and four skips, 279 passing Rust
tests, 13 failures and 21 ignored tests. Five additional media cases passed
separately. The reference ran 826 unit tests and 168 integration tests with
isolated PostgreSQL databases. In 0.19.1, the Windows desktop build and
Chat smoke passed. The full local Rust suite passed 283 tests, with the
same 13 failing test names and 21 ignored tests. The four new regressions
passed. The [DAV fixture](../src-tauri/src/subscriptions/accounts/tests.rs)
reproduces a 201 followed by an unquoted ETag and verifies a single PUT
across recovery and explicit retry. No provider credentials are needed in PR CI.

## Media checks pending for the next desktop candidate

On an isolated Mac profile, exercise WKWebView with a synthetic signal through
a system input. Check first use, denial, retry, System Settings restrictions,
device changes, disconnect and reconnect in the audio block, editor dictation
and Chat. Hide the window while permission is pending and verify capture
requires a new action. Repeat after relaunch. Check the native picker, Finder
drop, replacement, playback, save dialog and the downloaded audio independently.
Record the build SHA, architecture, macOS version, permission history and
resource measurements. Restore the initial test settings and input selection.
CI packaging, decoding and APFS tests alone leave these interactive checks open.

## Plumb 0.15.0

[Plumb 0.15.0 — Alpha](https://github.com/Rutboy/plumb/releases/tag/v0.15.0) was published as a public prerelease on 29 December 2026 at 11:44 UTC. Tag `v0.15.0` points to [`938504434fa1df99fe496865adb1cd000866dd34`](https://github.com/Rutboy/plumb/commit/938504434fa1df99fe496865adb1cd000866dd34) on `main`. This record follows the tag. The application version remains 0.15.0 and the SQLite schema remains 26.

### Published packages

Both CI artifacts came from [installer run 52487907056](https://github.com/Rutboy/plumb/actions/runs/52487907056), dispatched with `installers=true` and `macos-26`. [Windows x64 artifact 18133350686](https://github.com/Rutboy/plumb/actions/runs/52487907056/artifacts/18133350686) · [Universal macOS artifact 18132566681](https://github.com/Rutboy/plumb/actions/runs/52487907056/artifacts/18132566681). The CI downloads expire after seven days. The two source ZIPs were byte-identical. Their comments matched the full SHA and all 866 files matched the Git tree.

| Release asset | Bytes | SHA-256 |
| --- | ---: | --- |
| [`plumb-source.zip`](https://github.com/Rutboy/plumb/releases/download/v0.15.0/plumb-source.zip) | 2609140 | `cfb31646e96caab2b22030006d895db68ad7d116a0272c014701a3d1d0a63983` |
| [`Plumb-universal.app.zip`](https://github.com/Rutboy/plumb/releases/download/v0.15.0/Plumb-universal.app.zip) | 27700851 | `414a0d0ffaf1e5788c3e76f7781aedf88f935447effe6de3fb45084333decbe8` |
| [`Plumb_0.15.0_universal.dmg`](https://github.com/Rutboy/plumb/releases/download/v0.15.0/Plumb_0.15.0_universal.dmg) | 27798706 | `115570082ddec83c8657defcedbdf7a8025b4ada96dbd5039d2250a1056210b9` |
| [`Plumb_0.15.0_x64-setup.exe`](https://github.com/Rutboy/plumb/releases/download/v0.15.0/Plumb_0.15.0_x64-setup.exe) | 308916723 | `c6f09c624eeb8f9121b894d335e37e4472f45becc5f9fe87ebbcc1790582e32e` |
| [`SHA256SUMS`](https://github.com/Rutboy/plumb/releases/download/v0.15.0/SHA256SUMS) | 359 | `4c13d392b5c272a20bbc23ece4cb87a31b523365bd917fcdec7d713d5ecf7ce5` |

After publication the release page and all five direct downloads in the [bilingual README](https://github.com/Rutboy/plumb/blob/v0.15.0/README.md) were accessible without authentication. All five sizes and digests matched the accepted files and GitHub metadata. The downloaded manifest verified all four payloads by basename. Previous tags, release IDs and the names, IDs, sizes and digests of the 15 earlier assets remained unchanged.

- [Windows packaging](https://github.com/Rutboy/plumb/actions/runs/52487907056/job/162379918919) produced an unsigned per-user NSIS installer with the offline WebView2 installer. The installer and x86_64 application both reported 0.15.0. The unpacked payload contained the expected installer helpers, application and licenses.
- [Mac packaging](https://github.com/Rutboy/plumb/actions/runs/52487907056/job/162379918956) ran `verify-macos-app.sh` on the original APP, mounted DMG and extracted APP ZIP. Strict signature verification passed. Both slices had ad-hoc signatures with only the audio-input entitlement. The microphone usage description was present. The APP reported 0.15.0, and both Mach-O slices and Info.plist specified macOS 13.0. There is no Developer ID signature or Apple notarization.
- Both platforms passed the production identifier and development marker checks. Eight license and attribution files, including AGPL-3.0-only and dependency notices, matched the repository.

### Installed acceptance (L3)

| Run | Evidence |
| --- | --- |
| [CI on main](https://github.com/Rutboy/plumb/actions/runs/52479351328) · [CodeQL](https://github.com/Rutboy/plumb/actions/runs/52479350936) | Passed. The installer run also passed version checks, fixture tests, lint, formatting, TypeScript, build, dependency licenses, secret scanning, Clippy and native tests. |
| [Acceptance](https://github.com/Rutboy/plumb/actions/runs/52493089555) | 11/11, attempt 7. Clean install, populated libraries, restart, backup and recovery. Windows also covered standard-user launch, shortcuts, scaling, crash and timing checks. |
| [Latest](https://github.com/Rutboy/plumb/actions/runs/52493092894) | 10/10, attempt 3. Published 0.9.0 and 0.2.9, synthetic AI credentials and Windows Chat. |
| [Upgrades](https://github.com/Rutboy/plumb/actions/runs/52493095311) | 10/10, attempt 2. Published 0.2.7 and rebuilt historical fixtures. |
| [Offline](https://github.com/Rutboy/plumb/actions/runs/52493098267) | 4/4, attempt 2. Windows workspace and backup flows, Mac installation, keyboard editing and saved Markdown after relaunch. Connectivity returned on all four disposable runners. |

Each of the 35 successful job logs identified the same installer run, commit and matching source and platform hashes. The retried jobs on this candidate had no hosted runner and no executed steps on the unsuccessful attempts. Earlier candidates were excluded. Preparation addressed contention between CalDAV test fixtures, missing synthetic memory provenance, Windows restore dialog automation and macOS focus and spelling substitutions. A separate [installer dispatch](https://github.com/Rutboy/plumb/actions/runs/52479350096) on the tagged commit could not acquire a Mac runner. Its Windows output was excluded too.

| Starting point | Windows x64 | Apple Silicon | Intel Mac |
| --- | --- | --- | --- |
| Clean install | [Passed](https://github.com/Rutboy/plumb/actions/runs/52493089555/job/162395914962) | [Passed](https://github.com/Rutboy/plumb/actions/runs/52493089555/job/162462205147) | [Passed](https://github.com/Rutboy/plumb/actions/runs/52493089555/job/162395914518) |
| Published 0.9.0, schema 18 | [Passed](https://github.com/Rutboy/plumb/actions/runs/52493092894/job/162395923022) | [Passed](https://github.com/Rutboy/plumb/actions/runs/52493092894/job/162418717528) | [Passed](https://github.com/Rutboy/plumb/actions/runs/52493092894/job/162395923055) |
| Published 0.2.9 and 0.2.7 | Passed | Passed | Passed |
| Rebuilt 0.2.8 and 0.2.5 | Passed | Passed | Passed |
| Rebuilt 0.2.3 | Passed | Outside matrix | Outside matrix |

The published baselines were checked against pinned SHA-256 values before use. The 0.9.0 installations opened separate synthetic libraries. After migration to schema 26 the checks compared records and relationships across two workspaces, folders, 100 notes, tasks, boards, calendars, recurring meetings, linked notes, settings, Chat history, drafts and memory. All 24 images and the linked WAV matched by SHA-256. SQLite integrity and foreign keys passed. No external Chat grants or scopes appeared.

Windows preserved the library through uninstall and reinstall and restored the upgraded backup with a fresh memory privacy stamp. Both Mac architectures verified backup, refusal of damaged media, restore, restart, Finder attachments and WAV playback. Clean Mac tests checked a meeting, a note with a checklist task and an unsent Chat draft after restart and moving the APP out of Applications. Windows workspace, Chat and storage jobs exercised these local flows separately. Both platforms used synthetic provider keys without live inference.

### Remaining checks for 0.15.0

The installer run passed 1,313 frontend tests with four skipped, 243 Windows Rust tests with five ignored and 241 Mac Rust tests with four ignored. The exclusions cover opt-in performance and editor audits, long or separately supplied audio fixtures and the Windows wire export helper. Dependency review is PR-only. The separate Windows memory soak was outside this run.

Both Mac first-launch jobs ran on macOS 15.8.3. Gatekeeper rejected a separate synthetically quarantined copy on both architectures (`spctl` exit 3). The installed apps launched. Browser downloads, Finder approval, macOS 13 runtime, SmartScreen, Windows without preinstalled WebView2 and physical microphone prompts remain manual. The clean Windows runner already had WebView2.

The [Meetings checklist](meetings-parity.md) remains open for real Yandex Calendar, Yandex 360 and independent CalDAV providers, live ICS refresh and recovery, platform-specific calendar secret storage, and manual acceptance on user devices. See [alpha notes](alpha-notes.md) for permissions and limitations.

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
