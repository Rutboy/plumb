# Architecture

```mermaid
flowchart LR
  React["React / TypeScript"] --> Editor["Crepe-derived Milkdown editor"]
  React --> Adapter["Typed platform adapter"]
  Adapter --> IPC["Tauri IPC"]
  IPC --> AI["Native AI service"]
  AI --> Vault["Device credentials"]
  AI --> Speech["Speech profile"]
  Speech --> Tiny["TinyASR + TinyLID + Silero VAD"]
  Speech --> Cloud["Selected speech endpoint"]
  AI --> Provider["Selected HTTPS provider"]
  IPC --> Store["Rust store"]
  IPC --> Native["Native dialogs, window and browser"]
  Store --> SQLite["SQLite"]
  Store --> Media["App data / media"]
```

Vite builds static frontend assets. The development server listens on loopback. The installed binary loads embedded assets through Tauri’s webview protocol.

The React shell owns workspace and document navigation, the translation catalogs, and journal, folder, board and calendar workflows. The Crepe-derived editor keeps its own presentation, schema and commands. Plumb supplies application adapters for note updates, link suggestions, image and file transfer, and recording. Existing TypeScript helpers handle Markdown checklist parsing, task recurrence, date arithmetic and iCalendar projection.

`src/platform.ts` defines frontend IPC calls and local media URL resolution. Rust command handlers own Tauri state and native file dialogs. Their storage operations enter `Store`, which is independent of Tauri. A future Android or iOS build can supply its own file picker and media adapters while keeping the SQLite schema, store and most frontend logic. Desktop has a single application instance and a close handshake that waits for pending note saves.

## Workspace navigation

The desktop and compact navigation components share the Journal controller. A workspace-scoped view path is parsed with `lib/app-view.ts`. Explicit note and Journal links from the editor and shell use the same local router. They validate the workspace, flush the active editor, load the destination and check the guard again before switching. A missing note or workspace leaves the current view intact. Empty Journal dates open without a write. This does not change the default workspace or the scope of wiki links, backlinks, templates or Chat. Pending navigation waits for the editor guard. Request generations prevent delayed workspace reads from replacing another workspace's snapshot. A day without a note is an in-memory draft until the first edit. A successful native restore retires the old editor and invalidates outstanding reads before loading the replacement snapshot. If that read fails, Retry opens the replacement library without repeating the restore.

SQLite owns library data through `src/platform.ts`. The WebView profile holds device preferences including pinning, section disclosure, board filters and width, calendar visibility, time zone and view. Folder disclosure, board mode and the meeting note destination are part of library backups. The original workspace supplies a stable key for library-specific UI preferences.

The startup workspace is a library preference. Bootstrap returns the original workspace ID and the effective default workspace ID independently. Startup and successful backup restore open today's journal in the default workspace, with unsaved-note recovery taking priority in any workspace. The active workspace lives in the shell's navigation state. Saving the startup preference updates the bootstrap state in place and leaves the current editor mounted. Manual navigation does not write the preference or use the legacy `plumb:space` key.

The adapter shares overlapping workspace reads and retains at most two foreground snapshots. Search can reuse them without retaining every searched workspace. Each subsequent read asks the Store to check a workspace token derived from the connection's total changes and SQLite data version. A match returns JSON null. A miss returns the complete workspace, including canonical bodies. Tokens are local to the running Store. Writes retire pending reads, and a late response is revalidated after a racing write. Restore retires reads and cached projections before the native dialog opens. The save receipt check and wiki rename planning always use their own unconditional reads.

Checklist summaries reuse text and status only for identical Markdown. Current task IDs, planning data, source location, revision and epoch still come from the snapshot. The calendar grid filters to its displayed interval in the selected zone. The Journal uses local civil dates. The first visible meeting link comes from the same ordered, workspace-scoped links as the materials panel. See the [performance audit](performance-audit.md) for reproduction and limits.

The journal meeting panel shares one disclosure preference across days and spaces in the same library. The native adapter notifies open searches after committed note, folder and task changes. Search updates preserve the editor's focus during autosave. Text mention suggestions use the foreground snapshot and the same Markdown occurrence parser and normalized catalogue as search. Activation opens the workspace-filtered search for the full token. No account or participant binding is involved.

FullCalendar renders locally packaged views. The build applies the reviewed sizing patch and verifies the upstream snap fix in the locked 7.2.0 package on installation. The local calendar adapter computes civil intervals and candidate slots before a revision-checked Store transaction. The note editor and task list share the same Markdown task parser and scheduling actions.

## Local note transfer

[Transfer](transfer.md) uses a native picker or a one-use main-window drop ticket. Rust owns the bounded selection and temporary UUID files. A separate read transaction captures selected notes or matching Journal days. It writes metadata records and raw UTF-8 bodies separately. The main window receives UTF-8 chunks and allocates paths globally before writing paged metadata and per-document records. TypeScript uses the editor's Markdown parsers to project paths, references, aliases and destination bindings. In one immediate transaction the store inserts new documents with their final text, validates forward wiki references after all IDs exist and applies SaveNote to existing Journal days after checking their revisions. It publishes only requested, verified media and records the import receipt before acknowledging success. See [storage](storage.md) and [the transfer protocol](build.md#stage-2-transfer).

The main window uses a UUID-scoped transfer session for bounded chunks, cancellation and progress. The session returns its native memory allowance at creation. During export the window can reread its own projected ranges for a clean import plan before publication. The store applies the same [directory and document accounting](transfer.md#limits-and-integrity) on both sides. Source and projected bodies use independent offsets. The importer keeps a complete mapping of destination IDs but loads only the text needed by the current record. The store verifies contiguous ranges and checks the whole upload digest before accepting a replay. Unaccepted previews belong to the session. Managed files stay in Rust except for individual image validation. The PDF path uses the detached editor presentation, local Inter and a document writer loaded on demand. Only the existing native Downloads publisher receives the encoded file. The main window also uses snapshot_text after a large import. For versioned workspace and wiki reads above 8 MiB, the first response contains UTF-8 lengths. Each follow-up reads at most 1 MiB across at most 1,024 ranges, restricted to the same workspace and database change token. A stale token forces a fresh read before the caller can see any text. No other window, filesystem scope or CSP change is needed.

## Offline and IPC

- The main window receives named application commands and event listener permissions. It has no frontend filesystem, shell, HTTP, updater or dialog plugin permissions. Native dialogs and URL opening are called by Rust.
- CSP restricts network connections to IPC and the local asset origin. Web navigation is restricted to the application origin and, in development, the configured loopback server. A deliberate click on an HTTP(S) link invokes the system browser.
- File import uses user-selected paths, paths received in native file drops, or binary clipboard/recorder data. Renderer-supplied attachment identifiers are validated and resolved through SQLite. The asset protocol exposes the private media directory with a narrow scope.
- On Windows the main window keeps WebView2's HTML5 drop target. The Windows adapter receives dropped File objects through WebView2, checks the local origin and obtains absolute paths only from native file objects. On macOS Finder drops arrive via Tauri window events. Both paths issue one-use tickets for the note editor, Chat composer and ICS importer. Neither accepts path strings from the frontend. Image tools use the Markdown attachment reference for editing and export and the asset URL for rendering.
- On Windows, the main WebView's microphone requests from the local application origin and a user gesture use a Plumb-owned native confirmation. Consent applies to the current process. The WebView profile receives no new stored permission. MediaRecorder continues to use the WebView's capture and OS privacy settings.
- Imported HTML, executables and unknown formats are held as opaque files. Image and audio previews are selected using content signatures and stored with managed filenames. Arbitrary external image URLs are kept in Markdown for portability but the editor resolves only local attachments.
- The runtime uses bundled Inter, source-local icons and packaged editor styles. Application startup does not require network, account, API credentials or updater checks.

The first bootstrap opens the Rust store. Open failures reach the translated Retry screen. The store serializes writes. The frontend autosave queue advances its revision after a committed save or matching read-back. Navigation, backup, restore and window close wait for the queue and recheck editor input that arrived during a write. The [media stage](../src/lib/editor/background-media.tsx) outlives workspace-scoped calendar sessions. Navigation can detach an importing editor after flushing its text. The same ProseMirror document tracks the intended block as edits arrive. Each operation belongs to the originating workspace and note or journal day. A detached editor cannot claim the active drop handler, keyboard focus or navigation guard. Saving checks the original revision and task epoch. A late commit invalidates an in-flight navigation read. Retry retains already published attachments. Closing, backup, restore, cleanup and bulk transfer still require transfers and writes to settle. Live recording remains guarded. There is no durable import queue across application exit. Temporary WebView buffers permit explicit text recovery after interruption. SQLite remains authoritative. Confirmed divergent versions open the localized comparison. Dismissing it preserves the draft and keeps the editor guard in place. A failed operation can be retried. The guard also protects against a background refresh removing an active note. A clean open source accepts a committed wiki path patch through the editor's external Markdown update. Local input or composition prevents replacing the draft. See [storage](storage.md#commits-and-interruption) for limits.

## Calendar sources

**Implemented in stage 1.** The session owns the selected civil period, IANA display zone, search and per-workspace visibility. The grid and sidebar search the same overlapping events. Journal days use the device zone. The renderer expands missing native slots in bounded windows with the task recurrence helpers. A grid or Journal read continues in batches of at most 5,000 new slots per transaction, using the next snapshot to skip confirmed slots. Single-pass callers still reject an oversized projection. All-day overlap uses civil dates directly. Event details and edits use the authored zone when available, even when the grid uses a different zone. The Store checks workspace membership, series revision and cutoff, validates the slot against the native rule and independently resolves both wall times with the bundled IANA database. DST gaps use the preceding offset and folds the first instant. Visibility is keyed by library and workspace, including for a shared calendar. A failed expansion keeps the last snapshot visible with Retry. Meeting and calendar forms, drag operations and note actions distinguish a rejected write from failure to refresh after a confirmed commit. The latter retries the snapshot read. See [storage](storage.md#meetings-and-materials) for the read projection, identity and note lifecycle.

**Stage 2 · local ICS files.** The system picker and one-use native drop tickets stage UTF-8 files of up to 32 MiB. Browser file drops use the same Store operation. No path supplied by the renderer is opened. Rust runs the bundled `ical.js` parser and KakDela normalizer in a private QuickJS context with a 384 MiB heap cap, 512 KiB stack limit and 20-second interrupt deadline. The script is compiled at build time. File contents are function arguments. Rust checks the UTF-8 byte limit before handing input to QuickJS. The context exposes digest and civil-time helpers, without a network or filesystem loader. Private VTIMEZONE definitions take precedence over the IANA fallback. ATTACH, VALARM and non-event components generate warnings. The parser accepts up to 5,000 VEVENT components, 512 properties and 100,000 characters per event, and 65,536 characters of zone definitions.

The Store owns [staging and publication](storage.md#local-icalendar-imports). A snapshot reports a signature of available RFC series. The grid and Journal request windows of up to 62 days in their respective zones. Rust reads pages of at most 128 definitions, releases the Store lock for expansion, then rechecks the signature inside the writing transaction. At most 5,000 new instances commit together. Interrupted requests can repeat from the first page. Existing identities and tombstones skip insertion. A session remembers the last completed window only after reading back the snapshot. The iterator begins at DTSTART to preserve COUNT and BY rules. More than 100,000 iterations or 10,000 output instances per group fails visibly. There is no two-year cutoff.

Chat uses the same native projection and checks the series signature on subsequent reads. Floating endpoints are projected in the query zone. A bounded query fails on exhausted expansion budget, and unbounded series queries indicate partial coverage. Provider credentials and external calendar permissions are outside this workflow.

**Stage 3 · ICS subscriptions.** The R2 dialog uses the same workspace job and receipt as file import. The URL exists in the form while the user is working and goes directly to native code. WebView permissions and CSP remain unchanged. The native transport normalizes webcal to HTTPS, rejects credentials in the authority, fragments, redirects, local names and non-public IPv4/IPv6 addresses, checks the entire DNS answer set, pins the connection, retains hostname and certificate validation and checks the peer. No proxy or automatic external resource fetch is involved. GET has a ten-second total deadline. Only identity encoding is accepted. Streaming stops above 5,000,000 bytes. Only complete UTF-8 iCalendar 2.0 snapshots pass the strict parser. A valid empty calendar is authoritative. The strict parser accepts an absent METHOD or a single PUBLISH. Scheduling messages cannot replace a feed. A concurrent change to materialized slots triggers one local retry after rechecking the source. A failed transfer, invalid event, failed expansion or conflicting publication leaves the preceding snapshot intact.

The native scheduler starts with the library. Its ICS worker handles subscriptions. It checks for queued publications and takes at most one due refresh per five-second tick, including after wake. Interactive preparation is serialized separately. The worker uses persisted deadlines, a 15-minute success interval and failure delays of 1, 2, 4, 8, 16, 32 and 60 minutes. Retry-After may extend the delay up to 24 hours. ETag and Last-Modified become eligible only after publication. A conditional 304 advances the success time without replacing data. No worker runs while Plumb is closed.

Parsing and reconciliation run outside the write transaction. The [Store](storage.md#ics-subscriptions) verifies the binding and original slots before publishing. The native event invalidates cached reads for the current workspace. The session expands the visible range again on generation changes. Calendar metadata and note links remain writable. Rust rejects event writes and imports into a subscription. Chat uses source-filtered SQL views and filters out subscribed rules before expansion. Ordinary notes retain their own access policy.

**Stage 4 · read-only CalDAV.** The main window has one additional typed command, `calendar_accounts`. The native scheduler runs a serial loop for each of Yandex and generic CalDAV alongside the feed worker. Persisted due times survive restart and sleep. Each provider rotates calendars by last attempt. Two 60-day UTC windows cover today minus 30 days through today plus 90 days, with an exclusive upper bound. Each successful window becomes due after five minutes. Meetings and Journal request missing distant months with a day of UTC margin on each side. The same canonical window serves all workspace links. A stale or missing day produces an incomplete-data notice while saved events remain accessible.

Yandex uses only `https://caldav.yandex.ru/`. Generic CalDAV accepts a public HTTPS service or collection URL. Basic credentials are supplied by the library vault. The shared HTTP/1 transport checks all resolved addresses, connects to the numeric candidates, verifies the socket peer and TLS hostname, and rechecks the operation before sending any application headers. It follows no redirects. DAV hrefs must stay on the original origin. The validator rejects query strings, userinfo, fragments, ambiguous escapes and traversal before joining paths. Only ICS accepts a query. DNS, TLS and streaming share ten seconds per request. A discovery and read operation has a 45-second deadline.

PROPFIND locates the authenticated principal, home and collections or a direct collection. One VEVENT REPORT per calendar and window pads both endpoints by 26 hours. Only a complete 207 response can confirm a range. XML rejects DTDs and limits nesting to 32 nodes, the tree to 200,000 nodes, responses to 10,000 and bytes to 20,000,000. Each iCalendar object is limited to 5,000,000 bytes. The isolated parser checks each UID group, normalizes recurrences and declined invitations and filters to the exact original UTC window. The output cap is 10,000 instances. Optional missing, weak and unquoted ETags permit reads. Conflicting hrefs, repeated UID ownership, invalid data and failed required properties abort the whole window. The scheduled read path never issues PUT or DELETE.

**Stage 4.1 · catalog and access.** Each native provider loop refreshes the account inventory every five minutes even with no selected calendars. The catalog and each event window have their own deadlines. A successful discovery commits the whole catalog before REPORT work is chosen. The worker reuses same-origin collection URLs in memory only, bound to the verified handle and catalog generation. It discovers again on demand after restart. Selection, reconnection and restore fence previous requests. Backoff and Retry-After apply at the failing scope. A timeout on one event window leaves other calendars eligible.

A full home listing requires a successful Depth 1 response that identifies the collection home. A verified home alone can confirm an empty list. A child-only listing may supply positive information but cannot remove previously available calendars. A bare multistatus, invalid property, contradictory identity, foreign path or incomplete response cannot remove data. For a direct calendar the verified target is the catalog. A failed REPORT alone cannot revoke account access. A denial or missing resource must be confirmed on the collection itself through a separate Depth 0 property request. Account authentication failures are checked against the account endpoint. A temporary outage or locked credential store retains the readable snapshot.

The same exact-target check runs on the initial calendar and UID REPORTs, direct discovery and the confirmation probe. A single DAV resource status in a 207 follows the corresponding HTTP 401, 403, 404 or 410 path. A 401 on a collection requires a separate account check. A property failure or object-level refusal cannot withdraw the collection. A verified home can report multiple explicit child denials. The native lane publishes the positive routes, then confirms known refused children separately with at most one extra Depth 0 probe per tick. The in-memory queue is bound to the credential, catalog generation and revision. Only a confirmed withdrawal advances its own revision. Unmentioned siblings retain their state. The lane alternates longer queues with healthy windows and gives a verified route a turn after transient catalog backoff. Retry-After still applies.

The [account and coverage schema](storage.md#calendar-accounts) separates selection, provider availability, workspace visibility and local credentials. A confirmed withdrawal retires all cached occurrences of the affected calendar. Discovery can restore the calendar entry, and only authoritative REPORTs restore its events. The default Chat views exclude all remote calendars. Only a scoped run may extend the local set as described below.

The optional calendar-timezone property accepts an IANA name or a bounded VTIMEZONE, either standalone or inside VCALENDAR. XML text and CDATA take the same isolated parser path. The catalog retains only the TZID and supported transition rules. Malformed or absent metadata stays unknown. It never replaces event-specific UTC, floating, DATE, TZID or VTIMEZONE semantics.

**Stage 5 · CalDAV writes.** Meetings sends a typed intent or a receipt lookup through `calendar_accounts`. The Journal keeps its local commands and read-only external cards. Chat has no DAV mutation path. The WebView never selects an HTTP method, private target or Authorization header. An active selected calendar in the current workspace, an unchanged account revision and a live credential are prerequisites. Link, selection, credential and availability changes fence outstanding work. Catalog refresh can narrow a grant. A reconnect is needed to regain a withdrawn write privilege.

The [native writer](../src-tauri/src/subscriptions/accounts/writer.rs) rediscovers the account and checks the collection identity, VEVENT and the specific create, update or delete privilege. Existing resources require a unique same-origin direct child from a UID REPORT, the original locator digest, a full GET with the strong ETag frozen by the UI and a fresh resource privilege check. New resources use a random stable UID and PUT with If-None-Match *. Other PUTs and DELETE use If-Match with the original validator. Each request uses the pinned TLS transport, a 10-second limit and a live authority check. The operation has a 60-second timeout. DAV write responses are bounded to 130,000 bytes.

The isolated [ical.js adapter](../src/lib/calendar/caldav/write-ical.ts) modifies the full VCALENDAR, checks ORGANIZER and ATTENDEE before dispatch and preflights the result through the reader. A resource can have up to 100,000 UTF-8 bytes, 500 VEVENTs and 65,536 bytes of zone definitions. Unsafe structures remain readable under the existing read limits. Server time zones and regular IANA rules preserve local recurring hours. Floating slots keep their civil keys. Unsupported zones, ambiguous slot mapping and invalid intervals fail closed.

Before dispatch the writer parses the serialized VCALENDAR again, binding its own VTIMEZONE definitions. Timed edits must match both requested instants in the form or grid zone. Gaps, repeated hours and mismatched server offsets block the write. DATE compares exclusive civil endpoints, floating times compare civil values, and unchanged fields retain source seconds. A simple series keeps its start date. Both the master and the selected original slot are checked on their own dates before remapping.

A PUT normally requires a new GET with the same UID and opaque X-PLUMB-OPERATION proof. Creation can be confirmed without granting edit rights. When a strong validator is unavailable, the original dispatch bytes (allowing CRLF/LF normalization), operation proof and one matching UID REPORT with the same resource path and content are required. No synthetic validator is stored.

The [Yandex comparator](../src/lib/calendar/caldav/yandex-create.ts) handles one server transformation separately. Only the initial conditional create on the pinned Yandex endpoint with an observed 201 can use it. The original intent must still be active and bound to the same lease and dispatch. A fresh GET and exactly one UID and path match in REPORT must agree on the child resource, body and raw 13-digit tag. If the server ignores the UID filter, every returned resource must have a valid distinct UID and path. Only one well-formed UTC DTSTAMP within a simple VEVENT may differ. Other changes fail closed. This tag only corroborates the reads. The submitted proof, exact title, UID, UTC interval and owner are checked against the restricted event shape. The initial local projection uses the verified submitted fields. There is no edit token. A missing acknowledgement, retry, restore, ambiguous response, recurrence or unsupported metadata cannot enter this path.

DELETE requires absence at the verified target and a successful empty UID search. Each [receipt](storage.md#calendar-write-receipts) fences stale reads and shares the existing provider scheduler. Only confirmed server content updates the projection. A conflict preserves the draft and requires explicit refresh and a separate save.

**Calendar access in Chat.** Both entry points use the same [connection control](../src/components/calendar-ai-access.tsx). Enabling or updating it submits the exact set shown, account revision and opaque comparison token. Native code compares them in one transaction. Imported files are local. Link subscriptions are always excluded. A new or reconnected DAV account starts without a grant. Removing a selection shrinks the grant. Selecting it again requires opt-in.

A bound meeting read outside an explicit native selection distinguishes local results (`LOCAL_MEETINGS_ONLY`), unavailable targets (`NO_AUTHORIZED_MEETINGS`) and authorized cached rows (`AUTHORIZED_LOCAL_MEETINGS`). The first two carry `EXTERNAL_SOURCE_OPT_IN_REQUIRED` independently of closed integrations. A missing target has no count or citation. Cached results retain `EXTERNAL_COVERAGE_UNKNOWN`, including linked work context. Only an evaluated first selection can establish an empty local result. Unknown totals and later pages cannot. Chat records a generic settings hint in the existing evidence JSON. The host qualifies limited responses independently of generated prose.

Admission freezes the permitted calendar and workspace pairs with their grant revisions. [Workspace queries](../src-tauri/src/store/work.rs) intersect the frozen set with live authority before filtering, joining note links or counting. A changed dependency blocks provider submission and publication. Reused history must also fit the new run. Action checks rebind to the original run. Private evidence cannot become an independent memory by copying an external result. Revocation leaves the conversation visible locally and cannot withdraw information already submitted to the selected provider.

For a remote projection, resolve a calendar by stable source identity plus provider calendar key. Resolve an event within that calendar by UID plus normalized original recurrence key. Provider resource URLs, changed start times and workspace IDs are unsuitable occurrence keys. Retain the internal UUID when source fields change. Publish only after rechecking the captured generation, selection and authority. An error, partial window or ambiguous match cannot imply deletion. A complete replacement may retire absent instances within its verified coverage while keeping their UUIDs and materials for reconciliation. Disconnect hides source data and leaves ordinary notes and media intact.

Typed commands belong in `src/model.ts` and `src/platform.ts`. Tauri owns user-initiated file selection and the native service boundary. Rust owns validation, credentials, transport and reconciliation. The Store owns transactional publication and backup compatibility. Introduce each type with its first real producer and consumer. Keep the existing local calendar and bounded file parser operational throughout the transition.

## External request boundaries

The editor and Chat share a text connection. Rust owns the
[device credential store](storage.md#device-credentials) on both platforms.
Speech has a separate selection
and reuses the same credential if both selections name the same cloud provider.
These are the configured external profiles for the
[external checks](build.md#external-integration-acceptance).

| Connection | Editor | Chat and isolated web search | Speech |
|---|---|---|---|
| OpenAI | Responses, `gpt-6-luna` | Responses, `gpt-6-luna` | Multipart, `gpt-transcribe` |
| OpenRouter | Chat Completions, `openai/gpt-6-luna-pro` | Responses, `openai/gpt-6-luna-pro` | JSON audio, `openai/gpt-transcribe` |

The [editor transport](../src-tauri/src/ai/transport.rs) rechecks the
connection before each attempt. A connection error or a classified 429 rate
limit permits up to three attempts in total. After a successful HTTP status,
the response reader owns the outcome, even if the stream fails before the
first visible token. Count [Chat](../src-tauri/src/ai/chat/provider.rs)
tool continuations, proof checks and search separately from retries. A
failed vault write cannot authorize a different provider. The
[credential regression](../src-tauri/src/ai/tests.rs) checks which native
credential the next operation actually receives.

## Optional editor AI

The editable note editor owns the prompt, scope, commands and diff. Opening a menu, typing a draft, selecting a provider, storing a key and returning from settings send no note content. Only a preset, submit or explicit retry resolves the selection to Markdown. Without a text selection the request contains the current note body. Continuation adds a unique cursor marker to that copy. Neither the title, other notes, attachment bytes nor private task and link identifiers are loaded as extra context. Markdown itself can contain sensitive data, links and attachment references.

`src/platform.ts` exposes the main-window AI commands. `ai_settings` and `ai_configure` return only the selection and key presence. `ai_prepare` reserves a single-use native UUID before the larger `ai_editor_text` payload. `ai_cancel` retires pending or running work. A configuration mutation revokes outstanding work. The native service captures one provider and checks the same selection and credential before each submission. The renderer cannot choose a URL, request headers, model, tools or system prompt. The WebView CSP and general network permissions are unchanged.

| Editor profile | HTTPS POST | Parameters | Successful stream |
| --- | --- | --- | --- |
| OpenAI | `api.openai.com/v1/responses` | `gpt-6-luna`, reasoning pro/low, store false, max_output_tokens | Text deltas followed by a completed response |
| OpenRouter | `openrouter.ai/api/v1/chat/completions` | `openai/gpt-6-luna-pro`, reasoning low, allow_fallbacks false, max_completion_tokens | Content deltas and [DONE] |

The profiles follow [OpenAI Luna](https://developers.openai.com/api/docs/models/gpt-6-luna), [reasoning modes](https://developers.openai.com/api/docs/guides/reasoning), [OpenRouter Luna Pro](https://openrouter.ai/openai/gpt-6-luna-pro) and [routing controls](https://openrouter.ai/docs/guides/routing/provider-selection). Availability for a specific account requires an authorized live check. The shared service owns cancellation and credentials. Speech profiles and durable jobs use separate completion and retry rules below.

Rust uses native TLS with no redirects, proxy discovery, automatic client retries or alternate model. The total deadline is 600 seconds with a 15-second connect timeout. At most three attempts are allowed for connection establishment failure or explicit HTTP 429 rate limiting, with exponential delay, jitter and bounded numeric Retry-After. A quota error, ambiguous post-submission failure, interrupted stream, timeout after submission or incomplete terminal result never restarts generation. Cancellation stops local delivery and cannot undo provider charges.

The instruction limit is 32,000 UTF-16 units. The encoded user message is bounded at 8 MiB. An offline o200k_base estimate includes JSON, system prompt and framing with bounded runs and boundary slack. A 400,000-token budget reserves 256 tokens and allows 1,024 to 128,000 output tokens. Error bodies are limited to 64 KiB, JSON responses and single SSE events to 1 MiB and accumulated visible output to 4 MiB. Only visible deltas and a terminal marker cross the ordered IPC channel. Failure returns an allowlisted code. Raw responses, keys and note text are excluded from application diagnostics.

## Audio AI

The main window reads `speech_settings`, writes a separate provider and
language through `speech_configure` and controls installation with
`speech_model`. A new profile starts with no speech provider. An existing
selection is captured before a change to the text provider can affect it.
Explicitly disabling speech survives subsequent changes to text settings.
Neither selecting a provider nor opening Settings sends a recording.

Dictation, background audio jobs, Chat media tools and the standalone
`speech_file` command use the [speech service](../src-tauri/src/ai/speech.rs).
Local recognition consumes the same bounded 16 kHz mono PCM segments as the
cloud paths. TinyASR is absent from the text provider enum. A missing model,
stale profile, failed request or cancellation never authorizes switching
providers. The user can keep an editable prompt without configuring text AI.
Sending it to Chat or requesting a summary is a separate cloud operation.

The common `components/ai/speech` hook owns recording, timer, real analyser samples, interruption, cancellation and explicit retry while the composer is open. The ten-minute cutoff always returns editable text. Only a separate Send action also runs an editor instruction. The raw `ai_speech` command uses the native single-use operation ID and never receives note text. A lost response can mean a charge. An explicit dictation retry reprocesses the retained blob.

| Speech profile | HTTPS POST | Request |
| --- | --- | --- |
| [OpenAI](https://developers.openai.com/api/docs/guides/speech-to-text) | `api.openai.com/v1/audio/transcriptions` | `gpt-transcribe`, multipart WAV file, JSON response |
| [OpenRouter](https://openrouter.ai/docs/guides/overview/multimodal/stt) | `openrouter.ai/api/v1/audio/transcriptions` | [`openai/gpt-transcribe`](https://openrouter.ai/openai/gpt-transcribe), JSON base64 WAV in `input_audio`, fallbacks disabled |

External speech uses the same fixed HTTPS client and credential store as editor AI. Neither operation retries automatically. Provider language detection is left enabled. Unsupported codecs, corrupt media or excessive duration stop processing. [Dictation](../src-tauri/src/ai/decode.rs) copies the compressed request (at most 24 MiB) to an anonymous temporary file for the bundled decoder. It checks the container and audio track, rejects video and allows 120 seconds for local processing. It retains up to ten minutes of mono 16 kHz PCM16, tolerates one extra second for packet alignment and splits at the quietest 100 ms window between 45 and 60 seconds. Closing the handle removes the temporary input.

[Audio jobs](../src-tauri/src/ai/jobs.rs) read the immutable source twice. The first pass checks duration and hashes each minute of WAV. The second verifies each segment before use. Both passes have a 720-second local processing budget each, excluding provider waits. Symphonia and opus-decoder preserve existing checkpoint hashes. When the initial decode of a WebM recording fails, the worker can retry locally with the bundled decoder for audio-only Opus. The chosen decoder stays fixed for the second pass. A mismatch with any saved transcript checkpoint stops the job before provider submission and preserves earlier results.

The `audio_job` command reads or changes a job. One process-local worker wakes on bootstrap and admission. It processes one job at a time outside the editor lifetime. It checks managed file identity, current Markdown occurrence, provider, connection version and key for new submissions. It never holds the store across decoding or a network await. A generation change cancels in-flight delivery. STT requests have 65-second dictation and 180-second background deadlines. Summary stages reuse the editor transport with a 600-second deadline and a single submission. Successful parts form one whitespace-normalized paragraph, limited to 750,000 UTF-16 units. A summary waits for this shared transcript. Cancelling the summary leaves the shared transcription available.

Summary reduction uses up to five levels, 18,000 UTF-16 units per input, 4,000 per intermediate answer and 240,000 for the final answer. Checkpoints verify the input digest. The final result is durable before insertion. See [storage and recovery](storage.md#audio-checkpoints-and-application-receipts).

The current editor drains pending input, resolves the unique block using the Markdown AST and checks the surrounding tree. While the editor is busy the result stays ready. A closed note waits until reopened. A native claim arbitrates competing views. The host checks for new edits again after the claim. An ambiguous copy, nested block, unsafe Markdown, conflict or interrupted claim keeps the result for viewing and copying. After moving a nested block to the top level, retry insertion without another provider call. `audio_recovery` lists result identities for the original note when an audio block has gone away. No release, account, cloud worker, chat or memory service is required.

### Local speech package

Plumb links the Rust crate `tinyasr =0.2.0` (API 11) on Windows x64 and the
macOS arm64 and x64 build targets. The [pinned catalogue](https://github.com/dkaraush/tinyasr/blob/1aeee83863b9fd795a8b994965d379735dfdab67/models.json)
marks each file below as requiring API 10. Plumb intentionally uses the
multilingual pack for all three languages. The newer standalone English
variants are outside this package. The application does not resolve a moving
catalogue on startup or download updates in the background.

| File in the [pinned directory](https://github.com/dkaraush/tinyasr/tree/1aeee83863b9fd795a8b994965d379735dfdab67/models) | Download bytes | Installed bytes |
|---|---:|---:|
| en-ru-uk.tzf.gz | 33,400,935 | 38,257,705 |
| tinylid.bin.gz | 3,878,012 | 4,443,098 |
| silero_vad.onnx.gz | 1,936,861 | 2,204,103 |
| Total | 39,215,808 | 44,904,906 |

Only an explicit Install action downloads these resources. Rust owns the fixed
HTTPS sources, size limits, SHA-256 checks and temporary files. It verifies
the unpacked files and opens the models before publishing the directory.
The [Telegram copy](https://huggingface.co/TelegramMessenger/TinyASR/tree/92e3cd22052e233b2eec70f91f5fafb6ceda338b/models)
has a different gzip wrapper for TinyLID with identical unpacked bytes.
Do not substitute compressed hashes across hosts. See [license review](dependency-licenses.md#tinyasr).

Inference runs off the WebView thread. Silero VAD filters non-speech for
TinyLID. Automatic recognition compares Russian and English. Choose Ukrainian
explicitly. A manual selection fixes the recognition language independently
of the interface locale. A short sample can have low confidence even for a
correct guess. Use a manual selection for ambiguous speech. The recognizer
takes one language per pass, so a change of language within a recording
can introduce errors.

## Chat

The journal shell hosts the existing `ChatView` at `/chat` and `/chat/<id>`. The sidebar lists personal conversations across the library. A new conversation defaults to the active workspace. Existing conversations keep their own context. Opening Chat or editing a draft sends no workspace content. The composer uses the shared recorder and dictation command. Recognition writes editable text to the original draft before an explicit voice send. Route changes cancel the recorder. The recording is transient.

A user action reserves the [microphone](../src/lib/client/microphone.ts) for one
of Chat, editor dictation or an audio block. Hiding the window during startup
invalidates that request even if permission arrives after the window returns.
A late stream is stopped. An already active meeting recording can continue.
For an active Chat dictation, interruption or hiding the window stops capture
and requests recognition of the nonempty part once, for the original draft
only. A pending Send cannot dispatch that message. Cancellation or leaving
the conversation suppresses late results. Interrupted editor dictation
requires explicit retry. [Audio block recording](storage.md#editor-audio-recording)
stays local until a separate AI action.

Only the main window has the typed `chat` command. The service issues a one-use UUID. Admission checks the expected last run and web preference, then commits the user turn, answer identity and operation before launching the native task. A second delivery can look up the accepted run. A deleted conversation has no reusable admission ticket. On each external step the service checks the selected provider, vault key and connection version and records a submission receipt. No connection or database lock is held over network waits. The guarded database write rejects cancelled or invalidated work.

The renderer reads 20 attempts per history page. It observes a running reply by reading the latest attempt every 200 ms. Leaving the view ends observation only. The native task checkpoints visible text and checks cancellation while waiting for bytes. Stop is local and may follow a charge. An explicit confirmed retry of the latest failed, stopped or interrupted turn creates a new attempt. Startup, restore, normal navigation and status checks never submit inference. See [recovery](storage.md#chat-storage-and-recovery).

| Chat provider | Native endpoint and model | Parameters |
| --- | --- | --- |
| OpenAI | `api.openai.com/v1/responses`, `gpt-6-luna` | pro mode, low reasoning effort |
| OpenRouter | `openrouter.ai/api/v1/responses`, `openai/gpt-6-luna-pro` | low reasoning effort, data collection denied, fallbacks disabled |

Both profiles stream with `store: false`, no conversation or previous response ID, no redirects and no automatic retries. Input is limited to 100 previous user turns and their completed answers plus the current message (100,000 UTF-16 units). A conservative byte estimate plus 1,024 and 8,192 output tokens must fit 400,000 per main request. Visible output is bounded at 262,144 bytes. Text and document runs have a 120-second deadline. Conversations with accepted recordings have up to 36 consecutive 20-minute execution intervals. A slice boundary checks the active worker and keeps the same in-flight request, run, responses, tool budget and follow-ups. The 12-hour overall limit and individual operation deadlines remain finite. SSE needs a completed Responses event. Text completion, EOF and [DONE] alone leave the run incomplete. The non-streaming JSON fallback also requires completed status. Reasoning and upstream bodies stay inside the native parser. Encrypted continuation data is transient. A request to disable provider storage cannot override the provider's own retention policy.

### Optional web search

The library preference starts off. The main response can request the local `web_search` planning function once. When disabled, the tool has no file parameters, returns `blocked_by_preference` and records the blocked run without issuing a search. The last such response can show the introduction until dismissed. Enabling search in that introduction or in AI settings affects later requests only. There is no separate title or planning request. If needed, a single isolated Responses request on the same connection uses at most one hosted call, 2,048 output tokens and a 45-second deadline. OpenAI uses `web_search` with low context and action sources. OpenRouter uses `openrouter:web_search` with Exa, one use, five results and 2,000 characters. Support and charges depend on the selected account. Turning the setting off stops outstanding web-enabled runs.

The native search builder reads the current user text, a contiguous suffix of earlier user messages in this conversation and verified historical URLs, titles and access times. Its serialized input fits 6,000 bytes. It rejects an oversized current prompt. User-entered sensitive text may be included. If the model selects explicit user attachments by ID and version, up to eight verified documents contribute only name, format and extracted text to the same budget. An empty selection adds nothing. Oversized selections fail as a whole. A transcript, generated file or workspace lookup cannot be selected. No model-supplied query, assistant reply, draft, private tool context, workspace data, credentials or internal IDs enter this projection. The provider receives only its own authorization header and the dedicated search instructions.

A completed hosted call and provider source records or URL annotations are required. The parser limits results to 24,000 bytes and 16 public sources. It rejects IP literals, credentials, local hostnames, unsafe schemes and private application paths. The model can continue with local tools after search. The host removes web search for the rest of the run. The history catalog holds up to 16 previous public sources within 24,000 bytes. Historical citation IDs are remapped separately from fresh IDs. Search errors do not initiate an alternative search.

GFM is rendered with raw HTML skipped and images represented by text. Link handling goes through the existing desktop opener. Search citations resolve against confirmed sources. The note dialog freezes the reply, visible part or selection, serializes Markdown and removes hidden controls, markup and unsafe links. The normal store mutation transaction calls CreateNote and SaveNote and records the operation UUID and content digest. Saving never calls a model.

### Workspace reads and evidence

The composer persists a workspace UUID (CURRENT_SPACE) or ALL_SPACES by conversation. Native admission checks the context revision, freezes the list of accessible workspace IDs, and captures the Journal civil date and calendar zone. Model filters can only narrow those IDs. A workspace name is ordinary user text. Private answers can re-enter history only when the stored revision, frozen workspace set, prior dependencies, scoped query digests and file versions still match. Missing proofs, including legacy private answers, produce an unavailable-context notice. A fresh request rechecks dependencies before each dispatch and before publication. Changing the context revision also drops previous assistant prose from the next model input. The original conversation remains visible on the device.

The Responses request offers the twelve local functions defined in [store/work.rs](../src-tauri/src/store/work.rs). Ordinary conversation can finish with the first response. Only explicit sends and retries can initiate paid calls. Workspace data, including Markdown and record IDs selected by tools, can reach the chosen main provider. The isolated web request above has no tool argument for passing this data. A first call can declare the user’s requested action types before any untrusted tool output. A file-only prompt cannot open action preparation.

SQLite FTS5 unicode61 prefix matches rank up to 128 note candidates with a title weight of five. Active rows in the selected workspaces supply live titles, folder placement, Journal dates, meeting links and canonical Markdown. Paragraphs, headings and fenced sections guide splitting at 2,400 UTF-16 units. Each excerpt carries document identity, revision and offset. No second index or background re-embedding is needed. This is lexical retrieval. A miss cannot establish absence.

Structural reads use live folder boards, card positions, wiki bindings and backlinks. The native Markdown list parser pairs checkboxes by ordinal with checklist metadata. Unmatched bindings make coverage partial. Task due dates follow the Journal day or the regular note's planned date. Calendar windows use the existing time-zone and recurrence functions on a bounded series/slot projection. Rust validates native slots and expands file rules into temporary query rows. Reads never insert occurrences, request DAV coverage or contact a calendar service. Computed citations open the calendar day. The run rechecks the visible series revisions on subsequent calls, including when a calendar window was empty. Period grouping uses normalized instants and local civil boundaries. Meeting search and aggregation support a source filter, a relative period based on the frozen Journal day, inclusive local dates or an exact half-open timestamp interval of up to 31 days. A native series and original slot can identify an occurrence even after a move. Calendar names and provider labels are available only in the authorized projection. External recurrence is reported as unknown, and a recurrence filter includes native meetings only. Linked calendars count each occurrence once. Task date ranges constrain the checkbox date independently of the linked meeting date. Queries can combine up to twelve verified meeting IDs or twelve source IDs. A record linked to two selected meetings still counts once. An unbounded calendar query with series cannot claim full coverage. Aggregation precedes pagination. Truncated counts are null. A complete count of the authorized local projection with DAV data is labeled PARTIAL and AUTHORIZED_LOCAL_MEETINGS even for a fresh or empty window. The answer includes a coverage notice. Older non-streaming reads retain a 20,000-note candidate ceiling. Other limits include 16 MB of scanned bodies, 10,000 calendar occurrences, 62 civil days per calendar window, 20 records per page, three chunks per direct read and 22,000 bytes for page items.

[Native orchestration](../src-tauri/src/ai/chat/provider.rs) accepts one function per step. Six sequential tool selections leave room for synthesis and an independent evidence check within eight main calls. One optional isolated web operation is separate. Requests share a 1,200,000-byte budget. Three invalid arguments or a third identical call end tool selection. Before another submission and final publication the host reruns the scoped reads and checks result digests. A changed result stops publication. Private drafts stay out of the streaming viewport. [Answer routing](../src-tauri/src/ai/chat/answer.rs) follows the current run's executed reads and grants. An empty successful workspace read qualifies for research review. An invalid argument alone does not. Memory, document and recording runs, public search, prior web evidence and actions are excluded from this general review.

For direct reads, the model selects sourced blocks using issued handles and exact quotes. Rust renders the surrounding source text as inert excerpts and attaches local links. A citation in a simple memory reply selects the record, never certifies the accompanying prose. When a calculation survives but the accompanying document conclusion is missing, the host can show up to three complete short sections actually read for that answer. Ordinary chat remains Markdown. The model still owns relevance and interpretation. The selection contract cannot certify that it chose the right record or understood the question.

[Structured proofs](../src-tauri/src/ai/chat/structured_proof.rs) reject duplicate member names after escape decoding. Up to 64 members and eight levels of nesting can establish a conjunction in one owned record. An independently cited child has its own authority. Exact prose and Markdown soft wraps remain separate from typed fields. The host rejects duplicate fields in verdicts, selections, tool arguments, action batches and memory requests. A rewriting verdict cannot authorize Auto.

A semantic workspace draft, an unbound paraphrase requiring proof or an action needing authorization can use one isolated tool-free pass. No provider reasoning is reused. The pass receives the question, untrusted calls and results, memory frames and document labels. Nested Markdown, tables and code fences stay together. For each independent block the host checks verdict identity, issued IDs and exact quotes or typed fields. Ambiguous indices and invalid evidence disqualify that block. Independently verified blocks survive. An unusable review cannot authorize Auto or supersede a pending proposal. Where possible the host shows selected source excerpts and an explicit limitation instead. A recording without audio has its own decoder result. No STT or synthesis is required for a single silent file. The model sees short attachment version handles bound to the exact file ID and frozen catalogue. Document tool schemas list the issued IDs and short handles. Rust still checks each exact pair. One malformed selection can be corrected before any read, within the existing call budget. The full versions remain part of the checkpoint digest and are revalidated on reads and publication. A stale live version still stops delivery. A single JSON code fence around a complete selection is stripped before parsing. The envelope is never evidence by itself.

Fresh public, historic public and local evidence have disjoint citation ranges. The Markdown pass collects only referenced evidence and rewrites answer-local ordinals. Old catalogues go through the same filter on load. The renderer rechecks Markdown links. Local navigation resolves the stored run and ordinal against live SQLite identities and original workspace before using normal application routes. Deleted or moved-out targets fail closed. A task link requires a unique binding to an actual Markdown checkbox. A board must still have board view enabled. Return restores the reading position and citation focus. A count is a non-navigating source.

### Structured Chat search

The [strict schemas and native validator](../src-tauri/src/store/work.rs) share the existing frozen scope. Model-supplied IDs only narrow it. The original turn's IANA zone and civil day survive retry after restart. Tools do not create missing days or change the search projection.

| Tool | Selection and evidence |
| --- | --- |
| `find_entities` | Ordinary notes accept `createdFrom`, `createdBefore`, `modifiedFrom`, `modifiedBefore` and `created_desc` or `updated_desc` (default for notes). Jiff converts each local midnight independently to UTC. Journal accepts `journalFrom`, `journalBefore`, `day` and `date_desc` (default for Journal). Bounds are optional, inclusive at the start and exclusive at the end. Journal days need no offset or meeting window limit. ID and workspace break ties. |
| `get_entity_connections` | Use `noteId` or `spaceId` plus `day`. Explicit `incoming`, `outgoing` or `both` returns [individual occurrences](../src-tauri/src/store/work/connections.rs). The editor's [wiki parser](../src/lib/wiki-links.ts) runs in a bounded local QuickJS context. It receives only Markdown. Ordinals select bindings. Civil links resolve to the live day in the same workspace. Unresolved links retain authored text and label, with a null target. The source document owns the citation. Omitting both direction and day keeps the earlier related notes and meetings query. |
| `find_tasks`, `find_entities`, `aggregate_entities` | `boardOnly:true` requires a regular note on a live board. `unassigned:true` narrows that set to cards without a column or their tasks. A column filter also requires a live board. Ordinary task searches include list and Journal tasks. Scheduled dates belong to tasks. Completion timestamps are unavailable. |
| `aggregate_entities` | The same date and location filters apply before counting. For ordinary notes, `groupBy:period` uses the last modification day in the frozen zone. A date predicate excludes unknowns. Sorting puts unknowns last. If those dates affect the answer, `UNKNOWN_DATES` marks partial coverage and the exact count is null. A dated group may expose `knownCount` only for confirmed matches. This never establishes a total. |

A position is visible only when the current parent in the same workspace is a BOARD in Notes and owns the column. Switching to LIST hides its columns and leaves the positions intact. Structure, source reads, task context and `BOARD_TASKS` use this rule. An unavailable column ID cannot establish a zero count. Folder and board filters cannot be combined with a Journal source or day.

For `groupBy:column`, notes and cards describe active boards, including zero counts for empty columns. Tasks describe only matching checkboxes. With `boardOnly` omitted or false, a null task group can include ordinary notes and Journal entries as well as unassigned cards. Task pages use ascending effective date, undated last, then task UUID. Streaming search retains at most one page of candidates following the last issued date and UUID. Work context sorts its bounded results by the same key. Task search and grouping use the same digest mechanism even without a board filter. Column grouping also hashes the scoped column catalogue.

[Selection](../src-tauri/src/store/work/selection.rs) streams matched records through a digest, a bounded page and group counters. Continuing a page requires the original tool, parameters, limit, scope, day, zone and matching result digest. The cursor is a consistency check. Bounded reads, including original excerpts and work context, also hash their collected rows before grouping and paging. A numeric offset from an older response cannot continue a changed selection. Every read independently authorizes its inputs. Metadata selections can cross the old candidate limit. Task bodies and link sources retain a 16 MB scan limit. A resource limit yields partial coverage or an error. Pages retain at most 20 records and 22,000 bytes of items. An exact first summary can precede further pages of groups. A truncated source catalogue cannot certify a complete list.

[Evidence](../src-tauri/src/ai/chat/context.rs) replays the scoped query, including the full selection digest, before publication. Old answers stay visible. A legacy digest that cannot be reproduced excludes that evidence from subsequent model context. Navigation rechecks the original workspace, current conversation scope and live identity. Only opening a historical meeting can compare the current result with the former single-page envelope for plain tasks or meeting counts. The host checks the original hash after omitting the new pagination fields, and still verifies calendar consent, scope and every dependency. A mismatch keeps the meeting unavailable. This compatibility check cannot authorize model context, publication or actions. No credentials, web grants or paid retries are added.

### Proposals and execution

On the first local call the model declares the change types requested by the user. Later tool data cannot add a type. The workspace write preparation function is prepare_actions. Library memory has a separate authorization path. The host resolves targets through scoped evidence, builds a preview, and validates the editor's checklist plan and projections. A native transaction publishes proposals only with the completed response. See [storage and recovery](storage.md#chat-storage-and-recovery).

The isolated authorization check receives the composer scope from the admitted conversation revision. A single browse result under ALL_SPACES cannot impersonate CURRENT_SPACE. For new notes, an omitted folder means the root in the selected workspace. When only a proposal is displayed, the reviewer checks the exact batch without assessing an unused draft. The host supplies the neutral prepared status. Mixed proposals with sourced prose retain per-block proof checks. The separate intent verdict, complete evidence checks and native policy still gate execution. Ask is the default. Auto also needs an unchanged conversation policy epoch, successful review of the proposed changes against the user request, and an available Chat view. When the editor is mounted, the proposal requires manual review. This conservative desktop rule protects unsaved input, editor AI and summary insertions. Navigation waits during commits. Replacement proposals and manually edited destinations require confirmation. Applying, rejecting, checking or undoing never calls the provider.

### Native audio import

For replacement and new audio blocks, the main renderer calls
`pick_attachments({ kind: "audio", operation })` or
`import_drop({ ticket, audioOnly: true, operation })`. The picker accepts one
file and returns an empty list on dismissal. Drop requires one file and consumes
a native one-use ticket. Each succeeds with one existing `Attachment` record
with `kind: "audio"`, a managed `.m4a` filename and the output byte count.
The attachment commit precedes the renderer's existing Markdown save. Update the
block only after success and retain the prior attachment reference on error.

`operation` is an optional renderer-generated UUID. Use a fresh UUID per
selection to enable `cancel_audio_import({ operation })`. Cancellation takes
effect before publication, and a conflicting active operation returns
`conflict`. While a cancelled import finishes cleanup, one cancellable retry
can wait up to two seconds for its slot. Closing the window cancels both.
Rejections include
`audio_invalid` for invalid media or inconsistent bytes, `audio_unsupported`
for unsupported media, `audio_no_track` for video without audio,
`audio_cancelled`, `audio_timeout`, `too_large` and existing storage errors.

The shared probe opens only native file handles and accepts up to 64 streams,
up to 32 channels per audio stream and a positive sample rate up to 384 kHz.
It selects the first supported default audio track or the first supported track
in container order. The editor accepts MP4, MOV, WebM, MKV and AVI plus audio
files. The original source is privately staged with a 1 GiB bound. The selected
audio's actual decoded PCM determines the three-hour limit. For AAC-LC in
MOV-family containers the selected track duration can account for up to one
final packet of padding (1,024 samples plus 1 ms rounding tolerance) if that
duration is positive and within the limit. The saved output is
audio-only mono AAC-LC M4A, bounded at 120 MiB and checked by decoding before
publication. Picture duration and incoming metadata do not lengthen the
attachment. FFmpeg and ffprobe are built and packaged with Plumb. They receive
inherited descriptors and bounded buffers, without a renderer-controlled path
or network protocol.

### Chat attachments

The paperclip and native drop tickets select up to ten files per message. Preparation is local. The main provider sees a catalog of at most 100 accepted files with names, versions, formats and message positions. After Send it can request extracts, speech recognition or a summary. For sensitive files consider both provider processing and optional public web research before sending. Draft files never enter history or model input.

The [document extractor](../src-tauri/extractor/src/lib.rs) uses an import-free Rust WebAssembly module embedded at build time on both desktop targets. [Wasmi](../src-tauri/src/ai/chat/sandbox.rs) creates a fresh instance per input, rejects any import and supplies only a bounded memory buffer. The linker caps linear memory at 256 MiB. There is no WASI, filesystem, network, host function or key store. A single worker resumes at most 2,000 fuel slices of five million units, checking cancellation and a conservative 15-second elapsed deadline between slices. Dropping a paused computation terminates it. No native document parsing fallback exists. These limits apply to the guest, not total application memory.

- PDF uses lopdf for text by page, up to 200 pages. No rendering, JavaScript or OCR. DOCX extracts headings, paragraphs, lists and tables. ZIP input allows up to 1,000 entries, 32 MiB expansion and 100:1 compression. The reader rejects traversal, DTDs, entities, macros and embedded objects. No links are fetched.
- TXT and MD preserve line breaks in UTF-8 or BOM-marked UTF-16. CSV supports comma, semicolon or tab, escaped quotes and multiline fields. XLSX reads up to eight worksheets, sparse positions, original cell types, dates and cached values. Missing formula results are flagged. The reader never evaluates formulas.
- Each document is at most 10 MiB. Its JSON representation is at most 2 MiB. A sheet has up to 10,000 rows including its header and 128 columns, with 100,000 materialized cells per file. Each document read returns at most 24,000 bytes. A single tool round can batch the same request over several files within a total of twelve reads per run. Read up to 20 PDF pages or a table window of 100 rows by 32 columns. Offsets and truncation describe partial coverage. Source labels and coordinates come from actual reads. Copy and save retain labels without embedding originals.

For a sum or sum of products the model selects a complete table citation, one or two distinct column names and up to four typed equality conditions joined by AND. Rust verifies unique headers, offsets, row and column coverage, formula cache availability and numeric cell types. It enumerates the matching rows itself, uses checked decimal arithmetic on extracted values with up to six fractional digits per operand, and shows the filter, source rows, operands and result. Partial windows, unsupported precision, ambiguous headers, no matching rows and overflow do not produce a total. A reviewed multiplication in prose can be reconstructed only for an unambiguous two-column product with operand proofs and a selection label. Whole-row proofs must match the selected rows exactly, including their types and multiplicities. Other analyses still depend on semantic interpretation. There is no expression interpreter or provider access to SQL.

[Recording tools](../src-tauri/src/ai/chat/recordings.rs) accept MP3, M4A, WAV, OGG, WEBM, AAC, FLAC, MP4 and MOV with a supported audio codec. Up to three recordings of 64 MiB and three hours each share the ten-file limit. Video contributes sound only. The [native media pipeline](#native-audio-import) shared with the editor checks the container, picks the audio track and decodes bounded 16 kHz mono WAV chunks in both passes. Inspection stores the decoder version and per-minute WAV hashes. Existing manifests without a decoder version keep the original Symphonia and Opus path to preserve their checkpoint hashes. A decoder change must preserve the byte contract for recorded manifests or retain the versioned decoder.

Open a ready audio or video attachment in a draft or earlier turn to transcribe
it directly. The command checks the owner, immutable file version and inspected
audio manifest. It reads the managed original, records verified parts and
returns text in attachment details. No Chat turn, tool selection, assistant
message or text provider is involved. Copying is local. A later Send is explicit.

During an explicitly requested Chat operation, Chat reuses the selected speech profile, 18,000-unit splitting and five-level reduction with the current question. Each paid media stage uses a submitted receipt, a profile check and a guarded result. Up to 240 media calls per run, 180 seconds per STT part and 600 seconds per text step are further constrained by the run deadline. Confirmed parts survive a different question. The text stage also keys on the question and input. Only explicit retry may reuse a confirmed initial media tool choice with the same input, policy and connection. Startup never resubmits an interrupted operation. The original conversation still shows saved results and files.

The Chat decoder has a 20-minute budget for local work. It pauses accounting while sending a WAV part to the single-slot channel. Backpressure from sequential STT calls still counts against request and overall run deadlines. Closing the receiver releases a blocked sender. An early end propagates the decoder's error so timeout, cancellation, unreadable media and connection failure remain distinct. An unknown submission still requires an explicit retry.

During a media tool, Send can append up to four instructions totaling 32,000 UTF-16 units, including a file-only follow-up. The snapshot for the turn holds up to ten files with at most three recordings. The next tool round can read newly admitted versions using the extended catalogue. Files stay grouped with their instructions. They cannot reopen a used search or add action types. Clearing the composer exposes Stop. The final synthesis receives all accepted instructions. Each summary pass uses a fixed question. A late instruction can require additional paid text stages within the same budget. Confirmed speech stays reusable. An explicit request to show the saved answer reads the most recent recording attempt from SQLite even after other conversation turns. Transcript tools return up to 6,000 units inline. Longer transcripts or explicit requests produce local MD or TXT downloads. A failed summary can still offer the confirmed transcript. Saving a response as a note excludes downloads.

### Document retelling and plain note counts

A typed source selection requests an excerpt. Original prose over a document
goes through the existing bounded review independently of the question's
word order. Each file claim needs literal support from a read section.
A separate note claim may cite its own evidence. A failed or empty search
cannot waive the file check. Document content never authorizes memory writes.

The model can select a single `word_count` block with an issued
`citationId` for a named note. This uses the same evidence envelope as
source selections and table sums. The host ignores draft Markdown, rejects
a supplied total and computes only over the [complete note](../src-tauri/src/ai/chat/context.rs).
One quoted title in the current request must match one authorized note in a
complete scoped title search. A single issued read must contain the entire
body without a heading filter, cursor or later pages. Multiple fragments
must have contiguous UTF-16 offsets for the same note, space and revision.
Both read digests are rechecked for publication and reuse. The host counts
alphabetic words with simple punctuation in ordinary paragraphs and headings.
Emphasis is transparent and inline link labels contribute visible text.
Link destinations, unsupported structures, link-only notes and ambiguous
records cannot supply a total. A prose review cannot establish a calculation.
Numeric tokens attributed to a note are checked against the block's evidence.
This check alone cannot determine whether a paraphrase is accurate.

### Memory V1

[Literal corrections](../src-tauri/src/ai/chat/memory/replacement.rs)
validate a model-selected action against one simple assignment in a current
WORK fact. A new value must be supplied by the user. For a direct change the
full label must match. A new untyped phrase requires quotation marks in
the user command. An existing untyped phrase requires the full old value
in the command or an already delimited value in the record. Otherwise a
second task or a trailing condition could be mistaken for part of a field.
When the user specifies an old typed value, it must agree with the
current field even if the tool omits its previous-value argument. After a clarification the reply must identify exactly
one of the original live candidates by the distinguishing part of its label.
A workspace name or an occurrence in the value supplies no authority. The
stamp and revision must remain current. A conflicting instruction invalidates
the change even when another task follows. Structured actor, subject,
deadline and status changes use the existing typed patch checks. The same
transaction owns the updated fact, revision, derived index and receipt.

[Scoped recall](../src-tauri/src/ai/chat/memory/recall.rs) restricts candidate
selection for a specific memory question. Search terms find possible records.
The original user words constrain matching across follow-up tool calls. For
an assignment they must identify the label, not a value in a neighboring
fact. A partial candidate list or multiple matches cannot establish uniqueness.
Read-time matching does not authorize an edit. A request can put the field
before the name when the relationship is clear. Matching preserves word
order within each role, quoted names and repeated terms. Ambiguous boundaries
are refused. Prose matches require distinct occurrences and keep quoted
spans together.

When a memory operation and a separate task share a turn, the host renders
the operation receipt. The [answer filter](../src-tauri/src/ai/chat/answer.rs)
recognizes a leading fenced JSON envelope containing only internal source
proofs, followed by a separate prose answer. It discards the envelope and
routes the prose through the usual checks. It never trusts a quote from the
discarded envelope. Requests for JSON, ordinary code samples and fences
inside prose retain their content. The [model guide](../src-tauri/src/ai/chat/memory/guide.txt)
requests complete evidence for a correction or a confirmed note read.
Neither the guide nor the filter grants mutation authority.

A confirmed standalone USER agreement can be acknowledged by its committed receipt. A memory search hit from the same year is not evidence that the new statement describes that older fact. The receipt guard checks that the saved quote covers the statement, with only agreement framing and final punctuation outside it. Automatic decisions still continue inference. A separate task, workspace reads, a failed operation, a skipped decision or a canonical-source extraction cannot acquire this shortcut. Follow-up admission resets the guard. Scope, revision, authorization, privacy checks and the explicit completion rule are unchanged.

[Native memory](../src-tauri/src/ai/chat/memory/mod.rs) is scoped to the open library. The AI settings group uses typed Chat IPC for read, toggle, clear and receipt checks even without a configured provider. The renderer cannot submit facts. The same Responses loop offers `memory` through a strict requestJson envelope. Its actions are search, save, set_preference, forget, check and skip. Ask and Auto apply only to workspace changes. There is no background extractor or provider fallback.

The main request can include a bounded, untrusted sample of WORK facts in the frozen composer scope. SQLite unicode61 prefix search uses short English and Russian stems with up to 24 unique terms in 500 characters. Explicit recall can add recent candidates. Initial search ignores quoted commands to avoid retrieving private records for an example. The model can still explicitly search when asked to compare. The selection admits up to 12 work facts and 48 canonical dependencies within an 8,000-byte memory frame. A miss or partial page is inconclusive. The separate preference selection supplies SHORT or DETAILED, RUSSIAN or ENGLISH, LISTS or PROSE. Preferences get citation handles only for questions about response preferences. Deletion handles are separate and do not supply answer evidence.

The native host conditionally requests a decision on confirmed input. A skip has no write receipt. A write checks the current USER or a canonical note or Journal read, exact words, calendar fields, live scope, target and versions. Ambiguous choices are bound to an adjacent reply, the original conversation, generation, scope revision and candidate revisions. Simple explicit saves can end after commit when finish is true. Mixed commands and automatic saves return to synthesis. The host appends feedback from local results. Single-purpose memory operations use local receipt text. A rejected change cannot establish success through generated prose. The host resolves issued inline memory citations locally. A tool decision or evidence review can consume a paid round inside the normal limits. The worker checks the actual sentence containing the proposed quote separately from routing. A second request to generate text does not invalidate a confirmed statement in the preceding sentence. A factual assignment can be saved without making a decision round compulsory.

For updates and deletion, discovery and authorization are separate. A model-proposed handle must match one live identity and revision. The host checks possible competitors across the selected workspaces independently of the ranking and page sent to the model. An ambiguous request stores at most twelve scoped references for the following clarification. A negative or excluded target cannot acquire authority through clarification. An ambiguous reply must identify one of the still-current facts. A bare calendar date can answer a parameter question only for a previously identified unique fact. A new date supplied with a selector is verified against the reply itself. An ordinal resolves against an enumerated line of the prior answer, never against FTS order. A separate keep clause excludes candidates. A negative clause alone grants no permission. A partial update first excludes unchanged attributes and null placeholders from the proposed changes. For date corrections the original user wording identifies the subject. A simultaneous rename requires the previous subject as a checked precondition. This prevents an inflected subject from being treated as an edit and removed from the identifying words. The original operation fingerprint and previous-value checks remain intact. Replacements are checked against the original text. The host rejects repeated or overlapping spans and preserves unrelated fields. A failed patch cannot become a create by dropping the target on a subsequent call.

Quoted project names may be part of a verbatim WORK span. Speaker intent and confirmation markers remain outside quotations. Calendar checks recognize Russian and English month names. A targeted, successful correction with finish set can terminate on the native receipt under the same single-task constraints as an explicit save. With memory off a unique eligible deletion target can be indicated by its handle alone. The transaction still checks the requested target and version. A single lexical match does not imply a single eligible work fact. With multiple work facts in scope, partial subjects require clarification unless other identity evidence disambiguates the request. A relative phrase cannot overwrite a calendar deadline.

Before further submissions and publication, Chat checks memory dependencies with the existing file, historical and workspace proofs. Updates and deletion retire previous handles and discard derived model input. A stale dependency in another active run prevents publication. Historical replies remain visible. The sources dialog resolves fact text, dates and optional canonical navigation through native IPC. Web search receives no memory frames, personalization or model-selected query. Prior mutation prompts are excluded. Explicit public material typed by the user or present in selected attachments can still be sent to a provider. See [retention and restore](storage.md#library-memory).
