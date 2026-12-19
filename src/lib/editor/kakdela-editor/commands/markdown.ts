import { editorViewCtx, parserCtx, type Editor } from "@milkdown/kit/core";
import { closeHistory } from "@milkdown/kit/prose/history";
import { Slice } from "@milkdown/kit/prose/model";
import { Plugin, type Transaction } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import { referenceDefinitionsAttribute, replaceReferenceDefinitionsMeta } from "../core/reference-definitions";
export const audioEntryMeta = "kakdela-audio-entry-ui";

export interface MarkdownCommandControl {
  focus(): void;
  focusTaskMenuAfterMove?(id: string): boolean;
  captureSelection(): void;
  isEmpty(): boolean;
  ensureAudioEntry?(options?: { additional?: boolean }): boolean;
  applyMarkdown(markdown: string, mode: "replace" | "insert"): boolean;
}

export function createMarkdownCommands() {
  let last: number | null = null;
  let captured: number | null = null;
  const accepted = new WeakSet<Transaction>();
  const plugin = $prose(
    () =>
      new Plugin({
        state: {
          init() {
            last = null;
            captured = null;
            return null;
          },
          apply(tr) {
            accepted.add(tr);
            if (last !== null) last = tr.mapping.map(last, 1);
            if (captured !== null) captured = tr.mapping.map(captured, 1);
            return null;
          },
        },
        view: (view) => ({
          update() {
            if (view.hasFocus()) last = view.state.selection.to;
          },
        }),
        props: {
          handleDOMEvents: {
            focus(view) {
              last = view.state.selection.to;
              return false;
            },
            blur(view) {
              last = view.state.selection.to;
              return false;
            },
          },
        },
      }),
  );
  return {
    plugin,
    control(editor: Editor): MarkdownCommandControl {
      return {
        focus: () => editor.action((ctx) => ctx.get(editorViewCtx).focus()),
        captureSelection() {
          captured = last;
        },
        ensureAudioEntry: ({ additional = false } = {}) =>
          editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            const type = view.state.schema.nodes["audio-block"];
            if (!view.editable || view.composing || !type) return false;
            let exists = false;
            view.state.doc.descendants((node) => {
              if (node.type === type && (!additional || !node.attrs.src)) exists = true;
            });
            if (exists) return true;
            const doc = view.state.doc;
            const blank =
              doc.childCount === 1 && doc.firstChild?.type.name === "paragraph" && doc.firstChild.content.size === 0;
            const tr = blank
              ? view.state.tr.replaceWith(0, doc.content.size, type.create())
              : view.state.tr.insert(doc.content.size, type.create());
            view.dispatch(tr.setMeta("addToHistory", false).setMeta(audioEntryMeta, true));
            return true;
          }),
        isEmpty: () =>
          editor.action((ctx) => {
            const doc = ctx.get(editorViewCtx).state.doc;
            if (doc.attrs[referenceDefinitionsAttribute]?.length) return false;
            let onlyText = true;
            doc.descendants((node) => {
              if (node.isLeaf && !node.isText) onlyText = false;
            });
            return (
              onlyText &&
              !doc.textContent.trim() &&
              Array.from({ length: doc.childCount }, (_, i) => doc.child(i)).every(
                (node) => node.type.name === "paragraph",
              )
            );
          }),
        applyMarkdown: (markdown, mode) =>
          editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            if (!view.editable || view.composing) return false;
            const parsed = ctx.get(parserCtx)(markdown);
            if (!parsed) return false;
            const tr = closeHistory(view.state.tr);
            const definitions = parsed.attrs[referenceDefinitionsAttribute] ?? [];
            tr.setDocAttribute(
              referenceDefinitionsAttribute,
              mode === "replace"
                ? definitions
                : [...(view.state.doc.attrs[referenceDefinitionsAttribute] ?? []), ...definitions],
            );
            tr.setMeta(replaceReferenceDefinitionsMeta, true);
            if (mode === "replace") tr.replaceWith(0, tr.doc.content.size, parsed.content);
            else {
              // Collapse at the end of the saved range: selected text is preserved.
              const pos =
                captured !== null && captured >= 0 && captured <= tr.doc.content.size ? captured : tr.doc.content.size;
              tr.replaceRange(pos, pos, new Slice(parsed.content, 0, 0));
            }
            view.dispatch(tr.scrollIntoView());
            // Separate subsequent typing/applications from this single undo step.
            view.dispatch(closeHistory(view.state.tr));
            last = view.state.selection.to;
            captured = last;
            // Feature appendTransactions may normalize the resulting document.
            // Track acceptance, rather than requiring an identical final snapshot.
            return accepted.has(tr);
          }),
      };
    },
  };
}
