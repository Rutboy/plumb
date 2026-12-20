# Contributing

Use [Discussions](https://github.com/Rutboy/plumb/discussions) for questions and [Issues](https://github.com/Rutboy/plumb/issues) for bugs or feature requests. Report vulnerabilities through the private channel in [SECURITY.md](SECURITY.md). Follow the [Code of Conduct](CODE_OF_CONDUCT.md) in all project spaces.

## Development

Use the platform setup in [Build and test](docs/build.md). Keep pull requests focused and describe the user-facing result and the checks you ran.

1. Run `npm ci` and `npm run dev` from the Plumb checkout.
2. Read [Architecture](docs/architecture.md) and [Data model and backups](docs/storage.md) before changing persistence or IPC.
3. Add both language variants when changing UI copy. Exercise keyboard navigation and a compact window when changing controls.
4. Run `npm run lint`, `npm run format:check`, `npm run build` (includes TypeScript), `npm test`, `npm run rust:fmt -- --check`, `npm run rust:check`, and `npm run rust:test`. Run the installation checklist for platform or packaging changes.
5. Follow the [dependency license update process](docs/dependency-licenses.md) whenever the lockfiles change. Commit source, tests, lockfiles and relevant documentation. Keep generated binaries, real libraries, credentials and test profiles outside commits.
6. Follow the [application versioning policy](docs/versioning.md) and run `npm run version:check`. Run `npm run test:version` when changing the version tooling.

## Contribution terms

Plumb source code uses [AGPL-3.0-only](LICENSE). Keep upstream notices intact and identify third-party material, including its source and license, in your pull request.

External code contributions are on hold while the owner decides whether to adopt a Contributor License Agreement (CLA). Issues, discussions, and feedback are welcome. The proposed process is for the owner to review a draft separately, publish the approved terms and explain any separately negotiated rights for reuse in other products, then decide how assent will be recorded before accepting external code. No CLA is currently in force, and there is no automated CLA check.
