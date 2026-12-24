# KakDela migration

Source reviewed at `3352679a0c42151764ebebb6d788dff994d4bc78` (3.1.1). KakDela uses a Next.js App Router frontend and API, React, Tailwind and shadcn components, a product-owned Crepe-derived Markdown editor, Prisma/PostgreSQL projections and canonical note storage backed by object storage. The existing Android wrapper hosts the web app. Product write paths include sessions, editing leases, entitlement checks, HTTP retries and background repair.

## Design system parity

The design-system review used the source revision above and Plumb 0.2.9 at
`9375297d079909046abc0e1ed40af3014469d3da`. Both working trees were clean.
The [Plumb design contract](../DESIGN.md) describes the resulting implementation.
The [component inventory](ui-component-inventory.md) records the follow-up audit
from Plumb 0.2.10 at `16de6c7532650a8217aa60838201a1c285c99e52`.

| КакДела source | Plumb destination | Port and desktop adaptation |
| --- | --- | --- |
| `DESIGN.md`, `docs/ui.md`, `app/globals.css`, `app/application.css` | `DESIGN.md`, `src/tokens.css`, `src/styles.css`, `src/shell.css` | Retained the existing light/dark palette, offline Inter, 4 px grid and control heights. Applied product aliases, focus, radius and type roles at the app root so they reach portals. The application owns the entire WebView. |
| `components/ui/` | `src/components/ui/` | Reused the existing Button, Input, Textarea, Select, Combobox, menu, Dialog, Popover, Tooltip, Switch, Checkbox, RadioGroup and related primitives. Retained desktop interaction fixes and localized labels. Ported Tabs, Accordion and the AlertDialog trigger. Accordion disclosure uses the existing Radix behavior with immediate layout. |
| Settings item composition and shared Select | `src/settings-dialog.tsx` | Uses the same Item row as neighboring settings and Radix Select with a portaled, trigger-anchored list. Local settings use the existing guard and SQLite-backed adapter. |
| `app/dev/ui-kit/` | `src/dev/ui-kit.tsx`, `src/main.tsx` | The catalogue renders shared primitives and sample data through a Vite development-only import. Theme changes apply to the same document root as the product. |
| `test/ui-controls.test.ts`, `test/ui-spacing.test.ts`, `test/ui-visual-language.test.ts` | `tests/ui-contract.test.ts`, `scripts/workspace-smoke.mjs` | Applied the static assertions to Plumb’s source tree and existing Vitest tooling. The Windows WebView2 smoke exercises the language menu inside Settings and reopens the same isolated library. |

Application design retains the existing Plumb shell, calendar identities, editor
geometry and brand. Source code and assets are covered by the existing
[KakDela and upstream notices](../THIRD_PARTY_NOTICES.md).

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
| Tasks | Reuse Markdown checkbox parser, status editing and recurrence helpers | Markdown-bound tasks, scheduled dates, journal moves, linked daily tasks and repeat rules |
| Meetings | Adapt calendar rendering and ICS parsing | FullCalendar day, week, month and schedule views, recurring local events, ICS import and linked notes |
| Media | Adapt image, document and audio host adapters | Local content references, native file selection, recorder where supported and immutable media files |
| History and trash | Adapt note revisions, retention and restore | Transactional revisions, recoverable deletion and explicit local backups |
| Settings | Adapt display preferences | Local language and theme without a restart |
| Network services | Exclude auth, billing, ads, analytics, public pages, sharing and memberships | First launch directly into the workspace |
| Workers | Exclude import queues, calendar sync, AI jobs, S3 repair/GC, policy and payment workers | Synchronous local transactions, retryable file operations and bounded ICS expansion |
| Later | AI providers, transcription, calendar integrations, sync and collaboration | Deferred |
| Tests | Reuse pure editor/Markdown/task tests and add local scenarios | Keep cloud API, entitlement, server integration and provider tests with KakDela |
| Licenses | Preserve upstream notices and review dependency metadata | Plumb source uses [AGPL-3.0-only](../LICENSE). The [third-party notices](../THIRD_PARTY_NOTICES.md) document upstream material. |

## Desktop workspace port

The [editor regression audit](editor-audit.md) maps the additional KakDela test sources to the Windows desktop harness and records the local integration fixes in 0.2.1.

The [workspace acceptance report](workspace-audit.md) covers the follow-up checks, test mappings and local fixes for 0.2.2.

The reference was the clean KakDela 3.1.1 checkout at `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb started at `8e3a89afa81fe18dfb950bcd41396b53900f7aa1` (0.1.3), also clean.

### Source map

For paths in the first column with a **src prefix** destination, prepend `src/` to each KakDela path. Components retain their file names. Shared editor and product controls already in Plumb remain the integration points.

| KakDela source | Plumb destination | Local boundary |
| --- | --- | --- |
| `components/journal/desktop/{desktop-journal-shell,desktop-navigation}.tsx`, `components/journal/mobile/mobile-navigation.tsx`, `components/journal/shared/{experience.ts,journal-controller.tsx}` | src prefix and `src/app.tsx` | Window lifecycle, save guard, local snapshots and in-memory view paths replace the web session and routes |
| `components/navigation/{journal-navigation-state,journal-context,navigation-regions,navigation-button,tooltip-button}.tsx`, `use-navigation-flyout.ts`, `navigation.module.css`, `journal-navigation.css` in the same folder | src prefix | No chat, account, plan, or advertising controls. The compact navigation uses the Plumb icon |
| `lib/app-view.ts`, `lib/journal-view.ts`, `hooks/{use-note-list-source,use-mobile}.ts` | src prefix and `src/navigation.tsx` | Internal Link, path and query state dispatch through guarded local navigation |
| `components/{sidebar,sidebar-calendar,sidebar-section,journal-date-picker,feed}.tsx`, `lib/checklist-progress.ts`, `lib/client/notes-view.ts` | src prefix | DayPicker uses local calendar dates. Journal data comes from active notes. Feed images resolve through the managed attachment adapter |
| `components/{regular-notes-list,regular-notes-page,smart-folder-navigation,smart-folder-page,note-search}.tsx`, `components/smart-folder-page.module.css` | src prefix | No quota, network availability, or trash expiry states. The Store resolves journal conflicts |
| `components/{delete-note-button,delete-regular-note-button}.tsx` | `src/components/delete-regular-note-button.tsx`, `src/note-delete-confirmation.tsx` | One confirmation and editor flush for journal and ordinary notes |
| `lib/client/{note-tree-drag,note-folders,regular-notes,use-folder-expansion,note-search}.ts`, `lib/{regular-note-tree,regular-note-content,regular-note-display,smart-folders}.ts` | src prefix, `src-tauri/src/store/tree.rs` | The local search path reuses KakDela's Markdown, tag and mention matching. No replica or server outbox |
| `components/{folder-page,folder-note-card-content,folder-filters-control}.tsx`, `lib/{kanban,kanban-preview,folder-filters}.ts`, `lib/client/{kanban,kanban-touch-sensor,use-folder-filters,use-kanban-split-width}.ts` | src prefix | The split pane mounts `src/note-view.tsx`. Device filter preferences stay in the WebView |
| `lib/kanban-service.ts` and folder preference writes | `src-tauri/src/store/tree.rs`, `src-tauri/migrations/005_folder_boards.sql` | SQLite transactions manage ownership, recursive destinations, order, column removal and positions |
| `components/{tasks-page,tasks-list,task-action-dialog,journal-linked-tasks}.tsx`, `components/{tasks.module.css,use-tasks.ts}`, `lib/{task-contract.ts,client/tasks.ts,tasks/markdown.ts,tasks/recurrence.ts}` | src prefix | Preserves source checkboxes and the editor's task bindings. Local invalidation follows committed writes |
| `lib/tasks/{index,service}.ts` | `src/lib/client/tasks.ts`, `src/note-view.tsx`, `src-tauri/src/store.rs`, `src-tauri/migrations/007_checklist.sql` | The parser, binding reconciliation, recurrence arithmetic and subtree transforms feed revision-checked local saves |
| `components/meetings/{meetings-page,meetings-session,meetings-context,meetings-overlays,meeting-overlay,event-detail,meeting-note-picker,calendar-time-zone,calendar-fields,calendar-dialog,calendar-import-dialog}.tsx`, `components/meetings/{calendar-colors.ts,meetings.module.css}` | src prefix | Local calendars and ICS files. Account-based visibility, remote jobs, provider permissions and subscriptions are excluded |
| `components/{meeting-dialog,meeting-event-presentation,meeting-folder-settings}.tsx`, `lib/meetings/{time,ui-time,contract,materialize}.ts`, `lib/calendar/{day-range,event-details,timezone,validation}.ts` | src prefix, `src/journal-meetings.tsx`, `src/calendar-data.ts`, `src-tauri/src/store/meetings.rs` | Original time-zone and occurrence rules. Calendar, series, slot and link writes use migrations 006, 008, 009 and 010 |
| `scripts/{patch-fullcalendar.mjs,LICENSE.fullcalendar}` | same paths | FullCalendar 7.2.0 retains the local resize patch and provides the snap fix upstream |
| `components/{space-switcher,space-settings-dialog}.tsx`, `components/settings/{settings-shell.tsx,general-section.tsx,settings.module.css,sections.ts,settings-help.tsx}`, `lib/client/journal-theme.ts` | src prefix, `src/settings-dialog.tsx` | Workspaces are personal. Plumb keeps language, appearance, date recognition, local backup and restore |
| `app/application.css`, `app/globals.css`, `components/ui/` | `src/shell.css`, `src/styles.css`, `src/tokens.css`, `src/components/ui/` | Imported the applicable selectors, control variants and primitives. `src/workspace-translations.ts` supplies English copy |
| `e2e/{sidebar,sidebar-create-actions,regular-notes-create-actions,regular-notes,folder-preferences,smart-folders,note-search,journal,kanban,tasks,meetings}.spec.ts`, `e2e/visual/ui.spec.ts` | `scripts/smoke-desktop.mjs`, `scripts/workspace-smoke.mjs`, `src/components/regular-notes-list.test.tsx`, `tests/{calendar-view.test.tsx,task-dates.test.ts}` | Adapted interactions, fixtures and assertions. Desktop tests check visible state and IPC results instead of authentication, URLs, network responses or leases |

### Workspace isolation

The reference contracts in `docs/spaces.md`, `docs/note-connections.md` and `docs/meetings.md` also apply to local workspaces. KakDela’s `components/meetings/calendar-fields.tsx` supplies the multi-select in the creation, settings and file import dialogs. `components/meetings/event-detail.tsx` and `meeting-note-picker.tsx` supply the materials selector. Plumb keeps each component under `src/components/meetings/`. `src-tauri/migrations/010_workspace_links.sql`, `src-tauri/src/store/meetings.rs` and `src-tauri/src/store/tree.rs` handle calendar visibility and the identity of moved notes locally. No account or participant permissions are needed.

The former navigation, calendar grid and separate task board are removed. This includes `src/{journal-navigation,note-list-actions,calendar,calendar-form,task-board}.tsx`, `src/task-dates.ts`, `src/{meetings,tasks}.css` and the matching inline views in `src/app.tsx`. The native API no longer creates independent board tasks. Legacy table contents are retained only for data preservation.
