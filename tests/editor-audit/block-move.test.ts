import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { expect, it } from "vitest";

import { KakDelaEditor } from "@/lib/editor/kakdela-editor";
import { moveCurrentBlockCommand } from "@/lib/editor/kakdela-editor/commands/move-block";
import { corpus } from "../fixtures/editor-audit/corpus";

it.skipIf(process.env.EDITOR_AUDIT_BENCHMARK !== "true")(
  "profiles repeated movement on the editor audit corpus",
  async () => {
    const rows = [];
    const sources = {
      p25: corpus.p25,
      p100: corpus.p100,
      p500: corpus.p500,
      tasks500: corpus.tasks500,
      tables12: `Before\n\n${corpus.tables12}\n\nAfter`,
      media: `Before\n\nMarker\n\n${corpus.images}\n\nAfter`,
    };
    for (const [name, markdown] of Object.entries(sources)) {
      const root = document.body.appendChild(document.createElement("main"));
      const editor = new KakDelaEditor({ root, initialValue: markdown });
      try {
        await editor.create();
        const { view, commands } = editor.editor.action((ctx) => ({
          view: ctx.get(editorViewCtx),
          commands: ctx.get(commandsCtx),
        }));
        view.setProps({ handleScrollToSelection: () => true });
        const position = name === "tasks500" ? 3 : name === "tables12" ? 1 : view.state.doc.child(0).nodeSize + 1;
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
        const before = editor.getMarkdown();
        const sample = (index: number) =>
          commands.call(
            moveCurrentBlockCommand.key,
            (index % 2 === 0) === (position === 1 || name === "tasks500") ? "down" : "up",
          );
        for (let index = 0; index < 20; index += 1) expect(sample(index)).toBe(true);
        const samples = [];
        globalThis.gc?.();
        const heapBefore = process.memoryUsage().heapUsed;
        let heapPeak = heapBefore;
        for (let index = 0; index < 100; index += 1) {
          const start = performance.now();
          const moved = sample(index);
          samples.push(performance.now() - start);
          expect(moved).toBe(true);
          heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
        }
        globalThis.gc?.();
        samples.sort((a, b) => a - b);
        expect(editor.getMarkdown()).toBe(before);
        rows.push({
          name,
          operations: samples.length,
          medianMs: samples[49],
          p95Ms: samples[94],
          heapPeakDeltaBytes: heapPeak - heapBefore,
          heapRetainedDeltaBytes: process.memoryUsage().heapUsed - heapBefore,
        });
      } finally {
        await editor.destroy();
        root.remove();
      }
    }
    const output = process.env.EDITOR_AUDIT_OUTPUT ?? ".tooling/editor-audit/block-move";
    mkdirSync(output, { recursive: true });
    writeFileSync(
      path.join(output, "block-move.json"),
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          sha: process.env.EDITOR_AUDIT_SHA ?? null,
          exposedGC: typeof globalThis.gc === "function",
          rows,
        },
        null,
        2,
      ),
    );
  },
  120_000,
);
