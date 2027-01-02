# KakDela migration

Source reviewed at `3352679a0c42151764ebebb6d788dff994d4bc78` (3.1.1). KakDela uses a Next.js App Router frontend and API, React, Tailwind and shadcn components, a product-owned Crepe-derived Markdown editor, Prisma/PostgreSQL projections and canonical note storage backed by object storage. The existing Android wrapper hosts the web app. Product write paths include sessions, editing leases, entitlement checks, HTTP retries and background repair.

## Stage 6.1 · Closing the migration

The owner chose to end the dedicated migration after independent acceptance of stage 6.1 and inclusion in `main`. This is the review candidate for Plumb **0.20.0**, schema **28**, based on [PR 29](https://github.com/Rutboy/plumb/pull/29) at [addff7c](https://github.com/Rutboy/plumb/commit/addff7c1d969bf03e050e80a080fb35e7e646528). Confirm the merged tree and its CI and CodeQL results after integration. No release is part of this decision.

The [final inventory](product-parity-audit.md) preserves the source and local outcome for each of 278 capabilities. 70 match the reference and 164 use approved local adaptations. D16 and D17 retain their local contract. Unlike KakDela’s [retention worker](https://github.com/Rutboy/kakdela/blob/3352679a0c42151764ebebb6d788dff994d4bc78/scripts/run-image-gc-worker.ts), Plumb uses a user-confirmed [native transaction](storage.md#managed-storage-and-cleanup). A missing historical digest permits accounting but prevents deletion.

| Disposition after acceptance | Scope and next decision |
|---|---|
| Plumb stabilization | Keep I07, R09 and M43–M45 open along with platform checks and defects in the [release register](release-validation.md#plumb-stabilization). Closing the migration carries these obligations forward. |
| Independent product decisions (19) | L02–L03, I04, S01–S14 and S17–S18. Decide scope, trust and cost separately for cross-workspace templates, remote images, Polza.ai, sync, collaboration, publishing, guest access, mobile and shared processing. Reference availability alone creates no commitment. |
| Excluded (17) | D18 and X01–X16. Leave replica reset, accounts, billing, ads, website and hosted operations outside the migration. |
| Optional or deferred (3) | W14 welcome entry, W15 starter template and S15 closed-app processing belong to the independent roadmap only. |

## Stage 6 · Local product

| Outcome | KakDela | Plumb |
|---|---|---|
| F07 | `lib/client/background-media.ts`, `lib/client/media-upload-queue.ts`, `components/background-media-status.tsx`, `e2e/editor-upload-lifecycle.spec.ts` | [Background media](../src/lib/editor/background-media.tsx), [note editor](../src/note-view.tsx) and [transfer](../src/lib/editor/kakdela-editor/media-transfer.ts). Audio and file blocks show progress inline while the source note is open. Cancelling leaves no banner. Retain the source editor and show background progress while navigating. Require durable save before success. |
| L04 | `lib/space.ts` | [Name key](../src/lib/space.ts) plus [transactional mutation](../src-tauri/src/store.rs). Preserve older duplicate keys and allow a manual rename. |
| D16 | `components/settings/storage-section.tsx` and `space-storage-section.tsx` | [Local statistics](../src/components/settings/storage-section.tsx) show managed logical bytes and volume availability. Shared files count once. No account quota. |
| D17 | File retention and cleanup after last use | [Native cleanup](../src-tauri/src/store/storage.rs) requires an explicit confirmation, a current reference check and a verified managed file. No account or scheduled sweep. |

[Stage 5 external acceptance](release-validation.md#owner-decision-after-stage-53) remains open independently of these changes. The [full matrix](product-parity-audit.md) preserves the optional, deferred and excluded items.

## Stage 1 · Notes, tasks and connections

The reference is KakDela 3.1.1 at the revision above. The clean Plumb 0.15.0 checkout started at 03161a0cd3c1828da8d7fcae19091c2dd9773951. Its only addition to upstream main 1e451492f0c2c880c508bd6aeff6a17d8ae172ec was the [product audit](product-parity-audit.md).

| Flow | KakDela source and assertions | Plumb implementation and local boundary |
| --- | --- | --- |
| N25 | components/use-note-connections.tsx, lib/client/note-connections.ts, lib/symbol-search.ts, lib/editor/kakdela-editor/connections/connections.test.ts | src/note-view.tsx, src/lib/client/note-search.ts and the ported connections plugin. Use the local snapshot for text suggestions and the existing search event for activation. No membership query. |
| T15 | lib/editor/kakdela-editor/feature/list-item/tasks.ts, e2e/tasks.spec.ts, docs/tasks.md | Same editor path under src, src/autosave.ts, src/lib/client/tasks.ts and tests/task-dates.test.ts. WebView2 adds a CF_HTML fragment envelope. The mounted editor retains detached entries instead of a server task table. |
| E22 | components/note-conflict-dialog.tsx, e2e/editor-conflict-recovery.spec.ts | src/components/note-conflict-dialog.tsx, src/note-view.tsx, src/platform.ts, src/recovery.ts, tests/parity-conflict.test.tsx. The same comparison, defer and reconfirm interactions use English and Russian labels for a draft and saved text. SQLite revisions, history and recovery copies replace the remote baseline and leases. |
| L01 | lib/internal-note-links.ts and its tests, lib/editor/date-link-plugin.ts | src/lib/internal-note-links.ts, src/app.tsx, src/note-view.tsx and tests/workspace-recovery.test.tsx. Local workspace validation and navigation generations replace web routing. |
| L05 | lib/note-folder-service.ts, lib/connections-rename.ts, lib/connections-rename.integration.test.ts | src/components/journal/shared/journal-controller.tsx, src/lib/connections-rename.ts, src/platform.ts, src-tauri/src/store.rs and store/tree.rs, tests/wiki-rename-save.test.ts. A single SQLite transaction replaces the background worker and editing leases. |

The native checks are in [parity.rs](../src-tauri/src/tests/parity.rs) and [parity-smoke.mjs](../scripts/parity-smoke.mjs). See [the desktop protocol](build.md#stage-1-parity) and [storage](storage.md#commits-and-interruption).

**Stage 1.1 · Plumb 0.16.0.** Starting at `c3bbf12333d45622282b150cdc90ff9703693a13`, keeping an edited source after a folder rename could save the old path under the correct UUID. The Windows test reproduced this after a second rename and explicit reconfirmation. The local adaptation combines E22 and L05 at the existing choice in `src/note-view.tsx`. [The path planner](../src/lib/connections-rename.ts) matches original and draft targets within their UUID, preserves the local alias and uses the selected title in the current workspace catalogue. The optional save token in `src/model.ts` and `src-tauri/src/model.rs` lets the store reject a racing tree write even when the saved writer has removed the link. No schema or backup change.

The [regressions](../tests/wiki-rename-save.test.ts) cover edited, deleted and reordered links, duplicate titles, GFM and nested moves. Windows WebView2 exercised all five rows, including both conflict choices, restart and actual Markdown downloads. The macOS application and system clipboard still need the manual protocol above. [Audit §6.1](product-parity-audit.md#61-статус-технической-и-ручной-проверки) separates stage 2 readiness from release acceptance.

## Stage 2 · Moving notes

KakDela 3352679a0c42151764ebebb6d788dff994d4bc78 → Plumb starting at 59a2a1c6c655ffee4cc1b34ff12f170b2c845f0b. [Design, format and limits](transfer.md) and [test protocol](build.md#stage-2-transfer).

| Reference | Plumb and reason for adaptation |
| --- | --- |
| components/settings/data-transfer-actions.tsx, components/import-dialog.tsx | src/components/settings/data-transfer-actions.tsx and src/settings-dialog.tsx retain the two actions, drop area, picker buttons, confirmation and result phases. Local space mapping and a separate backup group replace viewer roles and payment checks. |
| lib/note-import.ts, lib/import/markdown.ts, lib/import/worker.ts, lib/import/zip.ts, lib/note-files/markdown.ts | src/lib/transfer.ts and transfer-markdown.ts use source positions, date rules and the journal divider. src-tauri/src/transfer.rs and store/transfer.rs replace upload jobs with native tickets, staging, SQLite and receipts. The actual portable file projection drops the block title, so restore the editor marker. |
| app/api/export/route.ts, lib/export.ts | src/lib/transfer.ts allocates names before rewriting a read snapshot. Native ZIP streams originals from managed storage. An optional versioned index retains placement and bound destinations missing from KakDela's ZIP. |
| lib/client/note-pdf.ts, e2e/note-pdf.spec.ts | src/lib/client/note-pdf.ts and src/note-view.tsx capture the live presentation synchronously. Local WebView layout and src/lib/client/pdf-document.ts replace lib/pdf/render.ts and hosted Chromium. See the [PDF tradeoffs](transfer.md#local-pdf). |
| e2e/import.spec.ts, e2e/journal.spec.ts | tests/transfer.test.ts, scripts/transfer-smoke.mjs and native transfer tests exercise file classification, day merges, real exported data and failures. Hosted accounts, quota and grants have no local equivalents. |

**Stage 2.1** began on clean Plumb 0.17.0 at ca57fe1ce1e392901073f1506081ace5846dc13d. Main was 59a2a1c6c655ffee4cc1b34ff12f170b2c845f0b. The reference stayed at 3352679a0c42151764ebebb6d788dff994d4bc78. The same paths above implement TXT decoding, the blank-source guard from lib/import/worker.ts, Journal append and warnings for ambiguous escaping from lib/images/markdown.ts. The [stored ZIP profile](transfer.md#limits-and-integrity) supports larger local transfers while retaining the compressed-input limits. See [acceptance evidence](build.md#stage-21-acceptance).

**Stage 2.2** started with clean Plumb 0.17.0 at ca9b2d75d8fc7e3c60e6bc91806d2929c88b4745. GitHub main and the read-only KakDela checkout still matched the revisions above. KakDela lib/export.ts streams notes and shared media. The local equivalent uses src/lib/transfer.ts, src/platform.ts, src-tauri/src/transfer.rs and src-tauri/src/store/transfer.rs for [paged metadata, relative paths and transactional import](transfer.md#limits-and-integrity). src/lib/transfer-image.ts checks original dimensions separately from byte transfer. The allowlist in lib/client/note-pdf.ts maps to src/lib/client/pdf-document.ts. The standalone app requires explicit external addresses because the WebView's base URL belongs to the local application. The follow-up to a56e9d3 separates body bytes from identity and path planning, including forward references and day merges. src-tauri/src/store.rs, src-tauri/src/lib.rs and src/platform.ts also split large workspace reads after reimport. [Stage acceptance](build.md#automated-transfer-acceptance) passed. Interactive macOS checks remain due before release.

## Stage 4 · Chat search

Plumb 0.18.0 at [6963ba9](https://github.com/Rutboy/plumb/commit/6963ba98e7659aaf296ed5072764eab7c05a8912) and KakDela 3.1.1 at the revision above. The existing composer, scope switcher and source navigation serve these reads. The [tool contract](architecture.md#structured-chat-search) documents local adaptations.

| Scenario | KakDela source and assertions | Plumb implementation and checks |
| --- | --- | --- |
| C13, C14 | `lib/tools/find-entities{,-contracts,.integration.test}.ts`, `docs/entity-tools.md` | [Query](../src-tauri/src/store/work.rs), [selection](../src-tauri/src/store/work/selection.rs), [date and page tests](../src-tauri/src/store/work/tests.rs). Nullable [source dates](storage.md#ordinary-note-dates) and [ZIP metadata](transfer.md#format-and-recovery) preserve provenance. Jiff and SQLite replace server date utilities and PostgreSQL. |
| C16 | `lib/tools/structure{,-queries,.integration.test}.ts` | [Occurrences](../src-tauri/src/store/work/connections.rs) and [tests](../src-tauri/src/store/work/connections/tests.rs). Live Markdown and local bindings replace ConnectionOccurrence and remote storage reads. |
| C18, C21 | `lib/tools/tasks-queries.ts`, `tasks.integration.test.ts`, `work-context-contracts.ts`, `work-aggregate{,.integration.test}.ts` | [Board and period fixtures](../src-tauri/src/store/work/tests.rs). Local folder preferences and active notes replace membership joins. Counts use the filtered stream before pagination. |
| Routing, replay and sources | `lib/ai/chat/orchestrator.ts` | [Native routing](../src-tauri/src/ai/chat/routing.txt), [loopback checks](../src-tauri/src/ai/chat/tests/search_acceptance.rs) and [Windows upgrade protocol](build.md#chat-search-upgrade-on-windows). Scripted model outputs verify orchestration. Live model selection remains outside this protocol. |

### Stage 4.1 · Live columns

At [7b5f85d](https://github.com/Rutboy/plumb/commit/7b5f85d58f9a2179d8527ee2c75a41494ab3342b), ordinary task reads could project a saved position directly. Only structured reads checked the current mode. The older grouping path also converted a missing column to an empty string. The shared [native query](../src-tauri/src/store/work.rs) now resolves the current board before joining positions. This is a read-only correction within 0.19.0. No migration or backfill is required. The stale continuation check in `lib/tools/work-context.integration.test.ts` also applies to Plumb's original document and work context pages. A numeric offset alone did not bind those pages to a revision. The bounded path now reuses the structured cursor checks.

At the same KakDela revision, `lib/tools/tasks-{contracts,queries}.ts` and `work-context.ts` distinguish ordinary tasks from `BOARD_TASKS`. Only `work-aggregate.ts` adds zero-weight columns for notes. [Selection](../src-tauri/src/store/work/selection.rs) implements both contracts using the local checklist and folder preferences. Plumb keeps the existing unavailable response for a stale or inaccessible column filter to avoid disclosing its identity or claiming a verified zero. Task pages follow the reference order by effective date and task ID before the limit, including work context. [Calendar access tests](../src-tauri/src/ai/chat/tests/calendar_access.rs) cover historical links in mixed task and meeting answers under current grants and after revocation. [Routing](../src-tauri/src/ai/chat/routing.txt) and [review](../src-tauri/src/ai/chat/review.txt) distinguish missing placement from board membership.

## Stage 5 · external integrations

The comparison uses KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`
and Plumb 0.19.0 after [PR 26](https://github.com/Rutboy/plumb/pull/26),
with a focused retest on 0.19.1.
The following boundaries determine which comparisons are meaningful.

| KakDela source | Plumb path | Evidence to compare |
|---|---|---|
| `lib/ai/provider-registry.ts`, `lib/ai/speech-provider.ts`, `lib/ai/chat/{provider,web-search-provider}.ts` | `src-tauri/src/ai/{transport,speech,chat/provider,chat/web}.rs` | Use the same model, request format, operation and synthetic input. Compare actual dispatches, accepted results and failures. The library vault replaces account credential storage. |
| `lib/ai/chat/memory-decision.ts`, `lib/memory/service.ts` | `src-tauri/src/ai/chat/memory/` | Compare fact scope, receipt, source validity and subsequent recall across PostgreSQL and SQLite. A library replaces the account for preferences. WORK remains scoped to the authorized workspace. |
| `lib/meeting-calendars/ics/worker.ts`, `lib/calendar/caldav/write-service.ts` | `src-tauri/src/subscriptions/`, `src-tauri/src/store/caldav/writes.rs` | Exercise the desktop scheduler while Plumb is running. Confirm the remote state independently of the local projection, including after a lost response. |

KakDela separates proof selection in `lib/ai/chat/claim-support.ts` from
memory receipts in `lib/ai/chat/memory-feedback.ts`. On desktop the Rust
answer route can receive a proof envelope followed by the answer to an
independent task. Version 0.19.1 filters that prefix before rendering the
answer and receipt.
For 5.1 and 5.2 the reference remains 3352679. Its `lib/memory/service.ts` (lines 363–390) overlays supplied attributes and requires one occurrence of the old value. The [native write path](../src-tauri/src/ai/chat/memory/write.rs) checks stored attributes, previous values, evidence and disjoint spans against the original text. A proposed previous value is never arbitrary permission to rewrite a span. The [literal path](../src-tauri/src/ai/chat/memory/replacement.rs) handles an untyped assignment only with a unique, user-bound label and value. This accommodates older unstructured WORK facts without extending Memory V1. [Clarification](../src-tauri/src/ai/chat/memory/clarification.rs) adapts `lib/memory/clarification.ts` to local revisions and the library stamp. The tool decision remains with the model. The SQLite transaction and local operation receipt replace the server transaction and response.

[Chat review](../src-tauri/src/ai/chat/provider.rs) adapts `lib/ai/chat/evidence-review.ts` and `claim-support.ts` to issued, replayable evidence. Source selections, prose review and checked calculations use the existing bounded response loop. [Stage 5.2](release-validation.md#stage-52-stabilization) records which changes supersede the earlier results.

KakDela `lib/calendar/caldav/write-service.ts` and `write-policy.ts` require a strong tag when reading back a write. The [desktop writer](../src-tauri/src/subscriptions/accounts/writer.rs) can also verify a creation as read-only under the [restricted protocol](meetings-parity.md#запись-в-яндекс-календарь-и-caldav). The server may discard the client proof and add owner metadata. Only a verified first Yandex 201 with matching independent reads and supported fields can use the separate comparison. Existing-event mutations retain the original validator policy.

See the [stage 5.1 evidence](release-validation.md#stage-51-external-integrations) and the original stage 5 record below it.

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
| Workers | Exclude hosted import queues, hosted calendar sync, server AI workers, S3 repair/GC, policy and payment workers | Synchronous local transactions, retryable file operations and bounded ICS expansion |
| AI | Port editor text, audio, Chat, voice input, optional web search, saving replies, workspace reads, actions, attachments and memory | OpenAI and OpenRouter through the local native boundary |
| Later | Library sync and collaboration | Deferred |
| Tests | Reuse pure editor/Markdown/task tests and add local scenarios | Keep cloud API, entitlement, server integration and provider tests with KakDela |
| Licenses | Preserve upstream notices and review dependency metadata | Plumb source uses [AGPL-3.0-only](../LICENSE). The [third-party notices](../THIRD_PARTY_NOTICES.md) document upstream material. |

## Meetings

The [local meetings parity matrix](meetings-parity.md) compares KakDela 3.1.1 with the
0.15.0 implementation across all six stages. See the [calendar architecture](architecture.md#calendar-sources) and
[local storage contracts](storage.md#meetings-and-materials). The earlier workspace
port below describes its original scope.

### Stage 6 · calendar consent and local rule replacement

Reference [KakDela 3.1.1](https://github.com/Rutboy/kakdela/tree/3352679a0c42151764ebebb6d788dff994d4bc78). Plumb started at 0.14.0, `56115c3615dcc584eef7731a4cc9127f6f95d313`.

| KakDela | Plumb | Desktop adaptation |
| --- | --- | --- |
| `components/calendar-ai-access.tsx`, `components/calendar-settings.tsx` | `src/components/calendar-ai-access.tsx`, `src/components/calendar-settings.tsx` | Inline R5 control in both connection dialogs, native settings IPC, English and Russian copy |
| `lib/calendar/{ai-access,ai-access-policy}.ts`, `lib/tools/meetings-queries.ts`, `lib/ai/chat/meetings.ts` | `src-tauri/src/store/{caldav,work}.rs`, `src-tauri/src/ai/chat/{context,provider,actions}.rs`, migration 26 | SQLite and device authorization replace actor sessions, legal records and server generations. External coverage stays partial |
| `lib/meetings/service.ts`, `components/meeting-dialog.tsx`, `components/meetings/event-detail.tsx` | `src-tauri/src/store/{ics,meetings}.rs`, corresponding components under `src/` | Explicit replacement preserves native day identity and file deduplication. A collision rolls back |

Stage 6.1 starts at `f5ed6e7` with the same reference. `lib/tools/meetings.ts`, `lib/ai/chat/calendar-access.ts` and `components/chat/calendar-access-notice.tsx` map to `src-tauri/src/store/work.rs`, `src-tauri/src/ai/chat/{context,provider}.rs` and the corresponding Plumb notice. Device scope replaces server policy. Unavailable targets have no identifying hint. `nativeSeriesData` and the recurrence branch in `lib/meetings/service.ts` map to `src-tauri/src/store/ics.rs`. The chosen exception retains exact time. See the [collision comparison](meetings-parity.md#чат-и-импортированные-серии).

### Stage 5 · conditional CalDAV writes

Reference [KakDela 3.1.1](https://github.com/Rutboy/kakdela/tree/3352679a0c42151764ebebb6d788dff994d4bc78). Plumb started at `6e156c736b74f28348c1798a742bed6289f362a9`, version 0.13.0 and schema 24.

| KakDela source | Plumb destination | Desktop adaptation |
| --- | --- | --- |
| `components/meeting-dialog.tsx`, `components/meetings/{meetings-page,meetings-overlays,event-detail}.tsx` and `components/calendar-settings-view.tsx` | Same paths under `src/`, `src/platform.ts` and `src/model.ts` | Existing R19 overlays and drag rollback use typed Tauri intents and localized status messages. Both settings entry points share capability labels. |
| `lib/calendar/caldav/{write-ical,write-timezone,projection}.ts` | `src/lib/calendar/caldav/`, `src/lib/calendar/ics/engine.ts` and `src-tauri/src/store/ics_engine.rs` | QuickJS uses Jiff for IANA offsets. The read adapter owns floating keys. Server-only runtime dependencies stay outside the bundle. |
| `lib/calendar/caldav/{source,write-policy,transport,write-service}.ts` | `src-tauri/src/subscriptions/{dav,transport,accounts/writer}.rs` | Native TLS, workspace membership, account revision and vault replace server sessions and membership roles. |
| `lib/calendar/{write-operations,restore-settlement}.ts` | `src-tauri/src/store/caldav/writes.rs`, `src-tauri/src/media.rs` and migration 25 | SQLite and the existing per-provider loop replace hosted workers. Retry regenerates identical bytes from the open draft. No portable private intent or offline queue. |
| `lib/calendar/caldav/write.integration.test.ts` | `src-tauri/src/{subscriptions/accounts/tests,tests/caldav}.rs` and `src/lib/calendar/caldav/write-ical.test.ts` | Loopback TLS, device secrets and disposable libraries exercise the desktop boundary. Provider acceptance remains separate. |

### Stage 4 · Yandex and CalDAV reads

Reference [KakDela 3.1.1](https://github.com/Rutboy/kakdela/tree/3352679a0c42151764ebebb6d788dff994d4bc78). Plumb started at 0.12.0, `73a40377826a91d3549157b708c029dd58ff08df`.

| KakDela | Plumb | Desktop adaptation |
| --- | --- | --- |
| `components/calendar-settings{,-view}.tsx`, `components/meetings/{meetings-context,meetings-overlays,calendar-dialog}.tsx` | Same paths under `src/`, `src/settings-dialog.tsx` | Both entry points use CalendarSettingsView. The controller replaces authenticated routes with typed native calls, preserves the folder preference and omits sharing, AI grants and legal controls. |
| `lib/calendar/{caldav/source,caldav/transport,caldav/server-url,caldav/write-policy,https-transport,yandex/config,generic/config,registry,service}.ts` | `src/platform.ts`, `src-tauri/src/subscriptions/{accounts,dav,transport}.rs` | The WebView has no DAV network access. Rust pins a socket before authentication, limits XML and validates multistatus responses. Only capabilities cross into storage. |
| `lib/meetings/{provider-schedule,sync,apply-projection}.ts`, `lib/calendar/caldav/ical.ts` | `src-tauri/src/{subscriptions,store/caldav,store/ics_engine}.rs`, migration 23, `src/lib/calendar/{ics/engine,caldav/ical}.ts` | SQLite windows, revisions, the local scheduler and the isolated RFC engine replace server actors, leases and projection jobs. |
| `components/calendar-settings.test.tsx`, `lib/calendar/caldav/source.test.ts` | `src/components/calendar-settings.test.tsx`, `src-tauri/src/{subscriptions/accounts/tests,subscriptions/wire,tests/caldav}.rs`, `scripts/{meetings-smoke,smoke-desktop}.mjs` | Synthetic controllers, authenticated local TLS fixtures and disposable WebView2 libraries exercise read contracts. Token refresh, server grants and write tests stay with KakDela. |

### Stage 4.1 · inventory and access recovery

Plumb `48a79bb067593b14605aa092bcee2b7cd1ab5fb2`, version 0.13.0, uses the same KakDela revision as stage 4. The application version remains unchanged.

| KakDela reference | Plumb implementation | Local adaptation |
| --- | --- | --- |
| `lib/meetings/{sync,apply-projection,provider-schedule}.ts`, `lib/meeting-calendars/access.ts` | `src-tauri/src/{store/caldav,subscriptions/accounts,media}.rs`, migration 24 | Complete discovery reconciles even unclaimed calendars. Native scheduling replaces server leases. SQLite access epochs and retained slots preserve personal notes and offline reads. |
| `lib/calendar/caldav/{source,write-ical}.ts` | `src-tauri/src/{subscriptions/dav,store/ics_engine}.rs`, `src/lib/calendar/ics/engine.ts` | Read-side timezone discovery and parsing. Conditional writes use the separate writer described above. |
| `components/calendar-settings-view.tsx`, meeting overlays and Journal | `src/components/{calendar-settings-view,calendar-sync-status,meetings/calendar-dialog,meetings/meetings-session}.tsx` | Shared status copy separates access, selection, last period update and range freshness. |
| `lib/meetings/{range,v2}.integration.test.ts`, `lib/calendar/caldav/write.integration.test.ts` | `src-tauri/src/{tests/caldav,tests/reliability,subscriptions/accounts/tests}.rs`, `src/components/calendar-settings.test.tsx` | TLS responses, restored libraries and multiple local workspaces replace server grants and roles. |

### Stage 3 · ICS subscriptions

Reference [KakDela 3.1.1](https://github.com/Rutboy/kakdela/tree/3352679a0c42151764ebebb6d788dff994d4bc78), R2 FigCraft `1a21458b18b`, Plumb 0.11.0 at `6d190843134748312979e24948ab798ae25db71c`.

| KakDela | Plumb | Desktop adaptation |
| --- | --- | --- |
| `components/meetings/{meetings-context,meetings-overlays,calendar-dialog,calendar-import-dialog,event-detail}.tsx`, `use-calendar-import-job.ts` | Same paths under `src/`, `src/{platform,model}.ts` | R2 menu, URL input, preview, replacement, settings and recovery use the local receipt and workspace controller. No account or sharing revocation. |
| `lib/meeting-calendars/ics/{url,transport,worker,subscriptions,crypto}.ts`, `lib/calendar/{https-transport,caldav/server-url}.ts` | `src-tauri/src/{subscriptions,subscriptions/transport,ai/mod}.rs` | The single native scheduler replaces server leases. A library-scoped OS vault and random handles replace server encryption. |
| `lib/meeting-calendars/ics/{parser,materialize,publication,projection}.ts`, `lib/calendar/caldav/ical.ts` | `src/lib/calendar/{ics,caldav}/`, `src-tauri/src/store/{ics,ics_engine,subscriptions,work}.rs`, migration 22 | Strict parsing, identity reconciliation and source filtering share the file engine and event tables. Chat excludes the source before projection. |
| `lib/meeting-calendars/ics/{transport.test,jobs.integration.test}.ts`, `components/meetings/calendar-import-dialog.test.tsx` | Rust transport tests, `src-tauri/src/tests/{subscriptions,reliability}.rs`, dialog tests and `scripts/{calendar-import,meetings}-smoke.mjs` | Synthetic HTTP responses, isolated credentials, WebView2 restarts and SQLite rollback exercise local boundaries. |

### Stage 2 · file import

Reference [KakDela 3.1.1](https://github.com/Rutboy/kakdela/tree/3352679a0c42151764ebebb6d788dff994d4bc78) and Plumb 0.10.1 at `2851a4d419f3bda1ad72c95bebfcbe7f1146ce2a`. The Plumb dependency updates after `32d5cd2` are retained.

| KakDela | Plumb | Desktop adaptation |
| --- | --- | --- |
| `docs/design/meetings-calendar-import.md`, `design/figcraft/meetings-calendar-import.figcraft`, `components/meetings/{calendar-import-dialog.tsx,use-calendar-import-job.ts,calendar-fields.tsx,meetings.module.css}` | `src/components/meetings/` | R2 file states, SettingsHelp, Spinner, Select and existing workspace controls. Keep the local entry point, 32 MiB limit, RU/EN copy, native picker and drop tickets. Subscription UI shares this dialog in stage 3. |
| `lib/meeting-calendars/ics/{parser,limits}.ts`, `lib/calendar/caldav/{ical,recurrence,timezone}.ts`, `lib/calendar/time-basis.ts` | `src/lib/calendar/{ics,caldav}/`, `src/lib/calendar/time-basis.ts`, `src-tauri/src/store/ics_engine.rs` | The same recurrence iterator runs offline. Jiff supplies IANA offsets to QuickJS. Rust supplies SHA-256. The old eager `src/calendar-data.ts` importer was retired. |
| `lib/meeting-calendars/ics/{jobs,publication,materialize,retention}.ts` and `lib/meetings/{materialize,service,read}.ts` | `src-tauri/src/store/{ics,meetings,work}.rs`, `src-tauri/src/ai/chat/context.rs`, migration 21, `src/platform.ts` and `src/model.ts` | SQLite receipts and transactions replace actor, worker and lease infrastructure. Native rules and file rules share events. The file rule can be explicitly replaced, stopped or deleted. Editing one occurrence leaves the original rule intact. |
| `components/meetings/calendar-import-dialog.test.tsx`, `lib/meeting-calendars/ics/parser.test.ts` and integration tests for jobs/publication, `e2e/meetings-p5.scenario.ts` | `src/components/meetings/calendar-import-dialog.test.tsx`, `src/lib/calendar/ics/parser.test.ts`, `src-tauri/src/tests/calendar_import.rs`, `scripts/{meetings,workspace,calendar-import}-smoke.mjs` | Local IPC and temporary libraries exercise replay, recovery, cancellation and conflicts. Provider accounts and billing remain outside Plumb. |

## Desktop workspace port

The [editor regression audit](editor-audit.md) maps the additional KakDela test sources to the Windows desktop harness and records the local integration fixes in 0.2.1.

The [workspace acceptance report](workspace-audit.md) covers the follow-up checks, test mappings and local fixes for 0.2.2.

The reference was the clean KakDela 3.1.1 checkout at `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb started at `8e3a89afa81fe18dfb950bcd41396b53900f7aa1` (0.1.3), also clean.

### Source map

For paths in the first column with a **src prefix** destination, prepend `src/` to each KakDela path. Components retain their file names. Shared editor and product controls already in Plumb remain the integration points.

| KakDela source | Plumb destination | Local boundary |
| --- | --- | --- |
| `components/journal/desktop/{desktop-journal-shell,desktop-navigation}.tsx`, `components/journal/mobile/mobile-navigation.tsx`, `components/journal/shared/{experience.ts,journal-controller.tsx}` | src prefix and `src/app.tsx` | Window lifecycle, save guard, local snapshots and in-memory view paths replace the web session and routes |
| `components/navigation/{journal-navigation-state,journal-context,navigation-regions,navigation-button,tooltip-button}.tsx`, `use-navigation-flyout.ts`, `navigation.module.css`, `journal-navigation.css` in the same folder | src prefix | Chat was added in the Chat port below. Account, plan and advertising controls are excluded. The compact navigation uses the Plumb icon |
| `lib/app-view.ts`, `lib/journal-view.ts`, `hooks/{use-note-list-source,use-mobile}.ts` | src prefix and `src/navigation.tsx` | Internal Link, path and query state dispatch through guarded local navigation |
| `components/{sidebar,sidebar-calendar,sidebar-section,journal-date-picker,feed}.tsx`, `lib/checklist-progress.ts`, `lib/client/notes-view.ts` | src prefix | DayPicker uses local calendar dates. Journal data comes from active notes. Feed images resolve through the managed attachment adapter |
| `components/{regular-notes-list,regular-notes-page,smart-folder-navigation,smart-folder-page,note-search}.tsx`, `components/smart-folder-page.module.css` | src prefix | No quota, network availability, or trash expiry states. The Store resolves journal conflicts |
| `components/{delete-note-button,delete-regular-note-button}.tsx` | `src/components/delete-regular-note-button.tsx`, `src/note-delete-confirmation.tsx` | One confirmation and editor flush for journal and ordinary notes |
| `lib/client/{note-tree-drag,note-folders,regular-notes,use-folder-expansion,note-search}.ts`, `lib/{regular-note-tree,regular-note-content,regular-note-display,smart-folders}.ts` | src prefix, `src-tauri/src/store/tree.rs` | The local search path reuses KakDela's Markdown, tag and mention matching. No replica or server outbox |
| `components/{folder-page,folder-note-card-content,folder-filters-control}.tsx`, `lib/{kanban,kanban-preview,folder-filters}.ts`, `lib/client/{kanban,kanban-touch-sensor,use-folder-filters,use-kanban-split-width}.ts` | src prefix | The split pane mounts `src/note-view.tsx`. Device filter preferences stay in the WebView |
| `lib/kanban-service.ts` and folder preference writes | `src-tauri/src/store/tree.rs`, `src-tauri/migrations/005_folder_boards.sql` | SQLite transactions manage ownership, recursive destinations, order, column removal and positions |
| `components/{tasks-page,tasks-list,task-action-dialog,journal-linked-tasks}.tsx`, `components/{tasks.module.css,use-tasks.ts}`, `lib/{task-contract.ts,client/tasks.ts,tasks/markdown.ts,tasks/recurrence.ts}` | src prefix | Preserves source checkboxes and the editor's task bindings. Local invalidation follows committed writes |
| `lib/tasks/{index,service}.ts` | `src/lib/client/tasks.ts`, `src/note-view.tsx`, `src-tauri/src/store.rs`, `src-tauri/migrations/007_checklist.sql` | The parser, binding reconciliation, recurrence arithmetic and subtree transforms feed revision-checked local saves |
| `components/meetings/{meetings-page,meetings-session,meetings-context,meetings-overlays,meeting-overlay,event-detail,meeting-note-picker,calendar-time-zone,calendar-fields,calendar-dialog,calendar-import-dialog}.tsx`, `components/meetings/{calendar-colors.ts,meetings.module.css}` | src prefix | Local calendars, ICS files and read-only subscriptions. Account-based visibility, remote jobs and provider permissions are excluded |
| `components/{meeting-dialog,meeting-event-presentation,meeting-folder-settings}.tsx`, `lib/meetings/{time,ui-time,contract,materialize}.ts`, `lib/calendar/{day-range,event-details,timezone,validation}.ts` | src prefix, `src/journal-meetings.tsx`, `src/calendar-data.ts`, `src-tauri/src/store/meetings.rs` | Original time-zone and occurrence rules. Calendar, series, slot and link writes use migrations 006, 008, 009 and 010 |
| `scripts/{patch-fullcalendar.mjs,LICENSE.fullcalendar}` | same paths | FullCalendar 7.2.0 retains the local resize patch and provides the snap fix upstream |
| `components/{space-switcher,space-settings-dialog}.tsx`, `components/settings/{settings-shell.tsx,general-section.tsx,settings.module.css,sections.ts,settings-help.tsx}`, `lib/client/journal-theme.ts` | src prefix, `src/settings-dialog.tsx` | Workspaces are personal. Plumb keeps language, appearance, date recognition, local backup and restore |
| `app/application.css`, `app/globals.css`, `components/ui/` | `src/shell.css`, `src/styles.css`, `src/tokens.css`, `src/components/ui/` | Imported the applicable selectors, control variants and primitives. `src/workspace-translations.ts` supplies English copy |
| `e2e/{sidebar,sidebar-create-actions,regular-notes-create-actions,regular-notes,folder-preferences,smart-folders,note-search,journal,kanban,tasks,meetings}.spec.ts`, `e2e/visual/ui.spec.ts` | `scripts/smoke-desktop.mjs`, `scripts/workspace-smoke.mjs`, `src/components/regular-notes-list.test.tsx`, `tests/{calendar-view.test.tsx,task-dates.test.ts}` | Adapted interactions, fixtures and assertions. Desktop tests check visible state and IPC results instead of authentication, URLs, network responses or leases |

### Workspace isolation

The reference contracts in `docs/spaces.md`, `docs/note-connections.md` and `docs/meetings.md` also apply to local workspaces. KakDela’s `components/meetings/calendar-fields.tsx` supplies the multi-select in the creation, settings and file import dialogs. `components/meetings/event-detail.tsx` and `meeting-note-picker.tsx` supply the materials selector. Plumb keeps each component under `src/components/meetings/`. `src-tauri/migrations/010_workspace_links.sql`, `src-tauri/src/store/meetings.rs` and `src-tauri/src/store/tree.rs` handle calendar visibility and the identity of moved notes locally. No account or participant permissions are needed.

The former navigation, calendar grid and separate task board are removed. This includes `src/{journal-navigation,note-list-actions,calendar,calendar-form,task-board}.tsx`, `src/task-dates.ts`, `src/{meetings,tasks}.css` and the matching inline views in `src/app.tsx`. The native API no longer creates independent board tasks. Legacy table contents are retained only for data preservation.

### Default workspace

The reference is KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb moves the account preference to General because the local library has no account. The startup journal uses the library preference, and note recovery takes priority.

| KakDela source | Plumb destination | Adaptation |
| --- | --- | --- |
| `components/settings/account-section.tsx` | `src/components/settings/general-section.tsx` | Reuses the labeled Select, help, pending Save button and inline failure state. English and Russian copy describe Plumb startup. A trigger-width popup wraps long names in compact windows. |
| `components/settings/use-settings-controller.ts`, `components/settings-dialog.tsx` | `src/settings-dialog.tsx`, `src/app.tsx` | Keeps the draft above section navigation, applies it on successful Save and confirms discard on close. The save callback uses the existing typed platform mutation and refreshes the effective preference in place. |
| `docs/spaces.md`, `app/api/account/preferences/route.ts` | `src/model.ts`, `src-tauri/migrations/019_workspace_preferences.sql`, `src-tauri/src/store.rs`, `src-tauri/src/store/tree.rs`, `src-tauri/src/media.rs` | SQLite replaces account membership, HTTP and the replica cache. The store validates that the workspace exists and clears the preference atomically on deletion. Backup and restore use the library's preference and preserve the original workspace. |
| `components/settings-dialog.test.tsx` (Account preferred Space) | `tests/default-workspace-settings.test.tsx`, `tests/workspace-recovery.test.tsx`, `src-tauri/src/tests/workspace_preferences.rs`, `scripts/workspace-smoke.mjs` | Ports wide and compact Save, retry and discard assertions. Exercises the local startup, migration, deletion and backup boundaries with synthetic data. |

## Editor AI and connections

The source is KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb started at 0.2.10, `b28bc27fe907cde5eb1a45dc6dbc5c8ee0290188`. Both checkouts matched remote HEAD and were clean. See [architecture](architecture.md#optional-editor-ai) and [storage](storage.md#ai-connections-and-note-revisions).

| KakDela source | Plumb destination | Adaptation |
| --- | --- | --- |
| `lib/editor/kakdela-editor/feature/ai/{actions,commands,composer,composer-panel,composer-state,context,diff-actions,index,types}`, editor feature loader, toolbar, top bar, AI icon, `theme/common/{ai,diff}.css` | Same paths under `src/`, plus `feature/ai/preview.ts` | Original presets, position marker, scope mapping, composer and review actions. The initial text port localized labels and omitted the recorder. The audio port below restores it. Milkdown 7.26.1 streaming flushes would change the live document and task bindings. Reuse its reducer and commands, display the latest 2,000 characters separately and parse the full candidate on completion. Protect local identities and reject unsafe edits. |
| `components/ai/{composer.tsx,access-offer.tsx,access-offer.module.css}`, `components/settings/ai-section.tsx`, settings controller, `components/markdown-editor.tsx` | Components under `src/`, `src/{note-view,app,settings-dialog}.tsx` | The grouped connection UI uses the local dialog, a transient password field and the OS vault. An access error restores the prompt in the same editor. Explicit retry is required. The later Chat port adds the web search setting. |
| `lib/client/editor-ai.ts`, `lib/ai/{types,credentials,access,errors,token-budget,provider-registry,system-prompt}.ts`, `app/api/ai/text/route.ts` | `src/lib/{client/editor-ai,ai/types}.ts`, `src/platform.ts`, `src-tauri/src/ai/{mod,transport,response}.rs`, `prompt.txt` | Replace Next.js, Prisma and private NDJSON with typed IPC and native HTTPS. Keep the editor prompt with the Plumb product name and separate response formats. The native tokenizer bounds long runs in bytes. Retry only proven pre-admission failures. No Polza, server sessions, billing, workers or DNS routing. |
| Editor `ai.test.ts`, `composer-panel.test.tsx`, shared composer and AI settings tests, provider registry and budget tests | Corresponding frontend tests under `src/`, `src/lib/client/editor-ai.test.ts`, `src-tauri/src/ai/tests.rs`, `scripts/ai-smoke.mjs` | The initial text stage checked for absence of speech controls. Check the separate stream preview and unchanged source, then verify acceptance, undo, identities, interruption, credential isolation and terminal events. Local service tests replace web authorization, entitlements and provider accounting tests. |

## Dictation, audio transcription and summary

Source KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb started at 0.3.0, `0d3345b9285e452127361ddb1986b3896664ce8f`. Both checkouts matched remote HEAD. See [audio architecture](architecture.md#audio-ai) and [storage](storage.md#audio-checkpoints-and-application-receipts).

| KakDela source | Plumb destination | Local boundary |
| --- | --- | --- |
| `components/ai/speech/`, `lib/ai/speech.ts`, `lib/editor/kakdela-editor/feature/ai/{composer-panel,composer,commands,types}`, `theme/common/ai.css` | Same paths under `src/`, `src/lib/client/editor-ai.ts`, `src/note-view.tsx` | Shared recorder, waveform and editor-specific retry and send policy. Localized text and existing native consent. Reusable capture has no chat dependency. |
| `lib/ai/{speech-provider,speech-request}.ts`, `lib/audio/{transcription-media,transcription-provider,transcription-batch}.ts` | `src/platform.ts`, `src-tauri/src/ai/{speech,decode,transport,response}.rs` | Native bounded decoding replaces browser WAV conversion, FFmpeg and server staging. WAV segments avoid extra lossy encoding. Sequential requests bound local CPU, RAM and simultaneous financial exposure. |
| `lib/client/audio-recording-store.ts`, `e2e/audio-concurrency.spec.ts` (KakDela `3352679a`) | `src/lib/client/recording-queue.ts`, `src/local-audio.ts`, `src-tauri/src/recording.rs` and their tests | Preserve serial writes, bounded backlog and confirmed-prefix recovery. Native temporary files replace browser OPFS so the WebView never rebuilds a whole recording for publication. |
| `components/ai/speech/speech-recorder.tsx`, `components/chat/use-chat-speech.ts`, `e2e/editor-ai-speech.spec.ts` (KakDela `3352679a`) | `src/components/ai/speech/use-speech-recorder.ts`, `src/components/chat/use-chat-speech.ts`, `src/lib/client/microphone.ts` | Keep interruption and draft semantics. One window-scoped reservation coordinates all three entry points with native consent and late WebView permission results. |
| `lib/audio/media.ts`, `lib/audio/{media.test.ts,video-upload.integration.test.ts}`, `lib/ai/chat/documents/media-validation*.ts` (KakDela `3352679a0c42151764ebebb6d788dff994d4bc78`) | `src-tauri/src/audio_media.rs`, `media.rs`, `ai/chat/recordings.rs` | Ported track order, actual PCM duration, mono M4A and hostile-input assertions. The native picker/drop and inherited descriptors replace the web upload and server paths. Plumb commits an immutable local attachment before the existing Markdown save and preserves prior Chat waveform manifests. |
| `lib/audio/{transcription-jobs,transcription-worker,transcription-recovery,inference-attempts,summary-jobs,summary-worker,summary-hierarchy,summary-generation,summary-chunks,summary-contract}.ts` | `src-tauri/src/ai/jobs.rs`, `summary.txt`, `src-tauri/migrations/012_audio_jobs.sql`, `src-tauri/src/{store,media}.rs` | Single-instance Rust worker and SQLite checkpoints replace server leases, S3 and PostgreSQL. Reuse per local immutable asset. Explicit resumption replaces server retries. The heading follows the UI language. |
| `lib/editor/kakdela-editor/feature/audio/{component,index}.tsx`, `types.ts`, `lib/audio/{summary-markdown,summary-editor-application,summary-application}.ts` | `src/lib/editor/kakdela-editor/feature/audio/{component,controls,index}.tsx`, `types.ts`, `src/lib/audio/summary-markdown.ts`, `src/{note-view,audio-recovery}.tsx` | Retain Plumb recorder, menu and player. Adapt controls and recovery to the local job DTO. Display transcript as literal text. Only the live editor owns application, including on reopen, to protect unsaved drafts and checklist identity. |
| Recorder and waveform tests, `lib/audio/{summary-chunks,summary-markdown,transcription-media}.test.ts`, transcription and summary integration suites, `e2e/editor-audio.spec.ts` | `src/components/ai/speech/`, editor AI and audio tests, `src/lib/audio/summary-markdown.test.ts`, `src-tauri/src/ai/{tests,decode,jobs/tests}.rs`, `src-tauri/src/tests/reliability.rs`, `scripts/{ai-smoke,smoke-desktop}.mjs` | Use synthetic capture, local HTTP fixtures, durable stage simulations and WebView2 restarts. Account, entitlement, server funding and object storage cases stay with KakDela. |

## Chat and repeat summaries

Reference KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb started at 0.4.0, `8ff93421c874236ae6d7935d88cea63db1ca05d2`. Both checkouts matched remote main. The preceding [Plumb CI run](https://github.com/Rutboy/plumb/actions/runs/51671417115) succeeded. The port follows KakDela's `docs/{ai-chat,ai,speech-to-text}.md` and `docs/design/{ai-chat,ai-composer}.md`. See [Chat](architecture.md#chat) and [schema 13](storage.md#chat-storage-and-recovery).

| KakDela source | Plumb destination | Local adaptation |
| --- | --- | --- |
| `components/navigation/{journal-context,journal-navigation-state,navigation-regions}.tsx`, `navigation.module.css`, desktop and mobile journal shells, `components/chat/{chat-history,chat-conversation-dialogs,chat-page,chat-session}.tsx` | Corresponding components under `src/`, `src/app.tsx` | Library routes replace Next.js. The first message supplies the title. History search matches titles. SQLite and the navigation and close guard replace session storage. |
| `components/chat/{chat-conversation,chat-conversation-layout,chat-message,chat-markdown,answer-code,chat-activity,chat-sources}.tsx`, `chat.css`, `components/ui/{bubble,message,message-scroller}.tsx`, `lib/editor/kakdela-editor/read-only-markdown.*` | `src/components/chat/`, `src/components/ui/{bubble,message,message-scroller}.tsx`, same renderer under `src/lib/` | Conversation composition lives in ChatPage. The shared MessageScroller and use-chat-jump-fits own reading intent. use-chat-source-return keeps geometry and the oldest SQLite cursor in the library controller. Source navigation uses the existing HTTP(S) opener. |
| `components/chat/{chat-composer,chat-documents,web-search-banner}.tsx`, `use-chat-speech.ts`, `components/settings/ai-section.tsx` | `src/components/chat/{chat-composer.tsx,web-search-banner.tsx,use-chat-speech.ts}`, shared `src/components/ai/`, AI section under `src/` | Preserve the recorder overlay, cancellation and send guards. The grouped settings switch and the original blocked-search banner share the library preference. Schema 18 stores the dismissal per library. See the next section for workspace context and actions. |
| `components/chat/{chat-save-note-dialog,chat-save-note-dialog-view,chat-note-destination-fields,save-note-controls,created-note-toast}.tsx`, `use-chat-note-selection.ts`, `lib/client/chat-note-selection.ts`, `lib/ai/chat/{note-markdown,save-note}.ts` | Same UI, selection and Markdown paths under `src/`, `src-tauri/src/{model,store}.rs` | Local folder paths and note mutations replace authenticated routes. The operation ID doubles as the new note ID. |
| Prisma AIChat models, `app/api/ai/chat/`, `lib/client/ai-chat.ts`, `components/chat/{use-chat-controller,use-chat-draft}.ts`, `lib/ai/chat/{repository,protocol,recovery,provider,instructions,web-search-provider,web-search-policy,web-history,web-url}.ts` | `src/lib/client/ai-chat.ts`, `src/components/chat/use-chat-controller.ts`, `src/platform.ts`, `src/lib/ai/chat/web-url.ts`, `src-tauri/migrations/013_chat.sql`, `src-tauri/src/ai/chat.rs` and `chat/{provider,web}.rs` | One accepted user turn with separate attempts and step receipts replaces leases, queues and billing. The initial port allowed one main response, one hosted search and one synthesis. Public provenance is retained without replaying private tool state. |
| Audio summary jobs and controls from the preceding stage | `src-tauri/src/ai/jobs.rs`, migration 13, `src/lib/editor/kakdela-editor/feature/audio/controls.tsx` | Allow another explicit generation from the completed ticket. Preserve previous results for copying and keep each insertion receipt independent. |
| Chat Markdown, code, selection, speech and controller tests, provider and web search fixtures, recovery and note integration cases | `src/components/chat/*.test.tsx`, `src/lib/client/chat-note-selection.test.tsx`, `src-tauri/src/ai/chat/tests.rs`, `src-tauri/src/tests/reliability.rs`, `scripts/chat-smoke.mjs` | Synthetic messages and loopback Responses fixtures replace live accounts. Server account, lease and quota fixtures remain out of scope. |

## Workspace Chat and actions

KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78` supplied the implementation, tests, `docs/{ai-chat,entity-tools,ai-chat-actions-implementation}.md` and approved `docs/design/{ai-chat,ai-chat-actions}.md` (R14). Plumb started at 0.5.0, `33c999622247f20ad3084ab6cce4657ca716cff8`. Both checkouts matched remote main. The preceding [CI run](https://github.com/Rutboy/plumb/actions/runs/51794633944) passed.

| KakDela source | Plumb destination | Adaptation |
| --- | --- | --- |
| `components/chat/{chat-composer,chat-message,chat-sources,chat-page}.tsx`, `chat.css`, `use-chat-controller.ts`, `use-chat-source-return.ts` | Same components under `src/components/chat/`, `src/components/meetings/meetings-session.tsx` | Reuse the scope menu and activity. The desktop router, SQLite source resolution and a return action replace browser history and account routes. |
| `lib/knowledge/{chunking,indexing,retrieval,search,sources}.ts`, `lib/tools/{find-entities,structure,tasks,meetings,work-aggregate,work-context}.ts` and their contracts | `src-tauri/src/store/{work,meetings}.rs`, `src/lib/client/chat-projection.ts` | Local FTS and live joins replace PostgreSQL and asynchronous indexing. Typed fields are flattened. The original bounded offsets and meeting windows remain for calendar reads. See [Stage 4](#stage-4--chat-search) for structured selections. A native per-run grant can include local DAV projections. URL subscriptions stay excluded. |
| `lib/ai/chat/{orchestrator,tool-scope,tool-budget,evidence-review,claim-support,sources}.ts` | `src-tauri/src/ai/chat/{provider,context,web}.rs`, `routing.txt`, `review.txt`, migration 14 | Native Responses loop, single tool per round, conditional review and local receipts. No server leases, follow-up queue or paid retries. |
| `lib/tools/actions/{domain,contracts}.ts`, `lib/ai/chat/{actions,actions-sources}.ts` | `src-tauri/src/store/actions.rs`, `src-tauri/src/ai/chat/actions.{rs,txt}`, migration 15, `src/lib/client/{tasks,chat-projection,chat-fence}.ts` | SQLite savepoints replace cross-service operation tracking. The existing checklist planner proposes changes. Rust validates and commits. Protected task and media edits fail closed. Auto falls back to an explicit decision when the editor could have pending changes. |
| `components/chat/actions/{approval-policy,chat-actions,diff-preview,note-preview,presentation}.tsx`, `types.ts`, `presentation-state.ts`, `actions.module.css` | Same paths under `src/`, `src/lib/client/ai-chat.ts`, `src/platform.ts` | Keep icon menu, inline changes, destination controls, confirmation and Undo. Use existing Plumb controls, translations and typed IPC in place of server fetch and resource polling. |
| Chunk, scope, routing, claim, action and source regression cases | `src-tauri/src/ai/chat/tests.rs`, `src-tauri/src/tests/reliability.rs`, `src/lib/client/chat-projection.test.ts`, `src/components/chat/chat-markdown.test.tsx`, `tests/calendar-view.test.tsx`, `scripts/chat-smoke.mjs` | Loopback mock providers and disposable SQLite libraries. Account privileges, payments and cloud recovery do not run in desktop tests. |

See [execution budgets](architecture.md#workspace-reads-and-evidence) and [schema and recovery](storage.md#chat-storage-and-recovery). The attachment and memory stages follow below.

## Chat files and recordings

Source KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb started at 0.6.0, `f2061ad0e73f363bc09a327812583f370caac978`. Both checkouts were clean and matched remote HEAD. The preceding push CI succeeded.

Implementation extends existing UI using the approved `ai-chat-attachments-review-3-focus` B and `ai-chat-media-review-4` decisions. The composer, keyboard focus return, attachment strip, dialog, history and Send/Stop remain the interaction surfaces. The desktop host supplies native selection, drops, storage and save dialogs. No separate viewer, player or management screen is introduced.

| KakDela source | Plumb destination | Adaptation |
| --- | --- | --- |
| `components/chat/{chat-document-card,chat-document-strip,chat-documents,chat-composer,chat-message}.tsx`, `chat-documents.module.css`, `use-chat-documents.ts` | Same paths under `src/`, `src/components/chat/use-chat-controller.ts`, `src/lib/client/ai-chat.ts`, `src/platform.ts` | Original cards, gestures, details and download composition use existing localized primitives. Native tickets and SQLite polling replace upload HTTP, browser persistence and mobile viewport management. |
| `lib/ai/chat/documents/{registry,lifecycle,extraction,parser}.ts`, `document-tools.ts` | `src-tauri/migrations/016_chat_files.sql`, `src-tauri/extractor/src/{lib,office}.rs`, `src-tauri/src/ai/chat/{files,sandbox,documents}.rs` | SQLite-managed bytes replace private object storage. Wasm replaces Linux isolation and Node dependencies so both desktop builds can embed a no-import parser. |
| `lib/ai/chat/media/{pipeline,steps,protocol,generated}.ts`, `durable-state.ts`, `follow-ups.ts`, `recovery.ts` | `src-tauri/src/ai/{decode,jobs,chat,chat/recordings}.rs`, Chat controller | Reuse native decoding and inference profiles. SQLite stages replace leases. Explicit recovery reads the existing answer in place. Retry confirms possible charges. |
| `lib/ai/chat/{orchestrator,web-search-policy}.ts`, provenance | `src-tauri/src/ai/chat/{context,provider,actions,web,documents}.rs` | Revalidate dependencies at dispatch and publication, isolate selected documents for search, permit subsequent local tools. Keep the existing six tool rounds and eight main submissions. |
| Document extraction and lifecycle tests, media protocol and integration tests, Chat controls | Native extractor harness in `sandbox.rs`, `files.rs`, `recordings.rs`, `chat/tests.rs`, `chat/tests/attachments.rs`, `src-tauri/src/tests/reliability.rs`, controller tests and `scripts/chat-smoke.mjs` | Synthetic inputs, local Responses and STT fixtures, WebView2 and SQLite recovery replace account and infrastructure tests. |

See [processing and limits](architecture.md#chat-attachments) and [storage](storage.md#chat-file-storage).

## Library memory and AI parity

The reference is KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78`. Plumb started at 0.7.0, `ac571b78795908ae6f1bd3a3e065a89b6734bf1c`. Both checkouts were clean and matched main. [Previous push CI](https://github.com/Rutboy/plumb/actions/runs/51829901823) passed on Windows and macOS for the starting revision only. Design follows `memory-v1-review-16` and KakDela `docs/{ai-chat-memory,design/ai-chat-memory,design/ai-chat-memory-states,design/ai-settings}.md`.

| KakDela source | Plumb destination | Local boundary |
| --- | --- | --- |
| `lib/memory/{service,contracts,protocol,intent,clarification}.ts` | `src-tauri/migrations/017_memory.sql`, `src-tauri/src/ai/chat/memory/{store,write,intent,clarification,mod}.rs`, `src-tauri/src/{store,media}.rs` | SQLite transactions, library ID and active native job replace account locks, PostgreSQL, Prisma and leases. SQLite prefix search and deterministic phrase checks approximate linguistic matching. |
| `lib/ai/chat/{memory,memory-decision,memory-feedback,orchestrator,sources}.ts` | `src-tauri/src/ai/chat.rs`, `chat/{provider,context,web,recordings}.rs`, `chat/memory/guide.txt` | Sequential Responses calls, confirmed local operation outcomes, bounded contextual memory, revision checks and isolated search. In-process media continuation keeps paid calls alive. Restart keeps explicit retry consent. |
| `components/settings/{memory-section.tsx,use-memory-settings.ts,ai-section.tsx}`, `components/chat/chat-sources.tsx` | Same components under `src/`, `src/platform.ts`, `src/lib/client/ai-chat.ts`, `src/workspace-translations.ts` | R16 grouped UI, localized library terminology, restore warning and typed IPC replace account fetch and web routes. |
| Memory service, clarification, decision, durable operation, chat integration and settings tests | `src-tauri/src/ai/chat/memory/intent_cases.rs`, `src-tauri/src/ai/chat/tests/{memory,attachments}.rs`, `src-tauri/src/tests/reliability.rs`, settings and source component tests, `scripts/chat-smoke.mjs` | Synthetic SQLite and loopback provider fixtures. These tests do not establish live model quality. |

### Chat verification and Memory V1 parity

Rechecked KakDela 3.1.1 at `3352679a0c42151764ebebb6d788dff994d4bc78` against Plumb 0.8.2 at `0f7dec43d2d06c3a278039004e64264700f583c3`. The existing composer, sources, settings, approval cards and typed IPC remain the entry points.

| KakDela source | Plumb destination under `src-tauri/src/ai/chat/` | Reason for the desktop adaptation |
| --- | --- | --- |
| `lib/ai/chat/{orchestrator,evidence-review,claim-support,structured-proof}.ts` | `context.rs`, `provider.rs`, `answer.rs`, `routing.txt`, `review.txt` | The original eligibility guard excludes document, memory, web and action turns. The previous unconditional Plumb review lost whole answers. Restore the guard and individual support checks. For direct reads render source excerpts from the local catalogue in place of trusting generated wording. Retain one proof pass for unbound private prose because a valid handle alone cannot establish a paraphrase. |
| `lib/ai/chat/document-tools.ts` | `documents.rs`, `answer.rs` | Preserve the typed window, original cell types, coordinates and citation. The requested deterministic arithmetic extends sourced blocks over these exact rows inside Rust. The isolated Wasm parser and database remain unchanged. |
| `lib/ai/chat/{memory,memory-decision,memory-feedback}.ts`, `lib/memory/{service,clarification,intent}.ts` | `memory/{mod,write,store,clarification,intent}.rs` | Restore separate origin and WORK suppression checks, current-user proof for a patch, and reply parameters for an identified target. Scoped SQLite preimages and existing generation and revision fences replace PostgreSQL search and leases. OR ranking can omit same-purpose facts in another language. It cannot grant an edit. Filter quoted commands before automatic SQLite lookup because the local prefix search can otherwise introduce unrelated private evidence into an example. |
| `lib/ai/chat/{actions,action-policy}.ts` | `actions.rs`, `provider.rs` | Preserve proposal identity and policy epoch in the publication transaction. Carry the confirmed composer scope into the check and distinguish the root destination from an unknown folder. Local Auto additionally requires independent intent verification and the editor commit fence because desktop views can hold unsaved changes. Cards read execution receipts. |
| `lib/ai/chat/{evidence-review,claim-verification,memory-clarification.integration}.test.ts` | `tests.rs`, `tests/{memory,attachments}.rs`, `answer.rs` | Exercise the eligibility exclusions, independent proofs, date reply, suppression, mixed instructions and file calculations with synthetic SQLite, actual document extraction and loopback Responses. |

### Chat parity in 0.9.0

The comparison starts from Plumb `27c3f58910722b568d3128a1483b8ee31069d3fd` and KakDela `3352679a0c42151764ebebb6d788dff994d4bc78`. The scope is the existing approved Chat and Memory V1 experience. Paths below are relative to the project roots.

| KakDela | Plumb | Boundary and regression |
| --- | --- | --- |
| `components/settings/{ai-section,memory-section}.tsx` | Same paths under `src/` | R16 connection and behavior groups. IPC errors keep the draft. The local key status distinguishes storage from provider verification. See `ai-section.test.tsx`. |
| `components/chat/{chat-conversation,chat-conversation-layout,chat-activity,chat-message,chat-composer,web-search-banner}.tsx` and adjacent styles | Same paths under `src/` with the conversation in `chat-page.tsx` | Original controls, status, focus and blocked-plan offer. Library navigation replaces account routes. See `chat-composer.test.tsx` and `scripts/chat-smoke.mjs`. |
| `components/ui/message-scroller.tsx` and `components/chat/{use-chat-jump-fits,use-chat-source-return}.ts` | Same paths under `src/` | Same @shadcn/react 0.3.1. The native run and ordinal identify the opener. The first loaded cursor controls pagination on return. |
| `components/chat/{chat-sources,actions/presentation}.tsx` | Same paths under `src/` | Shared Item rows and separators, workspace search, root destination, origin and date above memory text. Local citations are checked by run and ordinal before navigation. See `memory-source.test.tsx`. |
| `lib/ai/chat/{orchestrator,web-search-policy,evidence-review,claim-support,structured-proof}.ts` | `src-tauri/src/ai/chat/{provider,context,answer,structured_proof}.rs` | Isolated blocked plan, proof bounds, one owned record, typed nested fields, duplicate rejection and Markdown soft breaks. Strict local arithmetic and independent Auto checks remain. Tests are adjacent and in `tests/attachments.rs`. |
| `lib/ai/chat/follow-ups.ts` and media workers | `src/components/chat/use-chat-controller.ts`, `src-tauri/src/ai/chat/{recordings,files,provider}.rs` | The operation and file versions commit together. Existing limits apply across one turn. Follow-ups are accepted while a native recording tool is active. The completion transaction closes intake before synthesis. See `recording_crosses_twenty_minutes_without_resubmission`. |

For automatic saves, KakDela `lib/ai/chat/{memory-decision,memory-feedback,orchestrator}.ts` separates the decision, confirmed operation and remaining user task. Plumb `src-tauri/src/ai/chat/{memory/mod.rs,memory/write.rs,provider.rs}` suppresses unrelated fallback excerpts for a successful, standalone agreement. The guard handles presentation only. Regression cases in `tests/memory.rs` cover a shared year, a mixed instruction, a skipped decision and workspace reads.

### AI feature matrix

| Function | Port status | Evidence or scope |
| --- | --- | --- |
| AI settings and providers | Local adaptation | Native credentials and two selected providers. OS credential writes require platform verification. |
| Editor text tools | Local adaptation | Original presets and review, protected native document identity and separate stream preview |
| Dictation | Local adaptation | WebView capture and bounded native speech transport |
| Audio block transcription | Local adaptation | Managed asset, sequential STT checkpoints and explicit recovery |
| Summary and repeat summary | Local adaptation | Explicit new run ticket, verified application and Undo |
| Chat and history | Local adaptation | Library conversations, persistent drafts and local interruption semantics |
| Web search | Local adaptation | Isolated selected-provider request and bounded public evidence |
| Save reply or selection | Local adaptation | Existing selection, Markdown and destination flow |
| Workspace retrieval and entity reads | Local adaptation | Scoped FTS5 and live SQLite joins |
| Citations | Local adaptation | Per-block native evidence, live destinations and inaccessible-source handling |
| Proposals, Ask, Auto and Undo | Local adaptation | Local transactions and editor safety checks |
| Documents and tables | Local adaptation | Bounded embedded Wasm extraction and checked complete-window sums |
| Chat audio and video | Local adaptation | Local decoding, sound track only, continuous worker and explicit restart consent |
| Memory and personalization | Partial | Scoped target resolution, clarification, current-user preference renewal, receipts and restore fences. Live model acceptance is tracked separately. |
| Server accounts, entitlement checks, billing, provider routing beyond OpenAI/OpenRouter, object storage and deployment workers | Excluded | Outside the desktop product boundary |

For execution and recovery details see [architecture](architecture.md#memory-v1) and [storage](storage.md#library-memory). A successful build or mock suite cannot establish answer relevance or provider-specific instruction following. Paid diagnostics and an independent holdout require a separately agreed budget.
