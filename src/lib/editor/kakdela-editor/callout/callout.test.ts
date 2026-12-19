import { commandsCtx, editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { undo, redo } from "@milkdown/kit/prose/history";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, describe, expect, it, vi } from "vitest";

import { transformCurrentBlockCommand } from "../commands/block";
import { KakDelaEditorBuilder } from "../core";

const editors: KakDelaEditorBuilder[] = [];
const roots: HTMLElement[] = [];

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  roots.splice(0).forEach((root) => root.remove());
  vi.unstubAllGlobals();
});

async function createEditor(markdown: string) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editor.editor.use(transformCurrentBlockCommand);
  editors.push(editor);
  await editor.create();
  return editor;
}

function pressKey(editor: KakDelaEditorBuilder, key: "Backspace" | "Enter") {
  return editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
    });
    return view.someProp("handleKeyDown", (handler) => handler(view, event)) ?? false;
  });
}

function selectEmptyParagraphInsideCallout(editor: KakDelaEditorBuilder) {
  editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    let position = -1;
    view.state.doc.descendants((node, nodePosition) => {
      if (position < 0 && node.type.name === "paragraph" && node.content.size === 0) {
        position = nodePosition + 1;
      }
    });
    if (position < 0) throw new Error("Expected an empty callout paragraph");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
  });
}

describe("KakDela Editor callout", () => {
  it.each([
    "> [!note]\n> Обычный текст",
    "> [!note]\n> Первый абзац.\n>\n> Второй абзац.",
    "> [!note]\n> **Жирный**, *курсив*, [ссылка](https://example.com) и ==маркер==.",
    "> [!note]\n> - Один\n> - Два",
    "> [!note]\n> - [ ] Сделать\n> - [x] Готово",
    "> [!note]\n> | A | B |\n> | --- | --- |\n> | 1 | 2 |",
    "> [!note]\n> ![Фото](./images/photo.webp)",
    [
      "> [!note]",
      "> Текст",
      ">",
      "> - Один",
      "> - Два",
      ">",
      "> | A | B |",
      "> | --- | --- |",
      "> | 1 | 2 |",
      ">",
      "> ![Фото](./images/photo.webp)",
    ].join("\n"),
    "До.\n\n> [!note]\n> Врезка.\n\nПосле.",
  ])("стабильно сохраняет structural round-trip для %s", async (markdown) => {
    const first = await createEditor(markdown);
    const serialized = first.getMarkdown();
    const reopened = await createEditor(serialized);

    expect(reopened.getMarkdown()).toBe(serialized);
    expect(serialized).toContain("> [!note]");
    expect(
      first.editor.action((ctx) => {
        let found = false;
        ctx.get(editorViewCtx).state.doc.descendants((node) => {
          if (node.type.name === "callout") found = true;
        });
        return found;
      }),
    ).toBe(true);
  });

  it("скрывает marker, сохраняет импортированный type и отличает обычную цитату", async () => {
    const editor = await createEditor("> [!warning]\n> Осторожно\n\n> Обычная цитата");
    const callout = document.querySelector("aside.kakdela-callout");

    expect(callout).toHaveAttribute("data-callout-type", "warning");
    expect(callout).toHaveTextContent("Осторожно");
    expect(callout).not.toHaveTextContent("[!warning]");
    expect(document.querySelector("blockquote")).toHaveTextContent("Обычная цитата");
    expect(editor.getMarkdown()).toContain("> [!warning]\n> Осторожно");
  });

  it("создаёт пустую врезку без соседних paragraph и оставляет caret внутри", async () => {
    const editor = await createEditor("");

    editor.editor.action((ctx) => {
      expect(
        ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, {
          type: "callout",
          clearCurrentText: true,
        }),
      ).toBe(true);
      const view = ctx.get(editorViewCtx);
      expect(view.state.doc.childCount).toBe(1);
      expect(view.state.doc.firstChild?.type.name).toBe("callout");
      expect(view.state.doc.firstChild?.firstChild?.type.name).toBe("paragraph");
      expect(view.state.selection.$from.node(-1).type.name).toBe("callout");
    });
  });

  it("оборачивает заполненный блок вместе с marks и поддерживает вложенные блоки", async () => {
    const editor = await createEditor("**Важный текст**");

    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
      expect(
        ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, {
          type: "callout",
        }),
      ).toBe(true);
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    });

    expect(pressKey(editor, "Enter")).toBe(true);
    editor.editor.action((ctx) => {
      expect(
        ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, {
          type: "bullet-list",
        }),
      ).toBe(true);
      ctx.get(editorViewCtx).dispatch(ctx.get(editorViewCtx).state.tr.insertText("Пункт"));
    });

    const callout = editor.editor.action((ctx) => ctx.get(editorViewCtx).state.doc.firstChild!);
    expect(callout.type.name).toBe("callout");
    expect(Array.from({ length: callout.childCount }, (_, index) => callout.child(index).type.name)).toEqual([
      "paragraph",
      "bullet_list",
    ]);
    expect(editor.getMarkdown()).toMatch(/^> \[!note\]\n> \*\*Важный текст\*\*\n>\n> [-*+] Пункт\n?$/);
  });

  it("выходит по Enter из последнего пустого paragraph", async () => {
    const editor = await createEditor("> [!note]\n> Текст");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const callout = view.state.doc.firstChild!;
      const insertionPosition = callout.nodeSize - 1;
      const transaction = view.state.tr.insert(insertionPosition, view.state.schema.nodes.paragraph!.create());
      transaction.setSelection(TextSelection.create(transaction.doc, insertionPosition + 1));
      view.dispatch(transaction);
    });

    expect(pressKey(editor, "Enter")).toBe(true);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(
        Array.from({ length: view.state.doc.childCount }, (_, index) => view.state.doc.child(index).type.name),
      ).toEqual(["callout", "paragraph"]);
      expect(view.state.doc.firstChild?.childCount).toBe(1);
      expect(view.state.selection.$from.depth).toBe(1);
    });
  });

  it("разворачивает пустую врезку по Backspace", async () => {
    const editor = await createEditor("> [!note]");
    selectEmptyParagraphInsideCallout(editor);

    expect(pressKey(editor, "Backspace")).toBe(true);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(view.state.doc.childCount).toBe(1);
      expect(view.state.doc.firstChild?.type.name).toBe("paragraph");
      expect(view.state.selection.$from.parent.type.name).toBe("paragraph");
    });
  });

  it("поддерживает Undo/Redo создания", async () => {
    const editor = await createEditor("Текст");

    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "callout" })).toBe(true);
      expect(view.state.doc.firstChild?.type.name).toBe("callout");
      let state = view.state;
      expect(
        undo(state, (transaction) => {
          state = state.apply(transaction);
        }),
      ).toBe(true);
      expect(state.doc.firstChild?.type.name).toBe("paragraph");
      expect(
        redo(state, (transaction) => {
          state = state.apply(transaction);
        }),
      ).toBe(true);
      expect(state.doc.firstChild?.type.name).toBe("callout");
    });
  });

  it("выбирается и удаляется как один top-level block, не затрагивая соседей", async () => {
    const editor = await createEditor("До.\n\n> [!note]\n> Врезка.\n\nПосле.");

    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const calloutPosition = view.state.doc.child(0).nodeSize;
      const callout = view.state.doc.nodeAt(calloutPosition);
      expect(callout?.type.name).toBe("callout");
      expect(callout?.type.spec.draggable).toBe(true);
      const selection = NodeSelection.create(view.state.doc, calloutPosition);
      expect(selection.node).toBe(callout);
      view.dispatch(view.state.tr.setSelection(selection).deleteSelection());
      expect(
        Array.from({ length: view.state.doc.childCount }, (_, index) => view.state.doc.child(index).textContent),
      ).toEqual(["До.", "После."]);
    });
  });

  it("сохраняет всю schema-aware врезку через внутренний clipboard", async () => {
    if (typeof ClipboardEvent === "undefined") vi.stubGlobal("ClipboardEvent", Event);
    const source = await createEditor(
      ["> [!note]", "> Текст", ">", "> | A | B |", "> | --- | --- |", "> | 1 | 2 |"].join("\n"),
    );
    const html = source.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
      return view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;
    });
    const destination = await createEditor("");

    destination.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(view.pasteHTML(html)).toBe(true);
      expect(view.state.doc.firstChild?.type.name).toBe("callout");
      expect(view.state.doc.firstChild?.child(1).type.name).toBe("table");
    });
    expect(destination.getMarkdown()).toContain("> [!note]");
  });

  it("принимает вставленный Markdown с врезкой через общий clipboard parser", async () => {
    const editor = await createEditor("");
    editor.editor.action((ctx) => {
      const parsed = ctx.get(parserCtx)("> [!info]\n> Вставленный текст");
      expect(parsed?.firstChild?.type.name).toBe("callout");
      expect(parsed?.firstChild?.attrs.calloutType).toBe("info");
    });
  });
});
