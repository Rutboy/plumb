import { editorViewCtx, parserCtx, schemaCtx, serializerCtx } from "@milkdown/kit/core";
import { DOMParser, DOMSerializer, Fragment, Slice, type Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { closeHistory } from "@milkdown/kit/prose/history";
import type { Ctx } from "@milkdown/kit/ctx";
import type { EditorView } from "@milkdown/kit/prose/view";
import { Plugin, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import { cellAround } from "@milkdown/kit/prose/tables";
import { $prose } from "@milkdown/kit/utils";

const payloadAttribute = "data-kakdela-footnotes";
// Match the Markdown parser's identifier normalization, including Unicode.
const labelKey = (label: string) =>
  label
    .replace(/[\t\n\r ]+/g, " ")
    .replace(/^ | $/g, "")
    .toLowerCase()
    .toUpperCase();
const isDefinition = (node: ProseMirrorNode) => node.type.name === "footnote_definition";

function definitionsFor(content: Fragment, doc: ProseMirrorNode) {
  const definitions = new Map<string, ProseMirrorNode>();
  doc.descendants((node) => {
    if (isDefinition(node) && !definitions.has(labelKey(node.attrs.label)))
      definitions.set(labelKey(node.attrs.label), node);
  });
  const selected = new Set<string>();
  content.descendants((node) => {
    if (isDefinition(node) && definitions.get(labelKey(node.attrs.label))?.content.eq(node.content))
      selected.add(labelKey(node.attrs.label));
  });
  const needed: ProseMirrorNode[] = [];
  const visit = (fragment: Fragment) =>
    fragment.descendants((node) => {
      if (node.type.name !== "footnote_reference") return;
      const key = labelKey(node.attrs.label);
      if (selected.has(key)) return;
      selected.add(key);
      const definition = definitions.get(key);
      if (definition) {
        needed.push(definition);
        visit(definition.content);
      }
    });
  visit(content);
  return needed;
}

type PasteInsertion = (transaction: Transaction, slice: Slice) => Transaction | null;

/** Share one definition merge with normal and rectangular table insertion. */
export function pasteFootnotes(
  ctx: Ctx,
  view: EditorView,
  event: ClipboardEvent,
  slice: Slice,
  insert: PasteInsertion = (transaction, content) => transaction.replaceSelection(content),
) {
  const schema = view.state.schema;
  if (!view.editable || view.state.selection.$from.parent.type.spec.code) return false;
  const html = event.clipboardData?.getData("text/html");
  const template = view.dom.ownerDocument.createElement("template");
  template.innerHTML = html ?? "";
  const payload = template.content.querySelector(`[${payloadAttribute}]`)?.getAttribute(payloadAttribute);
  if (!html) {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!/^\[\^[^\]]+\]:/m.test(text)) return false;
    const doc = ctx.get(parserCtx)(text);
    if (!doc) return false;
    slice = new Slice(doc.content, 0, 0);
  }
  if (!payload && !slice.content.content.some(isDefinition)) return false;
  template.innerHTML = payload ?? "";
  // Metadata is untrusted clipboard input too. Remove any forged internal
  // bypass, then apply the application's ordinary HTML normalization.
  template.content.querySelectorAll("[data-pm-slice]").forEach((element) => element.removeAttribute("data-pm-slice"));
  const normalized =
    view.someProp("transformPastedHTML", (transform) => transform(template.innerHTML, view)) ?? template.innerHTML;
  template.innerHTML = normalized;
  const parsed = DOMParser.fromSchema(schema).parse(template.content);
  // Payload includes a complete definition when the visible range ended
  // partway through its body. Prefer that complete source over the slice.
  const incoming = [...parsed.content.content.filter(isDefinition), ...slice.content.content.filter(isDefinition)];
  if (!incoming.length) return false;
  const existing = new Map<string, ProseMirrorNode>();
  view.state.tr.deleteSelection().doc.descendants((node) => {
    if (isDefinition(node) && !existing.has(labelKey(node.attrs.label))) existing.set(labelKey(node.attrs.label), node);
  });
  const occupied = new Set([...existing.keys(), ...incoming.map((node) => labelKey(node.attrs.label))]);
  const remap = new Map<string, string>();
  for (const definition of incoming) {
    const label = String(definition.attrs.label);
    const key = labelKey(label);
    if (remap.has(key)) continue;
    const current = existing.get(key);
    let next = label;
    if (current && !current.content.eq(definition.content)) {
      let suffix = 2;
      while (occupied.has(labelKey(`${label}-${suffix}`))) suffix++;
      next = `${label}-${suffix}`;
    }
    remap.set(key, next);
    occupied.add(labelKey(next));
  }
  const mapContent = (node: ProseMirrorNode): ProseMirrorNode => {
    if (node.isText) return node;
    const label = remap.get(labelKey(String(node.attrs.label ?? "")));
    const attrs =
      label && (isDefinition(node) || node.type.name === "footnote_reference") ? { ...node.attrs, label } : node.attrs;
    return node.type.create(
      attrs,
      node.isLeaf ? null : Fragment.fromArray(node.content.content.map(mapContent)),
      node.marks,
    );
  };
  // A remapped dependency changes its parent definition's meaning too.
  // Propagate until stable, including cyclic reference graphs.
  for (let pass = 0; pass < incoming.length; pass++) {
    let changed = false;
    for (const definition of incoming) {
      const label = String(definition.attrs.label);
      const key = labelKey(label);
      const current = existing.get(key);
      if (remap.get(key) !== label || !current || current.content.eq(mapContent(definition).content)) continue;
      let suffix = 2;
      while (occupied.has(labelKey(`${label}-${suffix}`))) suffix++;
      const next = `${label}-${suffix}`;
      remap.set(key, next);
      occupied.add(labelKey(next));
      changed = true;
    }
    if (!changed) break;
  }
  const added = new Set<string>();
  const additions = incoming.filter((definition) => {
    const key = labelKey(definition.attrs.label);
    if (added.has(key)) return false;
    added.add(key);
    return !existing.has(key) || remap.get(key) !== definition.attrs.label;
  });
  const content = Fragment.fromArray(slice.content.content.filter((node) => !isDefinition(node)).map(mapContent));
  const maxOpen = Slice.maxOpen(content);
  const tr = insert(
    closeHistory(view.state.tr),
    new Slice(content, Math.min(slice.openStart, maxOpen.openStart), Math.min(slice.openEnd, maxOpen.openEnd)),
  );
  if (!tr) return false;
  if (additions.length) {
    // Keep the editor's trailing insertion line at EOF, where it remains
    // transient, instead of turning it into an authored br between definitions.
    const last = tr.doc.lastChild;
    const position =
      tr.doc.content.size - (last?.type.name === "paragraph" && last.content.size === 0 ? last.nodeSize : 0);
    tr.insert(position, additions.map(mapContent));
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** Clipboard-only HTML carries the definitions outside the selected slice.
 * Its open depths and partial text semantics therefore stay native to PM.
 * Definitions are parsed by the same schema DOM parser, never nodeFromJSON.
 */
export const footnoteClipboard = $prose((ctx) => {
  const schema = ctx.get(schemaCtx);
  const base = DOMSerializer.fromSchema(schema);
  const serializer = new DOMSerializer(base.nodes, base.marks);
  const baseSerialize = base.serializeFragment.bind(base);
  serializer.serializeFragment = (fragment, options, target) => {
    const dom = baseSerialize(fragment, options, target);
    const definitions = definitionsFor(fragment, ctx.get(editorViewCtx).state.doc);
    const host = Array.from(dom.childNodes).find((node) => node.nodeType === 1) as Element | undefined;
    if (host && definitions.length) {
      const wrapper = host.ownerDocument.createElement("div");
      wrapper.append(baseSerialize(Fragment.fromArray(definitions), options));
      host.setAttribute(payloadAttribute, wrapper.innerHTML);
    }
    return dom;
  };
  return new Plugin({
    props: {
      clipboardSerializer: serializer,
      clipboardTextSerializer(slice, view) {
        const definitions = definitionsFor(slice.content, view.state.doc);
        const selection = view.state.selection;
        if (!definitions.length && selection instanceof TextSelection) {
          const cell = cellAround(selection.$from);
          if (cell && cell.pos === cellAround(selection.$to)?.pos) {
            return slice.content.textBetween(0, slice.content.size, "\n", (node) =>
              node.type.name === "hardbreak" ? "\n" : (node.type.spec.leafText?.(node) ?? ""),
            );
          }
        }
        const pureText = (content: Fragment): boolean =>
          content.childCount === 1 && (content.firstChild!.isText || pureText(content.firstChild!.content));
        if (!definitions.length && pureText(slice.content))
          return slice.content.textBetween(0, slice.content.size, "\n\n");
        const body = slice.content.firstChild?.isInline
          ? Fragment.from(schema.nodes.paragraph!.create(null, slice.content))
          : slice.content;
        const doc = schema.topNodeType.createAndFill(null, body.append(Fragment.fromArray(definitions)));
        return doc ? ctx.get(serializerCtx)(doc) : "";
      },
      handlePaste: (view, event, slice) => pasteFootnotes(ctx, view, event, slice),
    },
  });
});
