# Dependency licensing

The [lockfile inventory](dependency-inventory.txt) covers npm and Cargo, including development and platform-specific dependencies. The [npm notices](../public/licenses/npm.txt) cover the frontend runtime dependency closure and Vite, its React plugin and Tailwind contributions to build output. The [Rust notices](../public/licenses/rust.txt) cover the union of Cargo's normal, non-proc-macro dependency trees for Windows x64, macOS arm64 and macOS x64. These trees give a conservative list of crates eligible to contribute runtime code before linking and dead-code elimination. The generator also includes the normal dependency tree of the embedded wasm32 document extractor. The license policy records the Wasmi and wasm-tools workspace licenses at the crates’ publishing revisions and the encoding_rs decoder and table notices. The native SQLite amalgamation and the Windows WebView2 loader were reviewed with their containing crates.

## Updating dependencies

For version-only changes, use the [application versioning tool](versioning.md).
It refreshes the lockfile checksums in the inventory. Verify the result with
`npm run licenses:check`.

1. Run `npm ci` with Node.js 24 and make stable Cargo available. Run `npm run licenses:generate` and review the resulting inventory and notice diffs. The same process applies to Dependabot changes.
2. Verify a new or changed expression against the exact upstream package, including source headers, embedded or generated code, nested notices, and repository-level terms. Review which files and platforms are affected. The generator uses npm lockfile metadata for development and target-specific entries. It retrieves a missing optional runtime package from its locked tarball and checks its integrity.
3. Use a reviewed permissive expression or add a version- and scope-specific decision to [the license policy](../scripts/license-policy.json) with its source and reasoning. Confirm every `AND` obligation and record the selected terms when an `OR` choice requires review. If terms remain ambiguous or incompatible, resolve them before accepting the change. Update the package's upstream attribution and source references when required.
4. For missing in-package material, store the verified upstream text in [license-materials](../scripts/license-materials) and link the exact revision or release from the policy. Keep copyright and required notices intact. Regenerate, run `npm run licenses:check`, and commit the updated artifacts alongside the lockfiles and any policy changes. CI fails on stale output, unreviewed expressions, missing runtime notice material or changed embedded notices.

MIT, BSD, ISC, Zlib, Unicode and Apache notices are carried forward where applicable. These permissive terms allow combination with AGPL-3.0-only while preserving the original notices and license terms. The open-source [FSF license list](https://www.gnu.org/licenses/license-list.html) documents compatibility with GPLv3, and [AGPLv3 §13](https://www.gnu.org/licenses/agpl-3.0.html#section13) addresses combination with GPLv3 code. The bundled MPL-2.0 files from `ical.js`, `option-ext` and Symphonia stay under MPL-2.0. Their exact unmodified source distributions are identified in the [third-party notices](../THIRD_PARTY_NOTICES.md) and the installer payload. See [Mozilla's MPL distribution FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/).

Keep installer resources and the corresponding source of the same revision available to recipients. CI opens the NSIS installer and the macOS APP and DMG and compares their notice files to the checkout.

## TinyASR

The [0.2.0 crate](https://crates.io/api/v1/crates/tinyasr/0.2.0/download)
identifies [1aeee83](https://github.com/dkaraush/tinyasr/tree/1aeee83863b9fd795a8b994965d379735dfdab67)
in its packaged VCS metadata. Its manifest, packaged LICENSE and README agree on
Apache-2.0. The crate contains Rust source and headers, with no external runtime
or bundled model files. The generated Rust notices include its license on all
three desktop targets. Recheck these terms on any version change.

The [model terms](https://huggingface.co/TelegramMessenger/TinyASR/blob/92e3cd22052e233b2eec70f91f5fafb6ceda338b/README.md)
and the upstream README cover the optional recognition and identification weights.
Retain the separate [Silero MIT notice](https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE)
in the installer even though its ONNX file is downloaded afterwards.
See the [package and validation contract](architecture.md#local-speech-package).

## Review of the 39 Rust crates previously missing a root notice

The table groups exact versions by the materials reviewed and their presence in the Windows and macOS runtime trees. For build-only or other-target packages, the source inventory retains their versions and terms. Reassess notices and embedded components before bringing any of them into a binary distribution.

| Crates | Runtime scope | License evidence and distribution treatment |
| --- | --- | --- |
| `alloc-stdlib 0.3.0` | Windows and macOS | BSD-3-Clause. The [Dropbox repository notice](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) is included in the installers. |
| `block2 0.6.2`, `objc2 0.6.5`, `objc2-encode 4.1.0`, `objc2-foundation 0.3.2` | macOS | MIT. Include the same workspace notice from the publishing revisions and the [publisher's MIT text](https://github.com/madsmtm/objc2/blob/ee9a7ada2131f5944b8750428e265c15632f2a19/LICENSE-MIT.txt). |
| `dispatch2 0.3.1`, `objc2-exception-helper 0.1.1`, `objc2-app-kit 0.3.2`, `objc2-core-foundation 0.3.2`, `objc2-quartz-core 0.3.2`, `objc2-uniform-type-identifiers 0.3.2`, `objc2-web-kit 0.3.2` | macOS | MIT selected from the upstream alternatives. Include the workspace notice and MIT text. The upstream notice describes the provenance of the generated Apple bindings. |
| `objc2-cloud-kit`, `objc2-core-data`, `objc2-core-graphics`, `objc2-core-image`, `objc2-core-location`, `objc2-core-text`, `objc2-io-surface`, `objc2-ui-kit`, `objc2-user-notifications` (all `0.3.2`) | Other targets or features | The [versioned workspace notice](https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md) offers Zlib, Apache-2.0 or MIT. |
| `webview2-com 0.39.1`, `webview2-com-sys 0.39.1` | Windows | Include the [upstream MIT license](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE). The MSVC static loader matches [Microsoft.Web.WebView2 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47). Include that SDK's license and notices as well. |
| `webview2-com-macros 0.8.1` | Build time | MIT in the [workspace](https://github.com/wravery/webview2-rs/blob/dffa41a8a46d3f5565eefbff2de57d38d399f158/LICENSE). The host macro generates callback code for the bindings, whose MIT notice is shipped. |
| `dlopen2 0.8.2`, `dlopen2_derive 0.4.3` | Other targets or features | [Workspace MIT license](https://github.com/OpenByteDev/dlopen2/blob/cc80e4a0a90d499b677fdf7743699b4b3a43a989/LICENSE). |
| `jni-sys-macros 0.4.1`, `ndk-context 0.1.1`, `ndk 0.9.0`, `ndk-sys 0.6.0+11769913` | Android | MIT or Apache-2.0 in the [JNI](https://github.com/jni-rs/jni-sys/tree/64d77b7a5f119d7b55b4e2c169a4668067ff59e6), [NDK](https://github.com/rust-mobile/ndk/tree/49bbbba16c58ff63cb8a0ad0eca5a9fb7ecaec25) and [NDK context](https://github.com/rust-windowing/android-ndk-rs/tree/10f2ba388fca20f7349996ebae26ccda7a6fda5c) workspace texts. |
| `libappindicator-sys 0.10.0` | Linux | Apache-2.0 or MIT in the [upstream workspace](https://github.com/tauri-apps/libappindicator-rs/tree/d9cfa26a20f9f1f91869d0253acd7d5adeda9999). |
| `cesu8 1.1.0` | Other targets or features | [Packaged README and COPYRIGHT-RUST.txt](https://docs.rs/crate/cesu8/1.1.0/source/) identify the Rust project attribution and Apache-2.0 or MIT terms. |
| `r-efi 5.3.0`, `r-efi 7.2.0` | UEFI | The upstream AUTHORS files confirm MIT, Apache-2.0 or LGPL-2.1-or-later alternatives. The review records MIT. [5.3.0](https://github.com/r-efi/r-efi/blob/97b55bed1c2c91dcbf787674849f05337ff80b33/AUTHORS), [7.2.0](https://github.com/r-efi/r-efi/blob/c0371abfefa6e779867c378f62f750747e320ca9/AUTHORS) |
| `rsqlite-vfs 0.2.0` | WebAssembly | Published Cargo manifest declares MIT. The [upstream workspace](https://github.com/Spxg/sqlite-wasm-rs/tree/3d8318430bacd7d6a1aafdf5b5e54fb0fee8d451) supplies the license. |
| `selectors 0.41.0` | Build time | [Source headers](https://github.com/servo/stylo/blob/34d25f741765a0bdb894f8271852e633299352d8/selectors/lib.rs) apply MPL-2.0. |
| `tauri-plugin 2.8.1` | Build time | MIT or Apache-2.0 in the [Tauri publishing revision](https://github.com/tauri-apps/tauri/tree/e8a798648533627cda58889c09ec970a47e56dc8). |
| `winapi-i686-pc-windows-gnu 0.4.0`, `winapi-x86_64-pc-windows-gnu 0.4.0` | Windows GNU | Sources carry winapi-rs developer notices. [The upstream workspace](https://github.com/retep998/winapi-rs/tree/0.3) supplies the MIT and Apache-2.0 texts. The Windows installer uses MSVC. |

Apple system frameworks are dynamically linked from macOS. Plumb packages its build outputs and does not bundle Xcode or the SDK. The objc2 notices retain upstream's caveat about SDK-derived bindings. The [Xcode agreement, §2.2.D](https://www.apple.com/legal/sla/docs/xcode.pdf) addresses distribution of macOS applications outside the Mac App Store.

## Media executables

The desktop bundle adds separately built FFmpeg and ffprobe 8.1.4 executables
under LGPL-2.1-or-later. They communicate through inherited standard handles
and have no Cargo or npm dependency. The [build recipe](../scripts/build-media.sh)
pins the SHA-256 of the unmodified upstream source archive and disables
networking, automatic library discovery, GPL and nonfree components. Only the
listed demuxers, audio decoders, AAC and PCM encoders and required filters are
enabled. `fd` and `pipe` are the only protocols. The installer includes the
upstream LGPL notice and exact source reference under `licenses/ffmpeg/`.

For distribution, make the [8.1.4 source archive](https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz)
and this release's build recipe available alongside the matching installers.
Verify the notices and the two executables in each delivered package and confirm
that the packaged programs have no third-party dynamic library requirements.
The separate FFmpeg used to generate synthetic fixtures is test tooling.
