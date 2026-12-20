---
name: plumb-debug
description: Diagnose intermittent or ambiguous Plumb bugs, especially autosave, attachment transfer, IPC, or differences between desktop WebViews.
---

# Diagnose a Plumb defect

Capture a synthetic reproduction. Record the OS, WebView, run mode (browser,
Tauri dev or installed), library schema and observed expected/actual results
as applicable. Compare an affected and working case. Choose the smallest
observation that can rule out a competing cause before editing.

- For save or close problems, trace the draft and expected revision from
  [autosave](../../../src/autosave.ts) through
  [IPC](../../../src/platform.ts) to the committed revision in the
  [store](../../../src-tauri/src/store.rs). Check ordering, stale revisions,
  failed writes, retry and close/navigation independently. Use synthetic
  Markdown and keep the failed draft available.
- For media, compare the entered reference, native path resolution, staged
  file, database reference and rendered local asset. Distinguish an unavailable
  attachment from an unavailable library.
- For WebView differences, compare the same workflow on the affected native
  engine. Check focus, input method, shortcuts and pointer/drag behavior where
  relevant. A matching browser result establishes only the browser observation.

Record each discriminating result and revise the hypothesis when evidence
contradicts it. Once the cause is demonstrated, implement a focused change and
check the original failure and a nearby unaffected flow through
[plumb-verify](../plumb-verify/SKILL.md). Report specific missing evidence if the
problem cannot be reproduced.
