import { editorViewCtx } from "@milkdown/kit/core";
import { AllSelection, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { undo, redo } from "@milkdown/kit/prose/history";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { afterEach, expect, it } from "vitest";
import { KakDelaEditor } from "../editor";
import { normalizePastedHtml } from "@/components/clipboard-normalization";

const editors: KakDelaEditor[] = [];
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
});
async function create(markdown: string) {
  const editor = new KakDelaEditor({
    root: document.body.appendChild(document.createElement("div")),
    initialValue: markdown,
    transformPastedHTML: normalizePastedHtml,
  });
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return { editor, view };
}

function pasteHtml(target: Awaited<ReturnType<typeof create>>, html: string, text = "") {
  const event = new Event("paste") as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: [],
      files: [],
      getData: (type: string) => (type === "text/html" ? html : type === "text/plain" ? text : ""),
    },
  });
  return target.view.pasteHTML(html, event);
}

it("ED-13 copying only the reference provides portable Markdown with its definition", async () => {
  const source = await create("Text[^a]\n\n[^a]: Meaning");
  let reference = 0;
  source.view.state.doc.descendants((node, pos) => {
    if (node.type.name === "footnote_reference") reference = pos;
  });
  source.view.dispatch(source.view.state.tr.setSelection(NodeSelection.create(source.view.state.doc, reference)));
  const copied = source.view.serializeForClipboard(source.view.state.selection.content());
  expect(copied.text).toContain("[^a]");
  expect(copied.text).toContain("[^a]: Meaning");
});

it("ED-13 readonly paste leaves table content and definitions unchanged", async () => {
  const source = await create("Text[^a]\n\n[^a]: Meaning");
  source.view.dispatch(source.view.state.tr.setSelection(new AllSelection(source.view.state.doc)));
  const copied = source.view.serializeForClipboard(source.view.state.selection.content());
  const target = await create("| Target |\n| --- |\n| Before |");
  let cell = 0;
  target.view.state.doc.descendants((node, pos) => {
    if (node.type.name === "table_cell") cell = pos;
  });
  target.view.dispatch(target.view.state.tr.setSelection(CellSelection.create(target.view.state.doc, cell)));
  target.editor.setReadonly(true);
  const before = target.view.state.doc;
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", {
    value: { items: [], files: [], getData: (type: string) => (type === "text/html" ? copied.dom.innerHTML : "") },
  });
  target.view.dom.dispatchEvent(event);
  expect(target.view.state.doc.eq(before)).toBe(true);
});

it.each([
  [false, "Word", "a"],
  [true, "Word", "a-2"],
  [false, "", "a"],
  [true, "", "a-2"],
] as const)(
  "ED-13 rectangular paste keeps references and one undo (collision=%s, text=%s)",
  async (collision, text, label) => {
    const source = await create(`| A |\n| --- |\n| ${text}[^a] |\n\n[^a]: Meaning`);
    let sourceCell = 0;
    source.view.state.doc.descendants((node, pos) => {
      if (node.type.name === "table_cell") sourceCell = pos;
    });
    source.view.dispatch(source.view.state.tr.setSelection(CellSelection.create(source.view.state.doc, sourceCell)));
    const copied = source.view.serializeForClipboard(source.view.state.selection.content());
    const target = await create(
      `| Target |\n| --- |\n| Destination |${collision ? "\n\nOld[^a]\n\n[^a]: Existing" : ""}`,
    );
    let targetCell = 0;
    target.view.state.doc.descendants((node, pos) => {
      if (node.type.name === "table_cell") targetCell = pos;
    });
    target.view.dispatch(target.view.state.tr.setSelection(CellSelection.create(target.view.state.doc, targetCell)));
    const before = target.view.state.doc;
    pasteHtml(target, copied.dom.innerHTML);
    const imported = target.view.state.doc.firstChild!.lastChild!.firstChild!;
    const references: string[] = [];
    imported.descendants((node) => {
      if (node.type.name === "footnote_reference") references.push(node.attrs.label);
    });
    expect(imported.textContent).toBe(text);
    expect(references).toEqual([label]);
    expect(target.editor.getMarkdown()).toContain(collision ? "[^a-2]: Meaning" : "[^a]: Meaning");
    expect(target.editor.getMarkdown()).not.toContain("<br />");
    undo(target.view.state, target.view.dispatch);
    expect(target.view.state.doc.eq(before)).toBe(true);
  },
);

it("ED-13 matches Unicode labels using Markdown identifier case folding", async () => {
  const source = await create("New[^K]\n\n[^K]: Source meaning");
  source.view.dispatch(
    source.view.state.tr.setSelection(
      TextSelection.create(source.view.state.doc, 1, source.view.state.doc.firstChild!.nodeSize - 1),
    ),
  );
  const copied = source.view.serializeForClipboard(source.view.state.selection.content());
  const target = await create("Old[^K]\n\n[^K]: Target meaning");
  pasteHtml(target, copied.dom.innerHTML);
  const markdown = target.editor.getMarkdown();
  expect(markdown).toContain("New[^K-2]");
  expect(markdown).toContain("[^K]: Target meaning");
  expect(markdown).toContain("[^K-2]: Source meaning");
});

it.each(["Again[^a]", "See[^b]"])(
  "ED-13 copies cyclic/transitive definitions without recursion or rebinding: %s",
  async (body) => {
    const source = await create(`New[^a]\n\n[^a]: ${body}\n\n[^b]: Source B`);
    source.view.dispatch(
      source.view.state.tr.setSelection(
        TextSelection.create(source.view.state.doc, 1, source.view.state.doc.firstChild!.nodeSize - 1),
      ),
    );
    const copied = source.view.serializeForClipboard(source.view.state.selection.content());
    const target = await create(`Old[^a]\n\n[^a]: ${body}\n\n[^b]: Target B`);
    target.view.dispatch(target.view.state.tr.setSelection(TextSelection.create(target.view.state.doc, 1)));
    expect(pasteHtml(target, copied.dom.innerHTML)).toBe(true);
    if (body.startsWith("See")) {
      const markdown = target.editor.getMarkdown();
      expect(markdown).toContain("New[^a-2]");
      expect(markdown).toContain("[^a-2]: See[^b-2]");
      expect(markdown).toContain("[^b-2]: Source B");
      expect(markdown).toContain("[^b]: Target B");
    } else expect(target.editor.getMarkdown().match(/\[\^a\]:/g)).toHaveLength(1);
  },
);

it("ED-13 pastes definitions already in a full-document slice without duplicating same-document definitions", async () => {
  const app = await create("Text[^a]\n\n[^a]: Meaning");
  app.view.dispatch(app.view.state.tr.setSelection(new AllSelection(app.view.state.doc)));
  const copied = app.view.serializeForClipboard(app.view.state.selection.content());
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 1)));
  expect(pasteHtml(app, copied.dom.innerHTML)).toBe(true);
  expect(app.editor.getMarkdown().match(/\[\^a\]: Meaning/g)).toHaveLength(1);
});

it("ED-13 applies the existing HTML image policy to untrusted footnote payloads", async () => {
  const app = await create("Target");
  const host = document.createElement("p");
  host.setAttribute("data-pm-slice", "1 1 []");
  host.setAttribute(
    "data-kakdela-footnotes",
    '<dl data-type="footnote_definition" data-label="a"><dt>a</dt><dd><p data-pm-slice="0 0 []"><img src="data:image/png;base64,AAAA" alt="Diagram"><script>bad()</script></p></dd></dl>',
  );
  host.innerHTML = 'New<sup data-type="footnote_reference" data-label="a">a</sup>';
  pasteHtml(app, host.outerHTML);
  const markdown = app.editor.getMarkdown();
  expect(markdown).toContain("Diagram");
  expect(markdown).not.toContain("data:image");
  expect(markdown).not.toContain("bad()");
  expect(app.view.dom.querySelector("img")).toBeNull();
});

it("ED-13 keeps ordinary plain clipboard text literal and free of added newlines", async () => {
  const app = await create("Plain");
  app.view.dispatch(app.view.state.tr.insertText("## literal", 1, 6));
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 1, 11)));
  expect(app.view.serializeForClipboard(app.view.state.selection.content()).text).toBe("## literal");
});

it("ED-13 retains definitions when replacing the entire target document", async () => {
  const source = await create("New[^a]\n\n[^a]: Meaning");
  source.view.dispatch(
    source.view.state.tr.setSelection(
      TextSelection.create(source.view.state.doc, 1, source.view.state.doc.firstChild!.nodeSize - 1),
    ),
  );
  const copied = source.view.serializeForClipboard(source.view.state.selection.content());
  const target = await create("Old[^a]\n\n[^a]: Meaning");
  target.view.dispatch(target.view.state.tr.setSelection(new AllSelection(target.view.state.doc)));
  const event = new Event("paste") as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", {
    value: { items: [], files: [], getData: (type: string) => (type === "text/html" ? copied.dom.innerHTML : "") },
  });
  target.view.pasteHTML(copied.dom.innerHTML, event);
  expect(target.editor.getMarkdown()).toContain("New[^a]");
  expect(target.editor.getMarkdown()).toContain("[^a]: Meaning");
});

it("ED-13 copies the complete definition when the range ends inside its body", async () => {
  const source = await create("Text[^a]\n\n[^a]: Meaning tail");
  let end = 0;
  source.view.state.doc.descendants((node, pos) => {
    if (node.text === "Meaning tail") end = pos + 7;
  });
  source.view.dispatch(source.view.state.tr.setSelection(TextSelection.create(source.view.state.doc, 1, end)));
  const copied = source.view.serializeForClipboard(source.view.state.selection.content());
  const target = await create("Target");
  expect(pasteHtml(target, copied.dom.innerHTML)).toBe(true);
  expect(target.editor.getMarkdown()).toContain("[^a]: Meaning tail");
  target.view.state.doc.check();
});

it.each(["", "\n\n[^a]: Existing meaning", "\n\n[^a]: Source **meaning**"])(
  "ED-13 transfers repeated references and resolves definitions without duplication: %s",
  async (existing) => {
    const source = await create(
      "Alpha[^a] and again[^a], second[^b].\n\n[^a]: Source **meaning**\n\n[^b]: Second meaning\n\n[unused]: https://example.com/reserved",
    );
    source.view.dispatch(
      source.view.state.tr.setSelection(
        TextSelection.create(source.view.state.doc, 1, source.view.state.doc.firstChild!.nodeSize - 1),
      ),
    );
    const copied = source.view.serializeForClipboard(source.view.state.selection.content());
    const target = await create(`Destination${existing ? "[^a]" : ""}${existing}`);
    target.view.dispatch(
      target.view.state.tr.setSelection(
        TextSelection.create(target.view.state.doc, target.view.state.doc.firstChild!.nodeSize - 1),
      ),
    );
    const before = target.editor.getMarkdown();
    const event = new Event("paste") as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", {
      value: {
        items: [],
        files: [],
        getData: (type: string) =>
          type === "text/html" ? copied.dom.innerHTML : type === "text/plain" ? copied.text : "",
      },
    });
    expect(target.view.pasteHTML(copied.dom.innerHTML, event)).toBe(true);
    const markdown = target.editor.getMarkdown();
    expect(markdown).toContain("Source **meaning**");
    expect(markdown).toContain("Second meaning");
    expect(markdown.match(/Source \*\*meaning\*\*/g)).toHaveLength(1);
    expect(markdown.match(/Second meaning/g)).toHaveLength(1);
    if (existing.includes("Existing")) {
      expect(markdown).toContain("Destination[^a]");
      expect(markdown).toContain("Alpha[^a-2] and again[^a-2]");
      expect(markdown).toContain("[^a]: Existing meaning");
    }
    expect(copied.text).toContain("Source **meaning**");
    undo(target.view.state, target.view.dispatch);
    expect(target.editor.getMarkdown()).toBe(before);
    redo(target.view.state, target.view.dispatch);
    expect(target.editor.getMarkdown()).toBe(markdown);
    const reopened = await create(markdown);
    expect(reopened.editor.getMarkdown().trimEnd()).toBe(markdown.trimEnd());
    expect(source.editor.getMarkdown()).toContain("[unused]: https://example.com/reserved");
  },
);
