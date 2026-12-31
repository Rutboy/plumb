# Plumb · release validation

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
