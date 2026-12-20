# Application versioning

Plumb uses the [Semantic Versioning](https://semver.org/) release format
`MAJOR.MINOR.PATCH` for the application and its Windows and macOS distributions.
Apply justified PATCH and MINOR bumps without routine approval. Apply MAJOR only
with explicit approval from the product owner. Plumb's early development stage
and `0.x.x` version follow the same classification and approval rules.

## Choosing the level

Classify the actual change to user capabilities and observable application
behavior. Technical complexity, implementation novelty, task size, time spent,
architecture or pricing changes, and commit count have no bearing on the level
by themselves. For mixed changes, choose the highest justified level.

| Level | Criteria | Example |
| --- | --- | --- |
| MAJOR | An incompatible change to a supported user contract, public interface, or data format that requires a coordinated transition, or a new product generation explicitly designated by the product owner. | `1.2.3 → 2.0.0` |
| MINOR | A new user capability or substantial expansion of an existing scenario. This includes new public interfaces and compatible extensions of supported contracts. | `1.2.3 → 1.3.0` |
| PATCH | Existing functionality becomes more correct, secure, reliable, stable, accessible, fast, or easy to use. This includes UI and infrastructure improvements with observable effects. | `1.2.3 → 1.2.4` |
| NONE | Capabilities and observable behavior stay the same, or the current version already covers the changes. | `1.2.3` unchanged |

Use the existing product contract to resolve borderline cases.

- A new way to complete a task is MINOR. Improving an existing way is PATCH.
  Restoring behavior already promised by the contract is PATCH even if a defect
  previously kept the feature from working.
- Adding image cropping or a new cross-workspace search action is MINOR.
  Improving existing file drag and drop, keyboard access, editor spacing, or
  Markdown round-tripping is PATCH.
- Adding a calendar view, a task recurrence action, or a new native import
  workflow is MINOR. Redesigning an existing calendar view, fixing event
  time zones, or making an existing native dialog reliable is PATCH. A visual
  redesign alone does not establish a new capability.
- Making autosave or SQLite queries measurably faster is PATCH. Adding
  a selective restore action or compatible support for another desktop platform
  is MINOR. Reworking the storage code while preserving its behavior is NONE.
- A compatible security fix is PATCH. A new user-facing security control is
  MINOR. Review MAJOR when a change to the access model breaks a supported
  contract.
- Removing support for an existing platform, making supported backups
  unrestorable, or adopting a data format incompatible with the supported
  upgrade or interoperability contract is a MAJOR candidate. A compatible
  migration that preserves the supported workflows is classified by its
  observed product effect.

NONE also covers documentation and agent instructions, tests alone, CI changes
without effects on the distributed app, internal tools, behavior-preserving
refactoring, unused-code removal, comments, formatting, type-only fixes, and
editorial copy fixes that leave user workflows unchanged.

## One logical task and at most one bump

- Assess each independent task once. Use at most one justified bump across its
  commits, implementation phases, tests, and fixes for findings from the same
  task's verification or review.
- On resuming an unfinished task, keep its original starting version and record
  of any bump already performed. If the owner or another contributor already
  bumped the version for these changes, keep that version.
- Preserve versions set by the owner or parallel work. If the version changed
  during the task, inspect the diff and relevant history to establish which
  changes it covers. If coverage is unclear, resolve that specific conflict
  before changing any version field. Never lower or overwrite an existing version.

## Task workflow

1. Record the starting application version, HEAD, and working-tree changes.
   Run `npm run version:check` to confirm the version recorded for the task.
2. Implement and verify the requested changes and update relevant documentation.
   Classify the completed result as MAJOR, MINOR, PATCH, or NONE.
3. Compare the starting and current versions, the diff, and the task history
   before deciding whether the changes still need a bump.
4. For an uncovered PATCH or MINOR, run the matching command once. For MAJOR,
   obtain the owner's explicit approval first. For NONE or changes already
   covered, skip the bump. If MAJOR approval is pending, preserve the current
   version and report the incompatible contract and the decision needed.

   Choose one command for the approved level.

   ```sh
   npm run version:bump -- patch
   npm run version:bump -- minor
   npm run version:bump -- major
   ```

5. Run `npm run version:check` and inspect the final diff. For a bump, verify the
   intended increment and run `npm run licenses:check`. MINOR resets PATCH,
   and MAJOR resets both MINOR and PATCH. Each bump produces a plain release
   version. A prerelease already at the selected release boundary advances to
   that release, for example `1.3.0-rc.1 → 1.3.0` for MINOR.
6. Report the resulting version and reason in every final report. For example,
   use `Version 1.2.3 → 1.3.0 (MINOR)` and describe the new capability.
   For an unchanged version, report the reason, including prior coverage or
   pending MAJOR approval where applicable.

A version bump and release publication are independent actions. Approval for a
bump does not authorize Git tags, release creation, publication, deployment,
release automation, dependency updates, or a changelog.

## Files and verification

| File | Version field |
| --- | --- |
| `package.json` | `version` |
| `package-lock.json` | `version` and `packages[""].version` |
| `src-tauri/Cargo.toml` | `[package].version` for `plumb` |
| `src-tauri/Cargo.lock` | `version` of the local `plumb` package |
| `src-tauri/tauri.conf.json` | `version` used for Tauri distribution |

The Windows and macOS Tauri overlays, the CI overlay, and the custom macOS
`Info.plist` currently supply no version overrides. The database schema and
backup format have independent version identifiers governed by
[storage](storage.md).

The bump command checks all six fields, stages the changes and their originals,
and verifies the result before finishing. It updates the two lockfile checksums
in the [dependency inventory](dependency-inventory.txt) using the license
generator's checksum calculation. A version-only bump preserves all dependency
entries and notices. If the inventory is already stale, follow the
[license workflow](dependency-licenses.md) before bumping. The full license
check still verifies the generated inventory and notices.

The version check is read-only and runs in CI before desktop builds.
`npm run test:version` exercises bumps and failure cases with temporary fixtures
and runs on Linux, Windows and macOS in CI. If an interruption or a failed
rollback leaves `.plumb-version-bump/`, check for an active bump and review
the originals under `before/` against the working files before removing the
staging directory and running the checks again.
