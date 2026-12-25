# Architecture

```mermaid
flowchart LR
  React["React / TypeScript"] --> Editor["Crepe-derived Milkdown editor"]
  React --> Adapter["Typed platform adapter"]
  Adapter --> IPC["Tauri IPC"]
  IPC --> AI["Native AI service"]
  AI --> Vault["OS credential store"]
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

The desktop and compact navigation components share the Journal controller. A workspace-scoped view path is parsed with `lib/app-view.ts`. Internal links call the local router. Pending navigation waits for the editor guard. Request generations prevent delayed workspace reads from replacing another workspace's snapshot. A day without a note is an in-memory draft until the first edit. A successful native restore retires the old editor and invalidates outstanding reads before loading the replacement snapshot. If that read fails, Retry opens the replacement library without repeating the restore.

SQLite owns library data through `src/platform.ts`. The WebView profile holds device preferences including pinning, section disclosure, last workspace, board filters and width, calendar visibility, time zone and view. Folder disclosure, board mode and the meeting note destination are part of library backups. The first personal workspace supplies a stable key for library-specific UI preferences.

The adapter shares overlapping workspace reads and retains at most two foreground snapshots. Search can reuse them without retaining every searched workspace. Each subsequent read asks the Store to check a workspace token derived from the connection's total changes and SQLite data version. A match returns JSON null. A miss returns the complete workspace, including canonical bodies. Tokens are local to the running Store. Writes retire pending reads, and a late response is revalidated after a racing write. Restore retires reads and cached projections before the native dialog opens. The save receipt check and wiki rename planning always use their own unconditional reads.

Checklist summaries reuse text and status only for identical Markdown. Current task IDs, planning data, source location, revision and epoch still come from the snapshot. The calendar grid filters to its displayed interval in the selected zone. The Journal uses local civil dates. The first visible meeting link comes from the same ordered, workspace-scoped links as the materials panel. See the [performance audit](performance-audit.md) for reproduction and limits.

The journal meeting panel shares one disclosure preference across days and spaces in the same library. The native adapter notifies open searches after committed note, folder and task changes. Search updates preserve the editor's focus during autosave.

FullCalendar renders locally packaged views. The build applies the reviewed sizing patch and verifies the upstream snap fix in the locked 7.2.0 package on installation. The local calendar adapter computes civil intervals and candidate slots before a revision-checked Store transaction. The note editor and task list share the same Markdown task parser and scheduling actions.

## Offline and IPC

- The main window receives named application commands and event listener permissions. It has no frontend filesystem, shell, HTTP, updater or dialog plugin permissions. Native dialogs and URL opening are called by Rust.
- CSP restricts network connections to IPC and the local asset origin. Web navigation is restricted to the application origin and, in development, the configured loopback server. A deliberate click on an HTTP(S) link invokes the system browser.
- File import uses user-selected paths, paths received in native file drops, or binary clipboard/recorder data. Renderer-supplied attachment identifiers are validated and resolved through SQLite. The asset protocol exposes the private media directory with a narrow scope.
- On Windows the main window keeps WebView2's HTML5 drop target. The Windows adapter receives dropped File objects through WebView2, checks the local origin and obtains absolute paths only from native file objects. On macOS Finder drops arrive via Tauri window events. Both paths issue one-use tickets for the note editor and ICS importer. Neither accepts path strings from the frontend. Image tools use the Markdown attachment reference for editing and export and the asset URL for rendering.
- On Windows, the main WebView's microphone requests from the local application origin and a user gesture use a Plumb-owned native confirmation. Consent applies to the current process. The WebView profile receives no new stored permission. MediaRecorder continues to use the WebView's capture and OS privacy settings.
- Imported HTML, executables and unknown formats are held as opaque files. Image and audio previews are selected using content signatures and stored with managed filenames. Arbitrary external image URLs are kept in Markdown for portability but the editor resolves only local attachments.
- The runtime uses bundled Inter, source-local icons and packaged editor styles. Application startup does not require network, account, API credentials or updater checks.

The first bootstrap opens the Rust store. Open failures reach the translated Retry screen. The store serializes writes. The frontend autosave queue advances its revision after a committed save or matching read-back. Navigation, backup, restore and window close wait for the queue and recheck editor input that arrived during a write. Pending transfers can block these actions. A temporary WebView buffer permits explicit text recovery after interruption. SQLite remains authoritative. See [storage](storage.md#commits-and-interruption) for limits.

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

The common `components/ai/speech` hook owns recording, timer, real analyser samples, interruption, cancellation and explicit retry while the composer is open. The ten-minute cutoff always returns editable text. Only a separate Send action also runs an editor instruction. The raw `ai_speech` command uses the native single-use operation ID and never receives note text. A lost response can mean a charge. An explicit dictation retry reprocesses the retained blob.

| Speech profile | HTTPS POST | Request |
| --- | --- | --- |
| [OpenAI](https://developers.openai.com/api/docs/guides/speech-to-text) | `api.openai.com/v1/audio/transcriptions` | `gpt-transcribe`, multipart WAV file, JSON response |
| [OpenRouter](https://openrouter.ai/docs/guides/overview/multimodal/stt) | `openrouter.ai/api/v1/audio/transcriptions` | [`openai/gpt-transcribe`](https://openrouter.ai/openai/gpt-transcribe), JSON base64 WAV in `input_audio`, fallbacks disabled |

Rust uses the same fixed HTTPS client and credential store as editor AI. Neither operation retries automatically. Provider language detection is left enabled. The native decoder uses Symphonia and opus-decoder, linked at build time on both desktop targets. The user needs no command-line tools. Unsupported codecs, corrupt media or excessive duration stop processing. Dictation uses bounded in-memory PCM and the quietest 100 ms window between 45 and 60 seconds. Audio blocks use a streaming duration and digest pass followed by streaming conversion to mono 16 kHz PCM16 WAV. Each request covers at most 60 seconds. A three-hour source produces 180 parts. Codec alignment of up to one second is tolerated at the limit. The source stays read-only. The worker keeps a segment and the input digest list in memory, and creates no scratch files.

The `audio_job` command reads or changes a job. One process-local worker wakes on bootstrap and admission. It processes one job at a time outside the editor lifetime. It checks managed file identity, current Markdown occurrence, provider, connection version and key for new submissions. It never holds the store across decoding or a network await. A generation change cancels in-flight delivery. STT requests have 65-second dictation and 180-second background deadlines. Summary stages reuse the editor transport with a 600-second deadline and a single submission. Successful parts form one whitespace-normalized paragraph, limited to 750,000 UTF-16 units. A summary waits for this shared transcript. Cancelling the summary leaves the shared transcription available.

Summary reduction uses up to five levels, 18,000 UTF-16 units per input, 4,000 per intermediate answer and 240,000 for the final answer. Checkpoints verify the input digest. The final result is durable before insertion. See [storage and recovery](storage.md#audio-checkpoints-and-application-receipts).

The current editor drains pending input, resolves the unique block using the Markdown AST and checks the surrounding tree. While the editor is busy the result stays ready. A closed note waits until reopened. A native claim arbitrates competing views. The host checks for new edits again after the claim. An ambiguous copy, nested block, unsafe Markdown, conflict or interrupted claim keeps the result for viewing and copying. After moving a nested block to the top level, retry insertion without another provider call. `audio_recovery` lists result identities for the original note when an audio block has gone away. No release, account, cloud worker, chat or memory service is required.

## Chat

The journal shell hosts the existing `ChatView` at `/chat` and `/chat/<id>`. The sidebar lists personal conversations across the library. A new conversation defaults to the active workspace. Existing conversations keep their own context. Opening Chat or editing a draft sends no workspace content. The composer uses the shared recorder and dictation command. Recognition writes editable text to the original draft before an explicit voice send. Route changes cancel the recorder. The recording is transient.

Only the main window has the typed `chat` command. The service issues a one-use UUID. Admission checks the expected last run and web preference, then commits the user turn, answer identity and operation before launching the native task. A second delivery can look up the accepted run. A deleted conversation has no reusable admission ticket. On each external step the service checks the selected provider, vault key and connection version and records a submission receipt. No connection or database lock is held over network waits. The guarded database write rejects cancelled or invalidated work.

The renderer reads 20 attempts per history page. It observes a running reply by reading the latest attempt every 200 ms. Leaving the view ends observation only. The native task checkpoints visible text and checks cancellation while waiting for bytes. Stop is local and may follow a charge. An explicit confirmed retry of the latest failed, stopped or interrupted turn creates a new attempt. Startup, restore, normal navigation and status checks never submit inference. See [recovery](storage.md#chat-storage-and-recovery).

| Chat provider | Native endpoint and model | Parameters |
| --- | --- | --- |
| OpenAI | `api.openai.com/v1/responses`, `gpt-6-luna` | pro mode, low reasoning effort |
| OpenRouter | `openrouter.ai/api/v1/responses`, `openai/gpt-6-luna-pro` | low reasoning effort, data collection denied, fallbacks disabled |

Both profiles stream with `store: false`, no conversation or previous response ID, no redirects and no automatic retries. Input is limited to 100 previous user turns and their completed answers plus the current message (100,000 UTF-16 units). A conservative byte estimate plus 1,024 and 8,192 output tokens must fit 400,000 per main request. Visible output is bounded at 262,144 bytes. The entire Chat run has a 120-second deadline. SSE needs a completed Responses event. Text completion, EOF and [DONE] alone leave the run incomplete. The non-streaming JSON fallback also requires completed status. Reasoning and upstream bodies stay inside the native parser. Encrypted continuation data is transient. A request to disable provider storage cannot override the provider's own retention policy.

### Optional web search

The library preference starts off. Both the composer and AI settings expose it. With permission, the main response can also call the zero-argument `web_search` planning function. There is no separate title or planning request. If needed, a single isolated Responses request on the same connection uses at most one hosted call, 2,048 output tokens and a 45-second deadline. OpenAI uses `web_search` with low context and action sources. OpenRouter uses `openrouter:web_search` with Exa, one use, five results and 2,000 characters. Support and charges depend on the selected account. Turning the setting off stops outstanding web-enabled runs.

The native search builder reads the current user text, a contiguous suffix of earlier user messages in this conversation and verified historical URLs, titles and access times. Its serialized input fits 6,000 bytes. It rejects an oversized current prompt. User-entered sensitive text may be included. No model-supplied query, assistant reply, draft, private tool context, workspace data, credentials or internal IDs enter this projection. The provider receives only its own authorization header and the dedicated search instructions.

A completed hosted call and provider source records or URL annotations are required. The parser limits results to 24,000 bytes and 16 public sources. It rejects IP literals, credentials, local hostnames, unsafe schemes and private application paths. The subsequent synthesis has no tools. The history catalog holds up to 16 previous public sources within 24,000 bytes. Historical citation IDs are remapped separately from fresh IDs. Search errors do not initiate an alternative search.

GFM is rendered with raw HTML skipped and images represented by text. Link handling goes through the existing desktop opener. Search citations resolve against confirmed sources. The note dialog freezes the reply, visible part or selection, serializes Markdown and removes hidden controls, markup and unsafe links. The normal store mutation transaction calls CreateNote and SaveNote and records the operation UUID and content digest. Saving never calls a model.

### Workspace reads and evidence

The composer persists a workspace UUID (CURRENT_SPACE) or ALL_SPACES by conversation. Native admission checks the context revision, freezes the list of accessible workspace IDs, and captures the Journal civil date and calendar zone. Model filters can only narrow those IDs. A workspace name is ordinary user text. Previous answers based on private reads are excluded from model history even in the same scope. Changing the context revision also drops previous assistant prose from the next model input. The original conversation remains visible on the device.

The Responses request offers the twelve local functions defined in [store/work.rs](../src-tauri/src/store/work.rs). Ordinary conversation can finish with the first response. Only explicit sends and retries can initiate paid calls. Workspace data, including Markdown and record IDs selected by tools, can reach the chosen main provider. The isolated web request above has no tool argument for passing this data. Hosted search ends tool selection. For a mixed question, complete local reads first.

SQLite FTS5 unicode61 prefix matches rank up to 128 note candidates with a title weight of five. Active rows in the selected workspaces supply live titles, folder placement, Journal dates, meeting links and canonical Markdown. Paragraphs, headings and fenced sections guide splitting at 2,400 UTF-16 units. Each excerpt carries document identity, revision and offset. No second index or background re-embedding is needed. This is lexical retrieval. A miss cannot establish absence.

Structural reads use live folder boards, card positions, wiki bindings and backlinks. The native Markdown list parser pairs checkboxes by ordinal with checklist metadata. Unmatched bindings make coverage partial. Task due dates follow the Journal day or the regular note's planned date. Calendar windows use the existing time-zone and recurrence functions on a bounded series/slot projection. Rust rechecks the projection before using the existing meeting materializer. The run rechecks the visible series revisions on subsequent calls, including when a calendar window was empty. Period grouping uses normalized instants and local civil boundaries. Linked calendars count each occurrence once. Task date ranges constrain the checkbox date independently of the linked meeting date. Queries can combine up to twelve verified meeting IDs or twelve source IDs. A record linked to two selected meetings still counts once. An unbounded calendar query with series cannot claim full coverage. Aggregation precedes pagination. Partial counts are null. Read limits include 20,000 note candidates, 16 MB of scanned bodies, 10,000 calendar occurrences, 62 civil days per calendar window, 20 records per page, three chunks per direct read and 22,000 bytes for page items.

[Native orchestration](../src-tauri/src/ai/chat/provider.rs) accepts one function per step. Six sequential tool selections leave room for synthesis and an independent evidence check within eight main calls. One optional isolated web operation is separate. Requests share a 1,200,000-byte budget. Three invalid arguments or a third identical call end tool selection. Before another submission and final publication the host reruns the scoped reads and checks result digests. A changed result stops publication. Private drafts are withheld from the streaming viewport until the tool-free review finishes. Each supported block requires issued citation IDs and exact textual or typed field evidence. The model still judges semantic relevance and user intent. Synthetic tests cannot establish its accuracy.

Fresh public, historic public and local evidence have disjoint citation ranges. The Markdown pass collects only referenced evidence and rewrites answer-local ordinals. Old catalogues go through the same filter on load. The renderer rechecks Markdown links. Local navigation resolves the stored run and ordinal against live SQLite identities and original workspace before using normal application routes. Deleted or moved-out targets fail closed. A task link requires a unique binding to an actual Markdown checkbox. A board must still have board view enabled. Return restores the reading position and citation focus. A count is a non-navigating source.

### Proposals and execution

On the first local call the model declares the change types requested by the user. Later tool data cannot add a type. The only write-related model function is prepare_actions. The host resolves targets through scoped evidence, builds a preview, and validates the editor's checklist plan and projections. A native transaction publishes proposals only with the completed response. See [storage and recovery](storage.md#chat-storage-and-recovery).

Ask is the default. Auto also needs an unchanged conversation policy epoch, successful review of the proposed changes against the user request, and an available Chat view. When the editor is mounted, the proposal requires manual review. This conservative desktop rule protects unsaved input, editor AI and summary insertions. Navigation waits during commits. Replacement proposals and manually edited destinations require confirmation. Applying, rejecting, checking or undoing never calls the provider.
