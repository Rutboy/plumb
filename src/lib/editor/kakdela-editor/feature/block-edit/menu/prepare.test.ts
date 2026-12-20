import { Schema } from "@milkdown/kit/prose/model";
import { EditorState, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { expect, it } from "vitest";
import { getSlashMenuFilter } from "./prepare";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block" },
    heading: { content: "inline*", group: "block" },
    code_block: { content: "text*", group: "block", code: true },
    blockquote: { content: "block+", group: "block" },
    list_item: { content: "block+", group: "block" },
    callout: { content: "block+", group: "block" },
    table_cell: { content: "block+", group: "block" },
    text: { group: "inline" },
  },
});

function state(text: string, type = "paragraph", wrapper?: string) {
  let node = schema.node(type, null, text ? schema.text(text) : undefined);
  if (wrapper) node = schema.node(wrapper, null, node);
  const doc = schema.node("doc", null, node);
  const pos = (wrapper ? 2 : 1) + text.length;
  return EditorState.create({ doc, selection: TextSelection.create(doc, pos) });
}

it.each(["/", "/заг", "/ТАБЛИЦА"])("extracts the shortcut query %s", (text) => {
  expect(getSlashMenuFilter(state(text))).toBe(text.slice(1));
});

it.each(["", "text/", " /", "before /заг"])("ignores nonempty text before the shortcut: %s", (text) => {
  expect(getSlashMenuFilter(state(text))).toBeNull();
});

it.each(["heading", "code_block"])("does not open in %s", (type) => {
  expect(getSlashMenuFilter(state("/", type))).toBeNull();
});

it.each(["blockquote", "callout", "list_item", "table_cell"])("does not replace a containing %s", (wrapper) => {
  expect(getSlashMenuFilter(state("/", "paragraph", wrapper))).toBeNull();
});

it("requires a collapsed text caret at the end", () => {
  const current = state("/заг");
  for (const selection of [
    TextSelection.create(current.doc, 2),
    TextSelection.create(current.doc, 1, 5),
    NodeSelection.create(current.doc, 0),
  ]) {
    expect(getSlashMenuFilter(current.apply(current.tr.setSelection(selection)))).toBeNull();
  }
});

it.each([0, 1, 2])("recognizes a paragraph at document index %s", (index) => {
  const nodes = [schema.node("paragraph"), schema.node("paragraph"), schema.node("paragraph")];
  nodes[index] = schema.node("paragraph", null, schema.text("/"));
  const doc = schema.node("doc", null, nodes);
  const current = EditorState.create({ doc, selection: TextSelection.create(doc, index * 2 + 2) });
  expect(getSlashMenuFilter(current)).toBe("");
});
