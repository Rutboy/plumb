# Plumb native engineering instructions

Read [architecture](../docs/architecture.md) and [storage](../docs/storage.md).
Keep the typed [frontend adapter](../src/platform.ts), native
[commands](src/lib.rs), [store](src/store.rs) and [media adapter](src/media.rs)
aligned when changing their shared boundary. Keep the store independent of Tauri.

- Treat renderer inputs as untrusted. Validate identifiers, payloads and paths
  at the Rust boundary. Resolve managed media through the store. Keep file access
  scoped to explicit user actions and app-owned data, and keep main-window
  [capabilities](capabilities/main.json) and [CSP](tauri.conf.json) narrow.
- Use sequential transactional [migrations](migrations/) and preserve previous
  migration files. Verify a fresh and an upgraded library and compatibility with
  supported older backups. Keep existing note bytes, revisions, metadata and
  attachment references intact. Verify rollback or recovery on failure before
  accepting a migration or restore change.
- Preserve the stale-revision check and transaction boundaries. Check retry,
  partial failure, and interruption across the database and filesystem when an
  operation changes both. Keep failed drafts available and preserve pending
  saves across navigation and window-close paths.
- Use disposable test data directories. Native smoke and test builds must have
  their own resolved library before writing fixtures. Use OS path APIs and keep
  platform-specific behavior in native adapters. Exercise affected WebView,
  dialogs, permissions and lifecycle on their target platform.
