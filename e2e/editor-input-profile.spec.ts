import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";
import { corpus } from "../tests/fixtures/editor-audit/corpus";
import { openNote, test } from "./fixtures";

const maxRun = (text: string) => Math.max(0, ...(text.match(/x+/g) ?? []).map((value) => value.length));

for (const kind of ["p25", "p100", "p500", "tables12"] as const) {
  test(`@input-profile: ${kind} paired 100-sample typing latency and canonical content`, async ({ page }) => {
    test.setTimeout(120_000);
    const { editor, read } = await openNote(page, corpus[kind]);
    const marker = kind === "tables12" ? "AUDIT-T1" : `AUDIT-P${kind.slice(1)}-1`;
    await expect(editor).toContainText(marker);
    await editor
      .locator(kind === "tables12" ? "td" : "p")
      .first()
      .click();
    await page.keyboard.press("End");
    const before = (await read()).revision;
    for (let index = 0; index < 5; index++) await page.keyboard.press("x", { delay: 40 });
    const capture = await editor.evaluateHandle((element) => {
      const samples: number[] = [];
      let keysInEditor = 0;
      let inputEvents = 0;
      const listener = (event: KeyboardEvent) => {
        if (event.key !== "x") return;
        if (event.target instanceof Node && element.contains(event.target)) keysInEditor++;
        const start = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => samples.push(performance.now() - start)));
      };
      const input = (event: Event) => {
        if (event.target instanceof Node && element.contains(event.target)) inputEvents++;
      };
      window.addEventListener("keydown", listener, true);
      window.addEventListener("input", input, true);
      return {
        samples,
        diagnostics: () => ({ keysInEditor, inputEvents }),
        stop: () => {
          window.removeEventListener("keydown", listener, true);
          window.removeEventListener("input", input, true);
        },
      };
    });
    for (let index = 0; index < 100; index++) await page.keyboard.press("x", { delay: 40 });
    await expect.poll(() => capture.evaluate(({ samples }) => samples.length)).toBe(100);
    const { samples, input } = await capture.evaluate(({ samples, stop, diagnostics }) => {
      stop();
      return { samples, input: diagnostics() };
    });
    await capture.dispose();
    samples.sort((a, b) => a - b);
    const dom = await editor.evaluate((element) => ({
      xCount: Math.max(0, ...(element.textContent?.match(/x+/g) ?? []).map((value) => value.length)),
      editable: element.getAttribute("contenteditable"),
      focused: element.contains(document.activeElement),
    }));
    let canonicalMaxX = 0;
    let canonicalVerified = false;
    try {
      await expect
        .poll(async () => {
          const markdown = (await read()).markdown;
          canonicalMaxX = maxRun(markdown);
          return markdown;
        })
        .toContain("x".repeat(105));
      canonicalVerified = true;
    } finally {
      const revisions = (await read()).revision - before;
      const output = process.env.EDITOR_AUDIT_OUTPUT ?? ".tooling/editor-audit/input";
      await mkdir(output, { recursive: true });
      await writeFile(
        path.join(output, `input-${kind}.json`),
        JSON.stringify(
          {
            sha: process.env.EDITOR_AUDIT_SHA ?? null,
            kind,
            medianMs: samples[49],
            p95Ms: samples[94],
            maxMs: samples[99],
            sampleDurationsMs: samples,
            input,
            dom,
            revisions,
            canonicalMaxX,
            canonicalVerified,
          },
          null,
          2,
        ),
      );
    }
  });
}
