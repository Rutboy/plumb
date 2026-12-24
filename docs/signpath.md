# SignPath Foundation application

**Status: declined.** The owner submitted the application and reported that SignPath Foundation considered it too early for Plumb. Windows alpha builds continue to use unsigned NSIS packages. macOS packaging is independent.

## Eligibility review

| Requirement | Evidence or open item |
| --- | --- |
| OSI-approved license and public source | Plumb is AGPL-3.0-only. The repository publishes the build scripts, lockfiles, third-party notices, and matching source ZIP. Keep the desktop app under its current license. [OSI license entry](https://opensource.org/license/agpl-v3) · [Plumb source](https://github.com/Rutboy/plumb) |
| Released in the format to be signed and documented | The 0.2.9 public prerelease ships a per-user Windows x64 NSIS EXE. The README and release describe the application. Ask the Foundation to confirm that the published prerelease satisfies its release requirement. [v0.2.9](https://github.com/Rutboy/plumb/releases/tag/v0.2.9) |
| Active maintenance and verifiable reputation | The public history shows recent maintenance and dependency updates. The Foundation makes its own reputation and project-control assessment. [Commit history](https://github.com/Rutboy/plumb/commits/main/) |
| Installer and upstream components | The released EXE includes the Microsoft-signed Evergreen WebView2 **Standalone** installer for offline use. The project would request signing of its own binaries and the outer NSIS EXE. Ask the Foundation to confirm that this unchanged vendor payload is permitted under its System Libraries rule and whether it needs any evidence of redistribution terms. [Foundation terms](https://signpath.org/terms) · [Microsoft WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) |
| Security and verifiable origin | Installer CI uses GitHub-hosted runners, pinned action commits, checked-in build definitions, lockfiles, Gitleaks and license checks. The public ruleset blocks deletion and force pushes to main. Before enabling signing, confirm review controls for changes to source, dependencies and workflows, and enforce trusted-repository and reviewed-ref restrictions on the SignPath side. [CI](https://github.com/Rutboy/plumb/actions/workflows/ci.yml) · [GitHub integration](https://docs.signpath.io/trusted-build-systems/github) |
| MFA and members | The owner must confirm GitHub and SignPath MFA for every participant and name the authors, reviewers and signing approvers. The public repository shows its owner as `Rutboy`. Actual role membership and private settings require owner confirmation. Each signing request requires approval. [Foundation terms](https://signpath.org/terms) |
| Code signing policy and privacy | After approval, add a **Code signing policy** link to README and the signed release pages. Include the Foundation's required attribution, confirmed roles and privacy statement. Describe Plumb's local-only core workflows, explicit opening of external links, and Microsoft's WebView2 installation, update and diagnostic behavior. Confirm the wording with the provider. [Foundation terms](https://signpath.org/terms) · [WebView2 privacy](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy) |

If a future optional commercial synchronization service is proposed, review the scope with the Foundation before distributing an integrated signed build. Keep the current desktop licensing and local workflows as the baseline for this application.

## Application text for a future submission

**Project name** — Plumb

**Source repository** — https://github.com/Rutboy/plumb

**Published Windows release and download page** — https://github.com/Rutboy/plumb/releases/tag/v0.2.9

**License** — GNU Affero General Public License v3.0 only (AGPL-3.0-only)

**Description and signing request**

> Plumb is a free, open-source desktop workspace for Markdown notes, a daily journal, tasks and meetings. It stores a user's notes and attachments locally, supports backups and works offline without an account. GitHub Releases is our official distribution channel. The published 0.2.9 alpha provides a Windows x64 per-user NSIS installer and includes the corresponding public source archive and SHA-256 checksums.
>
> We are applying for the SignPath Foundation's open-source Windows signing service. We want to sign the Plumb executable before packaging and then sign the final NSIS installer with Authenticode and a trusted timestamp. GitHub Actions builds Plumb on GitHub-hosted runners from version-controlled source and lockfiles. The installer workflow checks bundled license notices, scans for development markers and records the commit and checksums for installed testing. We intend to use SignPath's trusted GitHub integration and required human approval for release signing.
>
> The existing NSIS package embeds Microsoft's Evergreen WebView2 Standalone Installer so that users can install on an offline system where the runtime is absent. We intend to retain Microsoft's original signature and sign only the Plumb-owned executable and installer. Could you confirm that the published alpha is suitable for the application and that the bundled, unchanged WebView2 installer is acceptable under your terms? If your policy requires signing the generated NSIS uninstaller as well, please advise on the supported packaging flow.

## Future submission

1. Review the [Foundation terms](https://signpath.org/terms), verify GitHub MFA for the people who will sign or approve releases and identify their roles. [GitHub security settings](https://github.com/settings/security)
2. Open the [application form](https://signpath.org/apply), enter the owner-controlled contact details and the English text above, and submit after reviewing the terms. Include only facts you can verify about maintainers and project history. Save the response and ticket or request ID.
3. If approved, complete any requested account verification, enable SignPath MFA, confirm the role assignments and authorize the [SignPath GitHub App](https://github.com/apps/signpath) for this repository if required by the configured audit policy. Follow the provider's instructions for the signing organization, artifact configuration and token. Share signing result metadata and the expected publisher identity through the project workflow. Enter credentials only in the protected GitHub environment.

## After approval

- Add a separate, explicitly requested Windows trusted-signing path to the existing CI. Restrict signing to a reviewed commit from the official repository and the approved workflow on GitHub-hosted runners. Use a protected signing environment, a submitter-only token, and the SignPath GitHub connector. Pin the action commit, require approval for every signing request and fail on missing configuration, denial, timeout or provider errors. Keep pull-request CI and unsigned alpha builds independent. [SignPath GitHub integration](https://docs.signpath.io/trusted-build-systems/github)
- Confirm supported NSIS packaging with SignPath. Plan to upload the final pre-packaging Plumb PE, get the signed PE back, consume those exact bytes into NSIS, then upload and sign the outer EXE. Enforce file path, `ProductName=Plumb` and matching version in both artifact configurations. Check any transformations the bundler makes before packaging. Preserve the vendor payload. Assess whether the generated uninstaller needs a separate signing stage and confirm its metadata with SignPath. [SignPath artifact configuration](https://docs.signpath.io/artifact-configuration/) · [NSIS external uninstaller signing](https://nsis.sourceforge.io/Signing_an_Uninstaller_externally)
- Extract the returned NSIS and confirm the embedded `plumb.exe` matches the signed executable. Run `signtool verify /pa /all /v /tw` on both files and require a valid timestamp, chain and the exact approved signer identity. Reject missing timestamps even if the tool only emits a warning. Verify the bundled notices, development markers and preserved Microsoft payload. Hash the final signed EXE after these checks and bind all installed evidence to its hash, source commit, CI run and SignPath request IDs. [SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)
- Repeat the installed acceptance, offline and upgrade suites on that exact EXE. Use the [owner checklist](release-validation.md#windows-and-cross-platform-owner-checks) for browser and SmartScreen, standard user, upgrade, reinstall and no-WebView2 testing on a Windows client. SmartScreen prompts remain possible with a trusted signature. Update the download page and release notes with the actual publisher and policy once verified.

## Zero-cost options after the decision

- Keep the unsigned Windows alpha, with checksums, matching source and installed acceptance. Windows may show publisher or reputation warnings.
- Reapply to SignPath Foundation when the project can show a longer public maintenance and release history. The reply described by the owner gave no specific threshold. [Foundation terms](https://signpath.org/terms)
- OSSign advertises free code signing for qualifying open-source projects. Before applying, confirm current eligibility, trusted Authenticode with timestamping, verifiable GitHub CI origin and support for the unchanged WebView2 payload in NSIS. Plumb's eligibility has not been confirmed. [OSSign](https://ossign.org/)
