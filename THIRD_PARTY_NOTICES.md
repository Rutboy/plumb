# Third-party notices

Plumb includes editor, UI, styling, date, Markdown, task and calendar code and tests adapted from KakDela 3.1.1 (revision `3352679a0c42151764ebebb6d788dff994d4bc78`). The project owner authorized use of the inherited code, design and graphics. Project-owned source is distributed under [AGPL-3.0-only](LICENSE). Upstream material listed below retains its own terms.

## Source-derived and embedded material

- Milkdown Crepe 7.22.1 and adapted Milkdown component code, copyright (c) 2020-present Mirone, [MIT notice](src/lib/editor/kakdela-editor/LICENSE.crepe).
- Marker delimiter code adapted from `micromark-extension-gfm-strikethrough` 2.1.0, copyright (c) 2020 Titus Wormer, [MIT notice](src/lib/editor/kakdela-editor/marker/LICENSE.micromark-extension-gfm-strikethrough).
- Inter font, [SIL Open Font License 1.1](public/fonts/OFL.inter.txt).
- shadcn-derived primitives, copyright (c) 2023 shadcn, [MIT notice](public/licenses/LICENSE.shadcn).

## Dependency review

- The [npm runtime inventory and notices](public/licenses/npm.txt) cover the packages from [package-lock.json](package-lock.json) used at runtime. The lockfile provides the exact source-package URLs, including for `ical.js` and the CodeMirror/Lezer packages under MPL-2.0. Plumb uses their upstream code without source patches. DOMPurify offers Apache-2.0 or MPL-2.0.
- The [Cargo inventory and notices](public/licenses/rust.txt) cover the crates in [Cargo.lock](src-tauri/Cargo.lock). Their exact source packages are available from crates.io using the names and versions in the lockfile. MPL-2.0 crates retain their upstream terms. For `r-efi`, the upstream expression includes MIT and Apache-2.0 alternatives. SQLite is bundled through `rusqlite` and is in the public domain.
- The Microsoft Edge WebView2 Runtime embedded in the Windows installer is a separate redistributable under [Microsoft's terms](https://developer.microsoft.com/microsoft-edge/webview2/).

When updating dependencies, update the inventories, check upstream license changes and carry forward required notices. When distributing installers, make the corresponding source for that build available alongside the packages.
