---
name: plumb-verify
description: Select and run Plumb checks for documentation, frontend changes, native storage or IPC, and desktop builds, then report evidence for the affected user flows.
---

# Verify changes in Plumb

Use [Build and test](../../../docs/build.md) for setup, commands and the installed
checklist. Use [CONTRIBUTING.md](../../../CONTRIBUTING.md) for the full check set
before submitting a contribution. Increase verification depth with the affected
contract, even for a small diff.

| Change | Task verification |
| --- | --- |
| Documentation or agent tooling | Check paths, applicability and commands. Run `npm run check:agents` for instruction changes and exercise any changed tool. |
| Version tooling | Run `npm run test:version` on temporary fixtures and `npm run version:check` in the working tree. Check the license inventory with `npm run licenses:check`. |
| TypeScript, editor or UI | Run relevant Vitest tests, lint, formatting and the frontend build. Follow the changed flow in the app or existing desktop harness. For editor changes check reopening and Markdown round-trip. |
| Rust, IPC or persistence | Run formatting, Clippy and Rust tests. Add the frontend checks when the typed interface or behavior changes. Exercise the affected flow through Tauri. |
| Migrations, saves, media, backup/restore or permissions | Apply the native instructions. Check old and new data, failure and retry, trust boundaries and recovery as applicable. Review the diff for loss, corruption, exposure and incompatibility. |
| Platform or packaging | Build for the target OS and run the applicable installed-product checklist. Use the Windows WebView2 smoke script with a disposable library where available. |

Pick a synthetic starting state, run the workflow and check the visible result.
For changes that persist data, close and reopen and verify the saved state. Check
failure behavior before declaring recovery verified. A browser frontend check
covers browser-visible behavior. Use Tauri for IPC and local persistence and the
target OS for real native dialogs, permission prompts and system-offline checks.

For material data-loss, compatibility or permission risks, seek an independent
diff review when a reviewer is available. Provide the affected contract, starting
revision and actual checks. Ground findings in the changed code and evidence,
and report material paths that could not be verified.

Review final changes against the task and report the commands, platform, scenarios,
results and skipped or blocked checks. Use [release validation](../../../docs/release-validation.md)
for release evidence tied to the exact candidate. Apply the
[versioning policy](../../../docs/versioning.md) and report the resulting
version and decision. Keep temporary artifacts local.
