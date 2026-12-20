# Architecture

```mermaid
flowchart LR
  React["React / TypeScript"] --> Editor["Crepe-derived Milkdown editor"]
  React --> Adapter["Typed platform adapter"]
  Adapter --> IPC["Tauri IPC"]
  IPC --> Store["Rust store"]
  IPC --> Native["Native dialogs, window and browser"]
  Store --> SQLite["SQLite"]
  Store --> Media["App data / media"]
```

Vite builds static frontend assets. The development server listens on loopback. The installed binary loads embedded assets through Tauri’s webview protocol.

The React shell owns workspace and document navigation, the translation catalogs, and journal, folder, board and calendar workflows. The Crepe-derived editor keeps its own presentation, schema and commands. Plumb supplies application adapters for note updates, link suggestions, image and file transfer, and recording. Existing TypeScript helpers handle Markdown checklist parsing, task recurrence, date arithmetic and iCalendar projection.

`src/platform.ts` defines frontend IPC calls and local media URL resolution. Rust command handlers own Tauri state and native file dialogs. Their storage operations enter `Store`, which is independent of Tauri. A future Android or iOS build can supply its own file picker and media adapters while keeping the SQLite schema, store and most frontend logic. Desktop has a single application instance and a close handshake that waits for pending note saves.

## Offline and IPC

- The main window receives named application commands and event listener permissions. It has no frontend filesystem, shell, HTTP, updater or dialog plugin permissions. Native dialogs and URL opening are called by Rust.
- CSP restricts network connections to IPC and the local asset origin. Web navigation is restricted to the application origin and, in development, the configured loopback server. A deliberate click on an HTTP(S) link invokes the system browser.
- File import uses user-selected paths, paths received in native file drops, or binary clipboard/recorder data. Renderer-supplied attachment identifiers are validated and resolved through SQLite. The asset protocol exposes the private media directory with a narrow scope.
- On Windows, the main WebView's microphone requests from the local application origin and a user gesture use a Plumb-owned native confirmation. Consent applies to the current process. The WebView profile receives no new stored permission. MediaRecorder continues to use the WebView's capture and OS privacy settings.
- Imported HTML, executables and unknown formats are held as opaque files. Image and audio previews are selected using content signatures and stored with managed filenames. Arbitrary external image URLs are kept in Markdown for portability but the editor resolves only local attachments.
- The runtime uses bundled Inter, source-local icons and packaged editor styles. Application startup does not require network, account, API credentials or updater checks.

The Rust store serializes writes. A frontend autosave queue commits a previous draft before advancing its expected note revision. It keeps failed drafts open for retry and flushes before changing the current document or closing through the window. Native file transfers can block view changes while their Markdown insertion is pending.
