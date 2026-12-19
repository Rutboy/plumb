# Public repository security audit

The initial audit on 20 December 2026 covered the Plumb source checkout and all nine published branches. These refs contained 13 unique commits, including the eight Dependabot branches. The local history scan also covered reflogs (17 commits total). A separate scan checked the four commits in a local pre-publication bundle and 30 locally unreachable blobs.

Gitleaks 8.30.1 reported zero findings in the worktree and history scans. The worktree scan covered tracked and non-ignored files, including uncommitted changes. A separate path and source review looked for credential and signing files, production configuration, connection strings, user data, databases, and backups. No such material was found in the reviewed source or published history. Local generated tooling and smoke-test data are ignored. The audit did not cover users' installed-app libraries or third-party dependency caches.

| GitHub setting | Verified status |
| --- | --- |
| Secret Scanning | Enabled. The API returned no open alerts. |
| Push Protection | Enabled for the repository. |
| Dependabot Alerts | Enabled. The API returned no open alerts. |
| CodeQL | Default setup configured for GitHub Actions, JavaScript/TypeScript and Rust. [Setup run](https://github.com/Rutboy/plumb/actions/runs/50541409007) |
| Private Vulnerability Reporting | Enabled. [Reporting instructions](../SECURITY.md) |

CI checks the checkout and fetched Git history using the checksum-pinned Gitleaks CLI. Logs use full redaction. The repository excludes local application data and backups, environment files, private package-manager configuration, and signing material.
