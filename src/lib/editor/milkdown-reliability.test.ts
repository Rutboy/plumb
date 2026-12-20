import { editorViewCtx } from "@milkdown/kit/core";
import { redo, undo } from "@milkdown/kit/prose/history";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  acceptMarkdownUpdate,
  applyExternalMarkdown,
  beginDestructiveMarkdownBarrier,
  cancelDestructiveMarkdownBarrier,
  clearStoredMarksAtTextblockEnd,
  createMarkdownPersistenceController,
  createReliableMarkdownListener,
  replaceMarkdownDiscardingLocalDraft,
} from "@/lib/editor/milkdown-reliability";
import { KakDelaEditorBuilder } from "@/lib/editor/kakdela-editor/core";
import { getBlockTargetRange } from "@/lib/editor/kakdela-editor/commands/block-target";
import { duplicateBlock } from "@/lib/editor/kakdela-editor/commands/duplicate-block";
import { refreshConnectionBindings } from "@/lib/editor/kakdela-editor/connections/plugin";

const editors: KakDelaEditorBuilder[] = [];
const roots: HTMLElement[] = [];
const realisticLongNote = readFileSync(resolve(process.cwd(), "tests/fixtures/editor-sync-race.md"), "utf8")
  .replace(/\r\n/g, "\n")
  .trimEnd();

function noteAtLeast(length: number): string {
  const paragraph = "Абзац с **форматированием**, Unicode 😀 и [ссылкой](https://example.test).";
  let markdown = realisticLongNote;
  while (markdown.length < length) markdown += `\n\n${paragraph}`;
  return markdown;
}

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  vi.useRealTimers();
  roots.splice(0).forEach((root) => root.remove());
});

async function createReliableEditor(markdown: string, onChange = vi.fn(), onDirty = vi.fn(), onSettled = vi.fn()) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const controller = createMarkdownPersistenceController(markdown);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editor.editor.use([
    createReliableMarkdownListener(controller, () => ({ onChange, onDirty, onSettled })),
    clearStoredMarksAtTextblockEnd,
  ]);
  editors.push(editor);
  await editor.create();
  return { controller, editor, onChange, onDirty, onSettled };
}

describe("Milkdown runtime reliability", () => {
  it("keeps a visible editing line after a selection without saving it until the user types", async () => {
    const markdown = "Journal **bold**[^day]\n\n[^day]: Synthetic Journal source";
    const harness = await createReliableEditor(markdown);
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    expect(view.state.doc.lastChild?.type.name).toBe("footnote_definition");

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
    expect(view.state.doc.lastChild?.type.name).toBe("paragraph");
    expect(harness.controller.dirtySinceEmit).toBe(false);
    expect(harness.onDirty).not.toHaveBeenCalled();
    expect(undo(view.state, view.dispatch)).toBe(false);
    expect(harness.controller.lastSerializedMarkdown).toBe(harness.editor.getMarkdown());
    acceptMarkdownUpdate(harness.controller, harness.editor.getMarkdown(), harness.onChange);
    expect(harness.onChange).not.toHaveBeenCalled();

    view.dispatch(view.state.tr.insertText("Authored text", view.state.doc.content.size - 1));
    expect(harness.controller.dirtySinceEmit).toBe(true);
    acceptMarkdownUpdate(harness.controller, harness.editor.getMarkdown(), harness.onChange);
    expect(harness.onChange).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Authored text"));
    expect(harness.editor.getMarkdown()).toContain("[^day]: Synthetic Journal source");
  });

  it("preserves a pending block duplication when a selection creates the editing line", async () => {
    const harness = await createReliableEditor("Journal\n\n[^day]: Synthetic Journal source");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const source = getBlockTargetRange(view.state.doc, 0, 1)!;
    expect(duplicateBlock(view, source, view.dispatch)).toBe(true);
    expect(harness.controller.dirtySinceEmit).toBe(true);
    expect(view.state.doc.lastChild?.type.name).toBe("footnote_definition");
    const revision = harness.controller.localRevision;

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
    expect(view.state.doc.lastChild?.type.name).toBe("paragraph");
    expect(harness.controller.localRevision).toBe(revision);
    acceptMarkdownUpdate(harness.controller, harness.editor.getMarkdown(), harness.onChange);
    expect(harness.onChange).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Journal\n\nJournal"));
  });

  it("persists an explicit connection binding even when Markdown stays identical", async () => {
    const harness = await createReliableEditor("[[Target]]\n");
    const markdown = harness.editor.getMarkdown();
    refreshConnectionBindings(
      harness.editor.editor,
      {
        search: async () => [],
        onActivate: () => {},
        getBindings: () => [{ kind: "WIKI", ordinal: 0, targetId: "chosen-target" }],
      },
      true,
    );
    expect(harness.controller.dirtySinceEmit).toBe(true);
    expect(harness.onDirty).toHaveBeenCalledOnce();
    expect(harness.editor.getMarkdown()).toBe(markdown);
    acceptMarkdownUpdate(harness.controller, markdown, harness.onChange, harness.onSettled);
    expect(harness.onSettled).toHaveBeenCalledWith(markdown);
  });

  it("keeps stored connection hydration clean while preserving the next user edit", async () => {
    const harness = await createReliableEditor("[[Target]] @Анна\n");
    const before = harness.editor.getMarkdown();
    const revision = harness.controller.localRevision;
    refreshConnectionBindings(harness.editor.editor, {
      search: async () => [],
      onActivate: () => {},
      getBindings: () => [
        { kind: "WIKI", ordinal: 0, targetId: "target-id" },
        { kind: "MEMBER", ordinal: 0, targetId: "member-id" },
      ],
    });
    expect(harness.controller.dirtySinceEmit).toBe(false);
    expect(harness.controller.localRevision).toBe(revision);
    expect(harness.onDirty).not.toHaveBeenCalled();
    expect(harness.editor.getMarkdown()).toBe(before);
    harness.editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(view.state.doc.firstChild!.firstChild!.marks.some((mark) => mark.attrs.targetId === "target-id")).toBe(
        true,
      );
      view.dispatch(view.state.tr.insertText("!", view.state.doc.content.size - 1));
    });
    expect(harness.controller.dirtySinceEmit).toBe(true);
    expect(harness.onDirty).toHaveBeenCalledOnce();
    acceptMarkdownUpdate(harness.controller, harness.editor.getMarkdown(), harness.onChange);
    expect(harness.onChange).toHaveBeenCalledWith(`${before.trimEnd()}!\n`);
  });

  it.each([1, 3])("retains %s active empty trailing paragraphs when the server echoes Markdown", async (count) => {
    const harness = await createReliableEditor("Tail\n");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    for (let index = 0; index < count; index++) {
      view.dispatch(view.state.tr.insert(view.state.doc.content.size, view.state.schema.nodes.paragraph.create()));
    }
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    view.focus();
    acceptMarkdownUpdate(harness.controller, harness.editor.getMarkdown(), harness.onChange);
    expect(view.state.selection.$head.parent.content.size).toBe(0);
    applyExternalMarkdown(harness.editor.editor, harness.controller, "Tail\n");
    expect(view.state.doc.childCount).toBe(count + 1);
    expect(view.state.selection.$head.parent.content.size).toBe(0);
    const emitted = harness.onChange.mock.calls.length;
    acceptMarkdownUpdate(harness.controller, harness.editor.getMarkdown(), harness.onChange);
    expect(harness.onChange).toHaveBeenCalledTimes(emitted);
    view.dispatch(view.state.tr.insertText("x"));
    expect(view.state.doc.lastChild!.textContent).toBe("x");
    expect(view.state.doc.firstChild!.textContent).toBe("Tail");
  });

  it.each(["changed content", "inactive editor", "selected range"])(
    "applies a remote patch with an empty tail for %s",
    async (reason) => {
      const harness = await createReliableEditor("Tail\n");
      const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
      view.dispatch(view.state.tr.insert(view.state.doc.content.size, view.state.schema.nodes.paragraph.create()));
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
      if (reason !== "inactive editor") view.focus();
      if (reason === "selected range")
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, view.state.selection.head)));
      acceptMarkdownUpdate(harness.controller, harness.editor.getMarkdown(), harness.onChange);
      applyExternalMarkdown(
        harness.editor.editor,
        harness.controller,
        reason === "changed content" ? "Remote\n" : "Tail\n",
      );
      expect(view.state.doc.childCount).toBe(1);
      expect(view.state.doc.firstChild!.textContent).toBe(reason === "changed content" ? "Remote" : "Tail");
    },
  );

  it("bounds local emission delay at 220ms during uninterrupted typing", async () => {
    const harness = await createReliableEditor("A");
    vi.useFakeTimers();
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    for (let index = 0; index < 30; index++) {
      view.dispatch(view.state.tr.insertText("x", view.state.doc.content.size - 1));
      await vi.advanceTimersByTimeAsync(100);
      if (index === 2) expect(harness.onChange).toHaveBeenCalledOnce();
    }
    expect(harness.onChange).toHaveBeenCalledTimes(10);
    expect(harness.onChange).toHaveBeenLastCalledWith(`A${"x".repeat(30)}\n`);
    // Selection transactions and a flush of unchanged text must not echo-save.
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    await vi.advanceTimersByTimeAsync(300);
    expect(harness.onChange).toHaveBeenCalledTimes(10);
  });

  it.each([
    ["short", "Короткая заметка"],
    ["realistic 3,500-character", realisticLongNote],
    ["near the FREE limit", noteAtLeast(4_900)],
    ["long Premium", noteAtLeast(25_000)],
  ])(
    "raises the dirty barrier synchronously for a %s document",
    async (_label, markdown) => {
      const harness = await createReliableEditor(markdown);
      vi.useFakeTimers();
      const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
      const localParagraph = "\nЛокальный абзац остаётся в документе.";

      view.dispatch(view.state.tr.insertText(localParagraph, view.state.doc.content.size - 1));
      applyExternalMarkdown(harness.editor.editor, harness.controller, markdown);

      expect(harness.controller.dirtySinceEmit).toBe(true);
      expect(harness.controller.localRevision).toBe(1);
      expect(harness.editor.getMarkdown()).toContain(localParagraph.trim());
      await vi.advanceTimersByTimeAsync(250);
      expect(harness.editor.getMarkdown()).toContain(localParagraph.trim());
      expect(harness.onChange).toHaveBeenCalledWith(expect.stringContaining(localParagraph.trim()));
    },
    15_000,
  );

  it("protects a large one-transaction paste from an older external snapshot", async () => {
    const harness = await createReliableEditor(realisticLongNote);
    vi.useFakeTimers();
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const pasted = Array.from({ length: 80 }, (_value, index) => `Вставленный абзац ${index + 1}`).join("\n");

    view.dispatch(view.state.tr.insertText(`\n${pasted}`, view.state.doc.content.size - 1));
    applyExternalMarkdown(harness.editor.editor, harness.controller, realisticLongNote);

    expect(harness.controller.dirtySinceEmit).toBe(true);
    expect(harness.editor.getMarkdown()).toContain("Вставленный абзац 80");
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.onChange).toHaveBeenCalledWith(expect.stringContaining("Вставленный абзац 80"));
  }, 15_000);

  it("marks a transaction dirty synchronously and flushes it when destroyed before the listener debounce", async () => {
    const harness = await createReliableEditor("A");
    harness.editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("x", 2));
    });

    expect(harness.onDirty).toHaveBeenCalledOnce();
    expect(harness.onChange).not.toHaveBeenCalled();

    editors.splice(editors.indexOf(harness.editor), 1);
    await harness.editor.destroy();
    expect(harness.onChange).toHaveBeenCalledWith("Ax\n");
  });

  it("settles the dirty guard when type and Undo return to the emitted document", async () => {
    vi.useFakeTimers();
    const harness = await createReliableEditor("A");
    harness.editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("x", 2));
      expect(undo(view.state, view.dispatch)).toBe(true);
    });

    expect(harness.onDirty).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);

    expect(harness.onChange).not.toHaveBeenCalled();
    expect(harness.onSettled).toHaveBeenCalledWith("A\n");
    expect(harness.controller.dirtySinceEmit).toBe(false);
  });

  it("does not resurrect a draft whose destructive action succeeded", async () => {
    vi.useFakeTimers();
    const harness = await createReliableEditor("A");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dispatch(view.state.tr.insertText("x", 2));

    // Deletion starts before either Milkdown listener has serialized the
    // transaction. Its delayed callback must not enqueue the old body.
    beginDestructiveMarkdownBarrier(harness.controller);
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.onChange).not.toHaveBeenCalled();

    expect(replaceMarkdownDiscardingLocalDraft(harness.editor.editor, harness.controller, "")).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.editor.getMarkdown()).toBe("");
    expect(harness.onChange).not.toHaveBeenCalled();

    editors.splice(editors.indexOf(harness.editor), 1);
    await harness.editor.destroy();
    expect(harness.onChange).not.toHaveBeenCalled();
  });

  it("clears pre-replacement Undo and Redo history", async () => {
    const undoHarness = await createReliableEditor("A");
    const undoView = undoHarness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    undoView.dispatch(undoView.state.tr.insertText("x", 2));

    expect(replaceMarkdownDiscardingLocalDraft(undoHarness.editor.editor, undoHarness.controller, "Server\n")).toBe(
      true,
    );
    expect(undo(undoView.state, undoView.dispatch)).toBe(false);
    expect(undoHarness.editor.getMarkdown()).toBe("Server\n");

    const redoHarness = await createReliableEditor("B");
    const redoView = redoHarness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    redoView.dispatch(redoView.state.tr.insertText("x", 2));
    expect(undo(redoView.state, redoView.dispatch)).toBe(true);

    expect(replaceMarkdownDiscardingLocalDraft(redoHarness.editor.editor, redoHarness.controller, "Remote\n")).toBe(
      true,
    );
    expect(redo(redoView.state, redoView.dispatch)).toBe(false);
    expect(redoHarness.editor.getMarkdown()).toBe("Remote\n");
  });

  it("flushes the current draft when a destructive action fails", async () => {
    vi.useFakeTimers();
    const harness = await createReliableEditor("A");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dispatch(view.state.tr.insertText("x", 2));

    beginDestructiveMarkdownBarrier(harness.controller);
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.onChange).not.toHaveBeenCalled();

    cancelDestructiveMarkdownBarrier(harness.controller);
    acceptMarkdownUpdate(harness.controller, harness.editor.getMarkdown(), harness.onChange, harness.onSettled);
    expect(harness.onChange).toHaveBeenCalledOnce();
    expect(harness.onChange).toHaveBeenCalledWith("Ax\n");
  });

  it("suppresses a discarded local callback but accepts the next real edit", async () => {
    vi.useFakeTimers();
    const harness = await createReliableEditor("Local");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dispatch(view.state.tr.insertText("!", view.state.doc.content.size - 1));

    replaceMarkdownDiscardingLocalDraft(harness.editor.editor, harness.controller, "Server\n");
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.editor.getMarkdown()).toBe("Server\n");
    expect(harness.onChange).not.toHaveBeenCalled();

    const patchedView = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    patchedView.dispatch(patchedView.state.tr.insertText("!", patchedView.state.doc.content.size - 1));
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.onChange).toHaveBeenCalledOnce();
    expect(harness.onChange).toHaveBeenCalledWith("Server!\n");
  });

  it("patches clean external Markdown without remounting, losing selection, or entering undo history", async () => {
    const harness = await createReliableEditor("Alpha\n\nTail\n");
    harness.editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      let tailPosition = 0;
      view.state.doc.descendants((node, position) => {
        if (node.isText && node.text === "Tail") tailPosition = position;
      });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, tailPosition + 2)));
    });

    applyExternalMarkdown(harness.editor.editor, harness.controller, "Remote Alpha\n\nTail\n");

    harness.editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(view.state.selection.$from.parent.textContent).toBe("Tail");
      expect(undo(view.state, view.dispatch)).toBe(false);
    });
    expect(harness.editor.getMarkdown()).toContain("Remote Alpha");
    expect(harness.onDirty).not.toHaveBeenCalled();
    expect(harness.onChange).not.toHaveBeenCalled();
  });

  it("keeps an external patch while undoing the next local edit", async () => {
    const harness = await createReliableEditor("Alpha\n");
    applyExternalMarkdown(harness.editor.editor, harness.controller, "Remote\n");

    harness.editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("!", 7));
      expect(undo(view.state, view.dispatch)).toBe(true);
    });

    expect(harness.editor.getMarkdown()).toBe("Remote\n");
  });

  it("does not autosave parser canonicalization caused only by an external patch", async () => {
    const harness = await createReliableEditor("Начало\n");
    const external = "До<br>после\n";

    applyExternalMarkdown(harness.editor.editor, harness.controller, external);
    const serialized = harness.editor.getMarkdown();
    expect(serialized).toContain("До\\\nпосле");

    // This is the value the editor's debounced public listener will emit for the
    // external transaction. It must be acknowledged, not reflected as a local
    // user edit merely because source spelling was canonicalized by parsing.
    acceptMarkdownUpdate(harness.controller, serialized, harness.onChange);
    expect(harness.onChange).not.toHaveBeenCalled();
    expect(harness.controller.expectedPropMarkdown).toBe(external);
  });

  it("does not apply a deferred external patch over input produced during composition", async () => {
    const harness = await createReliableEditor("Начало\n");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "я" }));
    expect(view.composing).toBe(true);

    applyExternalMarkdown(harness.editor.editor, harness.controller, "С сервера\n");
    view.dispatch(view.state.tr.insertText("я", view.state.doc.content.size - 1));
    view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "я" }));
    await Promise.resolve();

    expect(harness.editor.getMarkdown()).toBe("Началоя\n");
    expect(harness.editor.getMarkdown()).not.toContain("С сервера");
  });

  it("applies the latest clean external patch after composition ends", async () => {
    const harness = await createReliableEditor("Начало\n");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    applyExternalMarkdown(harness.editor.editor, harness.controller, "С сервера\n");
    view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await Promise.resolve();

    expect(harness.editor.getMarkdown()).toBe("С сервера\n");
    expect(harness.onDirty).not.toHaveBeenCalled();
  });

  it.each([
    ["bold", "**важно**"],
    ["italic", "*важно*"],
    ["strike", "~~важно~~"],
    ["inline code", "`важно`"],
  ])("exits %s at a paragraph end with ArrowRight", async (_kind, markdown) => {
    const harness = await createReliableEditor(markdown);
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)));

    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    view.dispatch(view.state.tr.insertText("обычно"));

    const suffixMarks = view.state.doc.resolve(view.state.doc.content.size - 1).marks();
    expect(suffixMarks).toEqual([]);
    expect(harness.editor.getMarkdown()).toContain("обычно");
  });

  it("collapses a formatted range at the paragraph end before exiting its marks", async () => {
    const harness = await createReliableEditor("[OpenAI](https://example.com)\n");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 7)));

    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    view.dispatch(view.state.tr.insertText(" normal"));

    expect(harness.editor.getMarkdown()).toBe("[OpenAI](https://example.com) normal\n");
  });

  it("leaves ArrowRight to native navigation when another block follows", async () => {
    const harness = await createReliableEditor("**Первый**\n\nВторой\n");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const firstParagraphEnd = view.state.doc.firstChild!.nodeSize - 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, firstParagraphEnd)));

    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    view.dom.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });

  it.each([
    ["Shift", { shiftKey: true }],
    ["Alt", { altKey: true }],
    ["Ctrl", { ctrlKey: true }],
    ["Meta", { metaKey: true }],
  ])("leaves %s+ArrowRight selection/navigation to the platform", async (_name, modifier) => {
    const harness = await createReliableEditor("**важно**");
    const view = harness.editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const end = view.state.doc.content.size - 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, end)));

    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
      ...modifier,
    });
    view.dom.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(view.state.selection.from).toBe(1);
    expect(view.state.selection.to).toBe(end);
  });
});
