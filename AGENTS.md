# Plumb engineering instructions

Plumb is a self-contained, local-first desktop workspace under [AGPL-3.0-only](LICENSE).
It uses React, TypeScript, Vite, Tailwind CSS and a Milkdown/ProseMirror editor with
Tauri 2, Rust and SQLite. Use [package.json](package.json) and
[Cargo.toml](src-tauri/Cargo.toml) with their lockfiles for commands and versions.
Windows x64 and macOS are the current desktop build targets. Keep OS-specific code
in adapters and verify platform behavior on the target OS before claiming support.

## Product and porting

- **КакДела (KakDela) is the source of truth for existing functionality, interfaces
  and user flows being ported.** Start with [the migration map](docs/migration.md).
  Consult the read-only reference checkout when available and verify the actual
  implementation, tests and relevant product or design contract for the flow.
  Keep approved Plumb adaptations and the scope of the product task.
- **Port the original source first.** Trace the KakDela components, client logic,
  styles, primitives and assertions that own the flow. Bring them into Plumb
  with their existing behavior and replace the old implementation at its normal
  entry points. Keep rendering and interaction logic in the ported component.
  Adapt routing, persistence and service calls at the local host boundary.
- Record the KakDela revision, source and destination paths, and the precise
  technical reason for any source that needs a local adaptation. Use screenshots
  and live side-by-side runs to verify the port. Start implementation from the
  source code and reuse its applicable regression tests.
- Port only the requested behavior. New functionality, UX changes and deviations
  from the reference beyond documented adaptations require an explicit product
  decision. If the reference is unavailable or ambiguous, identify the missing
  decision and continue work that can be grounded in Plumb's existing contracts.
- Plumb builds and runs independently of KakDela. Keep KakDela configuration,
  databases, assets, credentials and dependency trees out of Plumb's build and
  runtime. Only bring in material cleared for public distribution with its notices.
- Core workflows open directly into the workspace and work offline without an
  account. Bundle assets locally. Keep stable identities, revision checks and the
  storage boundary intact so optional sync can be added later. Add sync plumbing
  only when a product task requires it.

## Working in the repository

- Before changing the interface, read [DESIGN.md](DESIGN.md) and the affected
  component contracts. Apply **Existing UI First**. Find the shared component
  and existing product composition, use their defined variants, and extend the
  design system only for a justified shared need. Check changes in the dev UI
  kit and affected product flows.
- Record the starting HEAD, version and working tree. Preserve existing work and
  inspect relevant code, tests and contracts before editing. Search for reusable
  components, variants and helpers first. Choose the smallest complete change.
  Prefer installed dependencies. Avoid unrelated refactors, speculative
  abstractions and formatting churn.
- Keep the UI minimal, consistent and predictable. Reuse
  [shared controls](src/components/ui/) and [semantic tokens](src/tokens.css).
  Preserve English and Russian UI copy, accessible names, keyboard and focus
  behavior, light/dark themes and usable layouts in compact desktop windows.
  Keep entered content intact when an operation fails.
- Treat user data as the highest priority. Preserve canonical Markdown bytes until
  a document is edited, existing attachment references and calendar date
  semantics. Read [architecture](docs/architecture.md) and [storage](docs/storage.md)
  before changing saves, migrations, backup/restore or IPC. Follow the
  [native instructions](src-tauri/AGENTS.md) for native changes.
- Keep one owner for each contract and update it when behavior changes. Use
  [Build and test](docs/build.md) for platform setup and the
  [contribution guide](CONTRIBUTING.md) for checks before submitting changes.
  Follow the [dependency license process](docs/dependency-licenses.md) when
  lockfiles change. Preserve upstream notices and the AGPL-3.0-only license.
- Use synthetic data for tests and screenshots. Keep libraries, backups, user
  content, private settings, internal URLs, keys and generated bundles out of Git.
  Stage only explicit task files. Preserve checks and history. Get owner approval
  before publishing releases.

## Start and verify

- Start in the Plumb Git root. Follow [platform prerequisites](docs/build.md), run
  `npm ci`, then `npm run dev` for the Tauri app. `npm run dev:web` starts the
  Vite frontend for development. Use Tauri for scenarios that depend on IPC,
  local storage, native dialogs, window lifecycle or OS permissions.
- Use [plumb-verify](.agents/skills/plumb-verify/SKILL.md) to choose checks and
  report actual results. Run TypeScript and the frontend build for frontend
  behavior changes. Exercise each affected user flow with synthetic data in the
  relevant running app or end-to-end harness, including failure and recovery
  where applicable. Record which checks ran in the frontend, native tests and
  installed app. When a scenario is blocked, report the exact missing prerequisite.
- Use [plumb-port-from-kakdela](.agents/skills/plumb-port-from-kakdela/SKILL.md)
  when porting an existing flow or checking its parity. Use
  [plumb-debug](.agents/skills/plumb-debug/SKILL.md) for intermittent bugs or
  competing causes. The project workflows use repository tools and platform
  prerequisites. They require no project MCP server or machine-specific Codex
  configuration.
- Inspect the final diff and keep tests and assertions intact. Report the checked
  platform, results and blockers.

## Completion and version

Follow the [application versioning policy](docs/versioning.md) for every task.
After implementation and verification, classify the actual user-facing result
and check whether a bump already covers it. If needed, use the policy's
centralized bump command and verify the final state. Report the resulting
version and the reason for the decision.
