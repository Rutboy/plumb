# Source provenance and license proposal

Plumb is derived from the KakDela checkout at revision `3352679a0c42151764ebebb6d788dff994d4bc78`. It includes selected editor, UI, styling, date, Markdown, task and calendar code and tests. The source checkout had no project-wide license grant in its root. The release owner must confirm rights to redistribute the KakDela-owned code and any design assets before publication.

The proposed license for project-owned Plumb code is MIT. Its short permissive terms allow reuse and modification across desktop and mobile distributions while preserving the project’s copyright and permission notice. The repository has no project license file pending the owner’s decision. [Open Source Initiative MIT text](https://opensource.org/license/mit)

## Source-derived and embedded material

- Milkdown Crepe 7.22.1 and adapted Milkdown component code, copyright (c) 2020-present Mirone, MIT. The original notice is in `src/lib/editor/kakdela-editor/LICENSE.crepe`.
- Marker delimiter code adapted from `micromark-extension-gfm-strikethrough` 2.1.0, copyright (c) 2020 Titus Wormer, MIT. The original notice is in `src/lib/editor/kakdela-editor/marker/LICENSE.micromark-extension-gfm-strikethrough`.
- Inter font, SIL Open Font License 1.1. The original font notice is in `public/fonts/OFL.inter.txt`.
- The shadcn-derived primitives retain the upstream MIT notice, copyright (c) 2023 shadcn, in `public/licenses/LICENSE.shadcn`.

## Dependency review

Runtime JS includes React, Milkdown and its plugins, Radix/Base UI, cropperjs, date-fns, DOMPurify, Lucide, remark, Sonner, Zod and an unmodified `ical.js` package. `ical.js` uses MPL-2.0. DOMPurify offers Apache-2.0 or MPL-2.0 terms. Lucide uses ISC. Most other direct runtime JS packages use MIT, with Apache-2.0 options in the UI utilities and Tauri stack. Rust includes Tauri, its dialog/opener integration, serde, uuid, rusqlite and bundled SQLite. SQLite is public domain. The Microsoft WebView2 Runtime embedded in the Windows installer is a separate redistributable.

Exact dependency versions are recorded in `package-lock.json` and `src-tauri/Cargo.lock`. See [the unmodified ical.js source](https://github.com/kewisch/ical.js/tree/v2.2.1) and the bundled dependency notices in `public/licenses/`. Re-run the inventory for the final release targets and review any entries lacking distributed notice text.
