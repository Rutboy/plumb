# KakDela migration

Source reviewed at `3352679a0c42151764ebebb6d788dff994d4bc78` (3.1.1). KakDela uses a Next.js App Router frontend and API, React, Tailwind and shadcn components, a product-owned Crepe-derived Markdown editor, Prisma/PostgreSQL projections and canonical note storage backed by object storage. The existing Android wrapper hosts the web app. Product write paths include sessions, editing leases, entitlement checks, HTTP retries and background repair.

## Direct source port

Start from the KakDela source that owns the requested flow. Port its components,
client logic, CSS and applicable tests together. Keep the original markup,
state transitions, keyboard and focus behavior, and use the owning semantic
tokens. Replace the former Plumb implementation at its callers once the port
works. Use live comparisons and screenshots to verify the result.

At the application boundary, supply Plumb implementations for navigation,
autosave, history, connections, media and permissions. Keep native access in
the typed Tauri adapter and canonical data in SQLite. Keep web-only services
out of the port, and document the specific dependency behind each necessary
adapter change. Record the exact KakDela revision and source-to-target paths.
Keep Plumb self-contained so installation and tests work with its own sources,
lockfiles and notices.

## Product disposition

| Area | Source and disposition | Plumb approach |
| --- | --- | --- |
| Design system | Reuse design tokens, local Inter, icons, UI primitives and the approved rail and context layout | Preserve the light/dark palette, calendar above smart folders and the note tree, journal and regular-note chrome, task list and meetings time grid |
| Editing | Reuse Crepe-derived Milkdown editor, plugins and tests | CommonMark/GFM, headings, quotes, lists, checklists and canceled tasks, tables, code, images, footnotes, marker, callouts, links, wiki links, tags and custom media |
| Library | Adapt journal/regular notes, folder filters, note search, tags and connections | Local workspaces, folders and projections, journal date keys and Markdown as the source of truth |
| Tasks | Reuse Markdown checkbox parser, status editing and recurrence helpers | Local boards, due-date filters, journal reminders for board tasks and note checklist changes |
| Meetings | Adapt calendar rendering and ICS parsing | Local calendars with day, week and month views, editable ICS imports, and optional linked notes |
| Media | Adapt image, document and audio host adapters | Local content references, native file selection, recorder where supported and immutable media files |
| History and trash | Adapt note revisions, retention and restore | Transactional revisions, recoverable deletion and explicit local backups |
| Settings | Adapt display preferences | Local language and theme without a restart |
| Network services | Exclude auth, billing, ads, analytics, public pages, sharing and memberships | First launch directly into the workspace |
| Workers | Exclude import queues, calendar sync, AI jobs, S3 repair/GC, policy and payment workers | Synchronous local transactions, retryable file operations and bounded ICS expansion |
| Later | AI providers, transcription, calendar integrations, sync and collaboration | Deferred |
| Tests | Reuse pure editor/Markdown/task tests and add local scenarios | Keep cloud API, entitlement, server integration and provider tests with KakDela |
| Licenses | Preserve upstream notices and review dependency metadata | Plumb source uses [AGPL-3.0-only](../LICENSE). The [third-party notices](../THIRD_PARTY_NOTICES.md) document upstream material. |
