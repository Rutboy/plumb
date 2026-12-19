# Contributing

Use the platform setup in [Build and test](docs/build.md). Keep changes focused, and describe the user-facing result and platform checks in your commit or review.

1. Run `npm ci` and `npm run dev` from the Plumb checkout.
2. Read [Architecture](docs/architecture.md) and [Data model and backups](docs/storage.md) before changing persistence or IPC.
3. Add both language variants when changing UI copy. Exercise keyboard navigation and a compact window when changing controls.
4. Run `npm run typecheck`, `npm test`, `npm run rust:fmt -- --check`, `npm run rust:check`, and `npm run rust:test`. Run the installation checklist for platform or packaging changes.
5. Commit source, tests, lockfiles and relevant documentation. Keep generated binaries, real libraries, credentials and test profiles outside commits.

Repository licensing is awaiting the owner’s decision. Confirm contribution and redistribution terms before soliciting outside contributions.
