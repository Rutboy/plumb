import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { editorViewCtx } from "@milkdown/kit/core";
import { undo } from "@milkdown/kit/prose/history";
import { expect, it, vi } from "vitest";

import { KakDelaEditor } from "@/lib/editor/kakdela-editor";
import {
  getBlockActionItems,
  openBlockActions,
  runBlockAction,
} from "@/lib/editor/kakdela-editor/feature/block-edit/block-actions";
import { editorTaskBindings } from "@/lib/editor/kakdela-editor/feature/list-item/tasks";
import { corpus, table } from "../fixtures/editor-audit/corpus";

function percentiles(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return { p50: sorted[49], p95: sorted[94] };
}

it.skipIf(process.env.EDITOR_AUDIT_BENCHMARK !== "true")(
  "profiles duplication on the editor audit corpus",
  async () => {
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [new DOMRect(0, 0, 10, 18)] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect(0, 0, 10, 18) },
    });
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const rows = [];
    const cases = {
      p500: corpus.p500,
      tasks500: `${corpus.tasks500}\n\n${corpus.p100}`,
      tables12: corpus.tables12,
      wideTable: `${table("Wide", 35, 10)}\n\n${corpus.p100}`,
      nested: `${corpus.nested}\n\n${corpus.p500}`,
    };
    try {
      for (const [name, markdown] of Object.entries(cases)) {
        const root = document.body.appendChild(document.createElement("main"));
        const editor = new KakDelaEditor({ root, initialValue: markdown, experience: "mobile" });
        try {
          await editor.create();
          const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
          view.setProps({ handleScrollToSelection: () => true });
          const before = editor.getMarkdown();
          const bindings = editorTaskBindings(view.state.doc);
          const menuMs: number[] = [];
          const copyMs: number[] = [];
          for (let index = 0; index < 120; index += 1) {
            const menuStart = performance.now();
            const opened = openBlockActions(view, "desktop", 0);
            const available = getBlockActionItems(view).some((item) => item.id === "duplicate" && !item.disabled);
            const copyStart = performance.now();
            const copied = runBlockAction(view, "duplicate");
            const end = performance.now();
            expect(opened && available && copied).toBe(true);
            if (index >= 20) {
              menuMs.push(copyStart - menuStart);
              copyMs.push(end - copyStart);
            }
            expect(undo(view.state, view.dispatch)).toBe(true);
          }
          expect(editor.getMarkdown()).toBe(before);
          expect(editorTaskBindings(view.state.doc)).toEqual(bindings);
          rows.push({ name, operations: copyMs.length, menuMs: percentiles(menuMs), copyMs: percentiles(copyMs) });
        } finally {
          await editor.destroy();
          root.remove();
        }
      }
    } finally {
      for (const result of timeouts.mock.results) if (result.type === "return") clearTimeout(result.value);
      timeouts.mockRestore();
    }
    const output = process.env.EDITOR_AUDIT_OUTPUT ?? ".tooling/editor-audit/block-duplicate";
    mkdirSync(output, { recursive: true });
    writeFileSync(
      path.join(output, "block-duplicate.json"),
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          sha: process.env.EDITOR_AUDIT_SHA ?? null,
          rows,
        },
        null,
        2,
      ),
    );
  },
  120_000,
);
