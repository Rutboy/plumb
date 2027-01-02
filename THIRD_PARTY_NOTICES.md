# Third-party notices

Plumb includes editor, UI, styling, date, Markdown, task and calendar code and tests adapted from KakDela 3.1.1 (revision `3352679a0c42151764ebebb6d788dff994d4bc78`). The project owner authorized use of the inherited code, design and graphics. Project-owned source is distributed under [AGPL-3.0-only](LICENSE). Upstream material listed below retains its own terms.

## Source-derived and embedded material

- Milkdown Crepe 7.22.1 and adapted Milkdown component code, copyright (c) 2020-present Mirone, [MIT notice](src/lib/editor/kakdela-editor/LICENSE.crepe).
- Marker delimiter code adapted from `micromark-extension-gfm-strikethrough` 2.1.0, copyright (c) 2020 Titus Wormer, [MIT notice](src/lib/editor/kakdela-editor/marker/LICENSE.micromark-extension-gfm-strikethrough).
- Inter font, [SIL Open Font License 1.1](public/fonts/OFL.inter.txt).
- shadcn-derived primitives, copyright (c) 2023 shadcn, [MIT notice](public/licenses/LICENSE.shadcn).

FullCalendar React 7.2.0 is distributed with a local patch for resize scheduling. Timed drag hit rectangles are fixed upstream. Its [MIT notice](scripts/LICENSE.fullcalendar) and published package notices are retained. The [patch](scripts/patch-fullcalendar.mjs) verifies upstream source hashes before modifying the sizing chunk.

## Dependency review

- The [npm notices](public/licenses/npm.txt) cover the runtime dependency tree and license-bearing frontend build output. The locked `@codemirror/*` and `@lezer/*` packages use MIT. Plumb uses DOMPurify under its Apache-2.0 option. Unmodified `ical.js` 2.2.1 files are available under MPL-2.0 in the [exact npm source package](https://registry.npmjs.org/ical.js/-/ical.js-2.2.1.tgz).
- The [Rust notices](public/licenses/rust.txt) identify crates in the Windows x64 and both macOS release dependency trees and provide exact upstream source-package links. The unmodified MPL-2.0 files of `option-ext` 0.2.0 are available in the [exact crate source package](https://crates.io/api/v1/crates/option-ext/0.2.0/download). The unmodified Symphonia 0.6.1 crates remain under MPL-2.0. Their exact source packages are linked individually in the Rust notices. The Opus decoder uses the MIT option from its upstream source revision. The SQLite amalgamation bundled via `rusqlite` and `libsqlite3-sys` is [public domain](https://www.sqlite.org/copyright.html). The Rust wrappers retain their own licenses.
- The Windows binary includes the statically linked WebView2 SDK loader. Its Microsoft license and notices are included with the Rust notices. The Windows installer also embeds the unmodified Evergreen Standalone Installer for the separate WebView2 Runtime. [Microsoft WebView2 distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)
- The [full dependency inventory](docs/dependency-inventory.txt) includes tooling, tests and other platforms from both lockfiles. The [license review](docs/dependency-licenses.md) records the release scope and upstream notice sources.

When distributing installers, make the corresponding source for that build available alongside the packages and retain the source references in the notices.

## Local speech recognition

The desktop binary links [tinyasr 0.2.0](https://crates.io/crates/tinyasr/0.2.0).
Its Apache License 2.0 is included in the Rust notices. The optional English,
Russian and Ukrainian recognizer and TinyLID weights come from the same
[upstream revision](https://github.com/dkaraush/tinyasr/tree/1aeee83863b9fd795a8b994965d379735dfdab67/models)
under [Apache-2.0](https://github.com/dkaraush/tinyasr/blob/1aeee83863b9fd795a8b994965d379735dfdab67/LICENSE).
See the [Telegram model card](https://huggingface.co/TelegramMessenger/TinyASR/tree/92e3cd22052e233b2eec70f91f5fafb6ceda338b)
and [YODAS v3 training data attribution](https://huggingface.co/datasets/espnet/yodas3).
Voice activity detection uses [Silero VAD](https://github.com/snakers4/silero-vad),
copyright (c) 2020-present Silero Team, [MIT](public/licenses/LICENSE.silero-vad).
Plumb downloads the three model files only on request.

## FFmpeg media tools

The installer includes FFmpeg and ffprobe 8.1.4. FFmpeg is copyright the FFmpeg
developers and is distributed under LGPL-2.1-or-later. The installer includes
the license text and the corresponding source reference in `licenses/ffmpeg/`.
The unmodified source is
[ffmpeg-8.1.4.tar.xz](https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz).
The [build recipe](scripts/build-media.sh) records the source digest and options.
