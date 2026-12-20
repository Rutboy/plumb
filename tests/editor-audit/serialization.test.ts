import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { KakDelaEditor } from "@/lib/editor/kakdela-editor";
import { corpus } from "../fixtures/editor-audit/corpus";

it.skipIf(process.env.EDITOR_AUDIT_BENCHMARK !== "true")(
  "serialization of the stage-0 P25/P100/P500/T12 corpus",
  async () => {
    const rows = [];
    for (const name of ["p25", "p100", "p500", "tables12"] as const) {
      const root = document.createElement("main");
      document.body.append(root);
      const editor = new KakDelaEditor({ root, initialValue: corpus[name] });
      try {
        await editor.create();
        const canonical = editor.getMarkdown();
        for (let i = 0; i < 20; i++) editor.getMarkdown();
        const samples = [];
        for (let i = 0; i < 100; i++) {
          const start = performance.now();
          const markdown = editor.getMarkdown();
          samples.push(performance.now() - start);
          expect(markdown).toBe(canonical);
        }
        samples.sort((a, b) => a - b);
        rows.push({ name, bytes: Buffer.byteLength(canonical), medianMs: samples[49], p95Ms: samples[94] });
      } finally {
        await editor.destroy();
        root.remove();
      }
    }
    const output = process.env.EDITOR_AUDIT_OUTPUT ?? ".tooling/editor-audit/serialization";
    mkdirSync(output, { recursive: true });
    writeFileSync(
      path.join(output, "serialization.json"),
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
);
