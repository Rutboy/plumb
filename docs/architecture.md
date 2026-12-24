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

`src/platform.ts` exposes five main-window commands. `ai_settings` and `ai_configure` return only the selection and key presence. `ai_prepare` reserves a single-use native UUID before the larger `ai_editor_text` payload. `ai_cancel` retires pending or running work. A configuration mutation revokes outstanding work. The native service captures one provider and checks the same selection and credential before each submission. The renderer cannot choose a URL, request headers, model, tools or system prompt. The WebView CSP and general network permissions are unchanged.

| Editor profile | HTTPS POST | Parameters | Successful stream |
| --- | --- | --- | --- |
| OpenAI | `api.openai.com/v1/responses` | `gpt-6-luna`, reasoning pro/low, store false, max_output_tokens | Text deltas followed by a completed response |
| OpenRouter | `openrouter.ai/api/v1/chat/completions` | `openai/gpt-6-luna-pro`, reasoning low, allow_fallbacks false, max_completion_tokens | Content deltas and [DONE] |

The profiles follow [OpenAI Luna](https://developers.openai.com/api/docs/models/gpt-6-luna), [reasoning modes](https://developers.openai.com/api/docs/guides/reasoning), [OpenRouter Luna Pro](https://openrouter.ai/openai/gpt-6-luna-pro) and [routing controls](https://openrouter.ai/docs/guides/routing/provider-selection). Availability for a specific account requires an authorized live check. The shared service owns cancellation and credentials. Only the editor transport is implemented. Future operations need their own request and completion rules.

Rust uses native TLS with no redirects, proxy discovery, automatic client retries or alternate model. The total deadline is 600 seconds with a 15-second connect timeout. At most three attempts are allowed for connection establishment failure or explicit HTTP 429 rate limiting, with exponential delay, jitter and bounded numeric Retry-After. A quota error, ambiguous post-submission failure, interrupted stream, timeout after submission or incomplete terminal result never restarts generation. Cancellation stops local delivery and cannot undo provider charges.

The instruction limit is 32,000 UTF-16 units. The encoded user message is bounded at 8 MiB. An offline o200k_base estimate includes JSON, system prompt and framing with bounded runs and boundary slack. A 400,000-token budget reserves 256 tokens and allows 1,024 to 128,000 output tokens. Error bodies are limited to 64 KiB, JSON responses and single SSE events to 1 MiB and accumulated visible output to 4 MiB. Only visible deltas and a terminal marker cross the ordered IPC channel. Failure returns an allowlisted code. Raw responses, keys and note text are excluded from application diagnostics.
