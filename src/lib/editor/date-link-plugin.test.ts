import { editorViewCtx, serializerCtx } from "@milkdown/kit/core";
import { redo, undo } from "@milkdown/kit/prose/history";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDateKey } from "@/lib/date";
import {
  createDateLinkPlugin,
  createInternalNoteLinkSupport,
  pasteDateLinkOrMention,
} from "@/lib/editor/date-link-plugin";
import { KakDelaEditorBuilder } from "@/lib/editor/kakdela-editor/core";
import { getBlockTarget } from "@/lib/editor/kakdela-editor/commands/block-target";
import { duplicateBlock } from "@/lib/editor/kakdela-editor/commands/duplicate-block";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";

const editors: KakDelaEditorBuilder[] = [];
const roots: HTMLElement[] = [];
const pasteHandlers = new WeakMap<KakDelaEditorBuilder, (view: never, event: ClipboardEvent) => boolean>();

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  roots.splice(0).forEach((root) => root.remove());
});

async function createEditor(markdown: string) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editor.editor.use(
    createDateLinkPlugin({
      referenceDate: parseDateKey("2026-08-26"),
      autoDateLinks: { current: true },
      navigate: vi.fn(),
    }),
  );
  editors.push(editor);
  await editor.create();
  return editor;
}

async function createInternalEditor(
  markdown: string,
  options: {
    referenceDate?: ReturnType<typeof parseDateKey>;
    navigate?: (href: string) => void;
    resolveRegularNoteTitle?: (id: string, signal: AbortSignal) => Promise<string | null>;
    routePrefix?: string | (() => string);
  } = {},
) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  const internalLinks = createInternalNoteLinkSupport({
    referenceDate: options.referenceDate,
    autoDateLinks: { current: true },
    navigate: options.navigate ?? vi.fn(),
    resolveRegularNoteTitle: options.resolveRegularNoteTitle ?? (async () => null),
    routePrefix: options.routePrefix,
  });
  editor.editor.use(internalLinks.extension);
  pasteHandlers.set(editor, internalLinks.handlePaste as never);
  editors.push(editor);
  await editor.create();
  return editor;
}

function paste(editor: KakDelaEditorBuilder, text: string) {
  editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: (type: string) => (type === "text/plain" ? text : "") },
    });
    const handler = pasteHandlers.get(editor);
    if (handler) handler(view as never, event as ClipboardEvent);
    else view.dom.dispatchEvent(event);
  });
}

function markdown(editor: KakDelaEditorBuilder) {
  return editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    return ctx.get(serializerCtx)(view.state.doc);
  });
}

it("copies a date in a table cell without interpreting it as typed input", async () => {
  const editor = await createEditor("| 2026-08-27, plan |\n| --- |\n| Text |\n\nTail");
  editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.setProps({ handleScrollToSelection: () => true });
    const source = view.state.doc.firstChild!;
    const target = getBlockTarget(view.state, { handle: 0 })!;
    expect(duplicateBlock(view, target, view.dispatch)).toBe(true);
    expect(view.state.doc.child(1).eq(source)).toBe(true);
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.child(1).eq(source)).toBe(true);
  });
  expect(markdown(editor)).not.toContain("/day/2026-08-27");
});

function linkHrefs(editor: KakDelaEditorBuilder) {
  return editor.editor.action((ctx) => {
    const hrefs: string[] = [];
    ctx.get(editorViewCtx).state.doc.descendants((node) => {
      node.marks.forEach((mark) => {
        if (mark.type.name === "link") hrefs.push(mark.attrs.href as string);
      });
    });
    return hrefs;
  });
}

describe("journal date-link input boundary", () => {
  it("uses the current Space after an in-place note move without rewriting explicit authored routes", async () => {
    const firstSpace = "/spaces/11111111-1111-4111-8111-111111111111";
    const secondSpace = "/spaces/22222222-2222-4222-8222-222222222222";
    let prefix = firstSpace;
    const navigate = vi.fn();
    const editor = await createInternalEditor(
      `[Сохранённая ссылка](${firstSpace}/day/2026-08-01) и [Локальная ссылка](/day/2026-08-02)\n\nНовый текст`,
      {
        referenceDate: parseDateKey("2026-08-26"),
        routePrefix: () => prefix,
        navigate,
      },
    );
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1))
        .insertText(" 5 августа "),
    );
    expect(linkHrefs(editor)).toContain(`${firstSpace}/day/2026-08-05`);
    prefix = secondSpace;
    view.dispatch(view.state.tr.insertText(" 6 августа "));
    expect(editor.editor.action((ctx) => ctx.get(editorViewCtx))).toBe(view);
    expect(linkHrefs(editor)).toContain(`${secondSpace}/day/2026-08-06`);
    expect(linkHrefs(editor)).toContain(`${firstSpace}/day/2026-08-05`);
    expect(markdown(editor)).toContain(`[Сохранённая ссылка](${firstSpace}/day/2026-08-01)`);
    paste(editor, "7 августа");
    expect(linkHrefs(editor)).toContain(`${secondSpace}/day/2026-08-07`);
    paste(editor, "/day/2026-08-08");
    expect(linkHrefs(editor)).toContain(`${secondSpace}/day/2026-08-08`);
    const explicit = view.dom.querySelector<HTMLAnchorElement>(`a[href="${firstSpace}/day/2026-08-01"]`);
    expect(explicit).not.toBeNull();
    explicit!.click();
    expect(navigate).toHaveBeenLastCalledWith(`${firstSpace}/day/2026-08-01`);
    view.dom.querySelector<HTMLAnchorElement>('a[href="/day/2026-08-02"]')!.click();
    expect(navigate).toHaveBeenLastCalledWith(`${secondSpace}/day/2026-08-02`);
    expect(markdown(editor)).toContain("[Локальная ссылка](/day/2026-08-02)");
  });

  it("does not link old plain text after an unrelated edit in the same paragraph", async () => {
    const editor = await createEditor("5 августа. Старый хвост");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("x", view.state.doc.content.size - 1));
    });

    expect(linkHrefs(editor)).toEqual([]);
  });

  it("links a date completed by newly inserted input", async () => {
    const editor = await createEditor("");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("5 августа ", 1));
    });

    expect(linkHrefs(editor)).toContain("/day/2026-08-05");
  });

  it("maps inserted date ranges through every step of one transaction", async () => {
    const editor = await createEditor("");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const transaction = view.state.tr.insertText("5 августа ", 1).insertText("Префикс: ", 1);
      view.dispatch(transaction);
    });

    expect(linkHrefs(editor)).toContain("/day/2026-08-05");
  });

  it("links an existing date when the user types its completion boundary", async () => {
    const editor = await createEditor("5 августа");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText(" ", view.state.doc.content.size - 1));
    });

    expect(linkHrefs(editor)).toContain("/day/2026-08-05");
  });

  it("does not auto-link Markdown applied by a remote semantic patch", async () => {
    const editor = await createEditor("");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("5 августа ", 1).setMeta(externalMarkdownPatchMeta, true));
    });

    expect(linkHrefs(editor)).toEqual([]);
  });

  it("does not auto-link old plain date text restored by Undo", async () => {
    const editor = await createEditor("5 августа ");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.delete(1, view.state.doc.content.size - 1));
      expect(undo(view.state, view.dispatch)).toBe(true);
    });

    expect(linkHrefs(editor)).toEqual([]);
  });

  it("links only the newly pasted date mention in an existing paragraph", async () => {
    const editor = await createEditor("5 августа. Хвост: ");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)));
      const handled = pasteDateLinkOrMention(
        view,
        {
          clipboardData: {
            getData: (type: string) => (type === "text/plain" ? "6 августа" : ""),
          },
        } as ClipboardEvent,
        parseDateKey("2026-08-26"),
        true,
      );
      expect(handled).toBe(true);
    });

    expect(linkHrefs(editor)).toEqual(["/day/2026-08-06"]);
  });
});

describe("internal note links", () => {
  it("turns a pasted journal URL into the target date and canonical Markdown link", async () => {
    const editor = await createInternalEditor("", { referenceDate: parseDateKey("2026-08-26") });

    paste(editor, `${window.location.origin}/day/2026-09-04`);

    expect(markdown(editor)).toBe("[2026-09-04](/day/2026-09-04)\n");
  });

  it("resolves a pasted regular-note URL to its title without changing its href", async () => {
    const id = "72c3b3b0-946e-4e53-a168-0278426ee9cf";
    const resolveTitle = vi.fn().mockResolvedValue("Название заметки");
    const editor = await createInternalEditor("", { resolveRegularNoteTitle: resolveTitle });

    paste(editor, `/notes/${id}`);
    await vi.waitFor(() => expect(markdown(editor)).toBe(`[Название заметки](/notes/${id})\n`));

    expect(resolveTitle).toHaveBeenCalledWith(id, expect.any(AbortSignal));
  });

  it("keeps the original linked URL when the regular note is missing", async () => {
    const id = "72c3b3b0-946e-4e53-a168-0278426ee9cf";
    const editor = await createInternalEditor("", {
      resolveRegularNoteTitle: vi.fn().mockRejectedValue(new Error("NOT_FOUND")),
    });

    paste(editor, `/notes/${id}`);
    await Promise.resolve();
    await Promise.resolve();

    expect(markdown(editor)).toBe(`[\/notes\/${id}](/notes/${id})\n`);
  });

  it("does not overwrite text edited before an asynchronous title arrives", async () => {
    const id = "72c3b3b0-946e-4e53-a168-0278426ee9cf";
    let finish!: (title: string) => void;
    const title = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const editor = await createInternalEditor("", {
      resolveRegularNoteTitle: () => title,
    });

    paste(editor, `/notes/${id}`);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("X", 1, 2));
    });
    finish("Позднее название");
    await Promise.resolve();
    await Promise.resolve();

    expect(markdown(editor)).not.toContain("Позднее название");
    expect(markdown(editor)).toContain("Xnotes");
  });

  it("uses client navigation for an unmodified click and leaves modifier clicks alone", async () => {
    const navigate = vi.fn();
    const id = "72c3b3b0-946e-4e53-a168-0278426ee9cf";
    await createInternalEditor(`[Цель](/notes/${id})`, { navigate });
    const anchor = roots.at(-1)!.querySelector("a")!;

    expect(anchor).not.toHaveAttribute("target");
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(navigate).toHaveBeenCalledWith(`/notes/${id}`);

    navigate.mockClear();
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
    expect(navigate).not.toHaveBeenCalled();
  });
});
