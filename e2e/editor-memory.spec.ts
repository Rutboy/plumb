import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { corpus } from "../tests/fixtures/editor-audit/corpus";
import { openDay, putMarkdownNote, mutate, snapshot, test } from "./fixtures";
import type { Attachment } from "../src/model";

test.skip(process.env.EDITOR_PERFORMANCE_STAGE4 !== "true", "Opt-in production performance probe");

test("stage 4: warmed SPA retention across Journal, notes, boards, split and menus", async ({ page, context }) => {
  test.setTimeout(900_000);
  expect(new URL(page.url()).hostname).toBe("tauri.localhost");
  const editor = page.locator(".ProseMirror");
  const output = ".tooling/editor-audit/memory";
  await mkdir(output, { recursive: true });
  async function seedRegular(title: string, markdown: string) {
    const id = randomUUID();
    await mutate(page, { kind: "createNote", id, day: null, folderId: null, title });
    await mutate(page, { kind: "saveNote", id, title, revision: 0, markdown, tags: [], links: [] });
    return { id, title };
  }
  const small = await seedRegular("Memory final", "MEMORY-FINAL\n\n" + corpus.p25);
  const large = await seedRegular("Memory large", corpus.p500);
  const tables = await seedRegular("Memory tables", corpus.tables12);
  const media: string[] = [];
  for (let i = 0; i < 12; i++) {
    const file = await page.evaluate(async (index) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1920;
      canvas.height = 1280;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "rgb(" + [37, 71, 101].map((v) => (index * v) % 256).join(",") + ")";
      ctx.fillRect(0, 0, 1920, 1280);
      const data = await new Promise<ArrayBuffer>((resolve) =>
        canvas.toBlob((blob) => resolve(blob!.arrayBuffer()), "image/jpeg"),
      );
      const name = new TextEncoder().encode("memory.jpg");
      const bytes = new Uint8Array(4 + name.length + data.byteLength);
      new DataView(bytes.buffer).setUint32(0, name.length, true);
      bytes.set(name, 4);
      bytes.set(new Uint8Array(data), 4 + name.length);
      return (window as any).__TAURI_INTERNALS__.invoke("paste_attachment", bytes) as Promise<Attachment>;
    }, i);
    expect(file.kind).toBe("image");
    media.push("MEMORY-IMAGE-" + i + "\n\n![Photo " + i + "](/api/images/" + file.id + ")");
  }
  const images = await seedRegular("Memory media", media.join("\n\n"));
  await putMarkdownNote(page, "2026-05-20", "MEMORY-DAY-A");
  await putMarkdownNote(page, "2026-05-21", "MEMORY-DAY-B");
  const boardId = randomUUID(),
    id = randomUUID(),
    title = "Memory card";
  await mutate(page, { kind: "folder", id: boardId, name: "Memory board", parentId: null, filter: null });
  await mutate(page, { kind: "folderView", id: boardId, viewMode: "BOARD" });
  const columnId = (await snapshot(page)).columns!.find((c) => c.folderId === boardId)!.id;
  await mutate(page, { kind: "kanban", folderId: boardId, action: { kind: "createCard", id, columnId, title } });
  await mutate(page, { kind: "saveNote", id, revision: 0, markdown: corpus.tables12, title, tags: [], links: [] });
  await openDay(page, "2026-05-20");
  await expect(editor).toContainText("MEMORY-DAY-A");
  const origin = await page.evaluate(() => performance.timeOrigin);
  let transitions = 0,
    splitMounts = 0,
    menus = 0;
  let currentRound = -1;
  const navigate = async (note: typeof small, marker: string) => {
    await writeFile(
      `${output}/progress.json`,
      JSON.stringify({ round: currentRound, transitions, target: note.id, url: page.url() }),
    );
    await page
      .locator(".desktop-sidebar")
      .getByRole("link", { name: note.title, exact: true })
      .click({ timeout: 15000 });
    await expect(editor).toContainText(marker);
    transitions++;
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  };
  await navigate(tables, "AUDIT-T1");
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  // Inspect installed PM NodeView state without adding a production debug API.
  const prototype = await cdp.send("Runtime.evaluate", {
    expression: "Object.getPrototypeOf(document.querySelector('.milkdown-table-block').pmViewDesc.spec.view)",
    objectGroup: "memory-prototype",
  });
  expect(prototype.result.objectId).toBeTruthy();
  const views = async () => {
    const instances = await cdp.send("Runtime.queryObjects", {
      prototypeObjectId: prototype.result.objectId!,
      objectGroup: "memory-query",
    });
    try {
      const result = await cdp.send("Runtime.callFunctionOn", {
        objectId: instances.objects.objectId!,
        functionDeclaration:
          "function() { return this.map(view => ({ destroyed: view.isDestroyed, connected: view.dom.isConnected })); }",
        returnByValue: true,
      });
      return result.result.value as Array<{ destroyed: boolean; connected: boolean }>;
    } finally {
      await cdp.send("Runtime.releaseObjectGroup", { objectGroup: "memory-query" });
    }
  };
  const rows: object[] = [];
  const save = () =>
    writeFile(
      `${output}/memory.json`,
      JSON.stringify({ production: true, browserTracing: false, transitions, splitMounts, menus, rows }, null, 2),
    );
  const checkpoint = async (round: number) => {
    await expect(editor).toContainText("MEMORY-FINAL");
    await cdp.send("HeapProfiler.collectGarbage");
    const immediate = await views();
    // Milkdown's resolved initialization timeouts are bounded; distinguish them
    // from editors retained after the same settled UI and a full timeout window.
    await page.waitForTimeout(6000);
    await cdp.send("HeapProfiler.collectGarbage");
    const settled = await views(),
      metrics = await cdp.send("Performance.getMetrics"),
      dom = await cdp.send("Memory.getDOMCounters"),
      usage = await cdp.send("Runtime.getHeapUsage");
    rows.push({
      round,
      transitions,
      immediate,
      settled,
      dom,
      usage,
      metrics: Object.fromEntries(metrics.metrics.map((row) => [row.name, row.value])),
    });
    await save();
    expect(settled.filter((view) => !view.destroyed && view.connected)).toHaveLength(1);
    const chunks: string[] = [];
    const capture = (event: { chunk: string }) => {
      chunks.push(event.chunk);
    };
    cdp.on("HeapProfiler.addHeapSnapshotChunk", capture);
    try {
      await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
    } finally {
      cdp.off("HeapProfiler.addHeapSnapshotChunk", capture);
    }
    await writeFile(`${output}/settled-${round}.heapsnapshot`, chunks.join(""));
    expect(settled.filter((view) => view.destroyed)).toHaveLength(0);
  };
  const round = async (index: number) => {
    currentRound = index;
    const heavy = [large, tables, images][index % 3]!;
    await navigate(heavy, heavy === large ? "AUDIT-P500-1" : heavy === tables ? "AUDIT-T1" : "MEMORY-IMAGE-0");
    if (index % 5 === 0) {
      await page.locator('.desktop-sidebar [data-day="2026-05-20"] button').click();
      await expect(editor).toContainText("MEMORY-DAY-A");
      transitions++;
      await page.locator('.desktop-sidebar [data-day="2026-05-21"] button').click();
      await expect(editor).toContainText("MEMORY-DAY-B");
      transitions++;
    }
    if (index % 10 === 0) {
      await page.locator(".desktop-sidebar").getByRole("link", { name: "Memory board", exact: true }).click();
      transitions++;
      await page.locator(".kanban-card-note-open").click();
      splitMounts++;
      let peek = page.getByRole("complementary", { name: "Редактор заметки" });
      await expect(peek.locator(".ProseMirror")).toContainText("AUDIT-T1");
      await peek.getByRole("link", { name: "Раскрыть", exact: true }).click();
      transitions++;
      await expect(editor).toContainText("AUDIT-T1");
      await page.locator(".desktop-sidebar").getByRole("link", { name: "Memory board", exact: true }).click();
      transitions++;
      await page.locator(".kanban-card-note-open").click();
      splitMounts++;
      peek = page.getByRole("complementary", { name: "Редактор заметки" });
      await expect(peek.locator(".ProseMirror")).toContainText("AUDIT-T1");
      await peek.getByRole("button", { name: "Закрыть", exact: true }).click();
      await expect(peek).toHaveCount(0);
    }
    await navigate(small, "MEMORY-FINAL");
    await page.getByRole("button", { name: "Действия заметки", exact: true }).click();
    await page.keyboard.press("Escape");
    menus++;
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  };
  try {
    for (let index = 0; index < 20; index++) await round(index);
    await checkpoint(0);
    for (let index = 0; index < 100; index++) {
      await round(index);
      if ((index + 1) % 20 === 0) await checkpoint(index + 1);
    }
    await save();
  } finally {
    await cdp.send("Runtime.releaseObjectGroup", { objectGroup: "memory-prototype" });
  }
});
