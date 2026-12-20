import { docSchema } from "@milkdown/kit/preset/commonmark";
import { AllSelection, Plugin } from "@milkdown/kit/prose/state";
import { isHistoryTransaction } from "@milkdown/kit/prose/history";
import { ReplaceStep } from "@milkdown/kit/prose/transform";
import { $node, $prose, $remark } from "@milkdown/kit/utils";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";

type Definition = { identifier: string; label?: string; url: string; title?: string | null };
type MarkdownNode = { type: string; children?: MarkdownNode[]; kakDelaDefinitions?: Definition[] };
export const referenceDefinitionsAttribute = "referenceDefinitions";
export const replaceReferenceDefinitionsMeta = "kakdela-replace-reference-definitions";

// Run before commonmark's remark-inline-links, which needs these definitions
// to resolve references but then removes them, including unused/duplicate ones.
export const preserveReferenceDefinitions = $remark("kakDelaReferenceDefinitions", () => () => (tree: MarkdownNode) => {
  const definitions: Definition[] = [];
  const visit = (node: MarkdownNode) => {
    if (node.type === "definition") {
      const { identifier, label, url, title } = node as MarkdownNode & Definition;
      definitions.push({ identifier, label, url, title });
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  tree.kakDelaDefinitions = definitions;
});

// Definitions are canonical source content owned by this document. Root attrs
// keep them undoable without invisible blocks interfering with keyboard edits.
export const referenceDefinitionDocument = $node("doc", () => ({
  ...docSchema.schema,
  attrs: { [referenceDefinitionsAttribute]: { default: [] } },
  parseMarkdown: {
    match: (node) => node.type === "root",
    runner: (state, node, type) => {
      state.injectRoot(node, type, { [referenceDefinitionsAttribute]: node.kakDelaDefinitions ?? [] });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "doc",
    runner: (state, node) => {
      // Match the standard document serializer's handling of the typing line
      // after the last block. Keep explicit empty paragraphs between blocks.
      const last = node.lastChild;
      const content =
        last?.type.name === "paragraph" && last.content.size === 0
          ? node.content.cut(0, node.content.size - last.nodeSize)
          : node.content;
      // Some transient editor blocks intentionally produce no Markdown.
      state.openNode("root", undefined, { children: [] }).next(content);
      for (const definition of node.attrs[referenceDefinitionsAttribute] as Definition[]) {
        state.openNode("definition", undefined, { ...definition }).closeNode();
      }
    },
  },
}));

// Select-all replacement is an intentional removal of the entire source.
// Ordinary paragraph/range edits retain definitions, even when temporarily unused.
export const clearSelectedDocumentDefinitions = $prose(
  () =>
    new Plugin({
      appendTransaction(transactions, previous, current) {
        if (
          !(previous.selection instanceof AllSelection) ||
          !transactions.some((tr) =>
            tr.steps.some(
              (step, index) =>
                step instanceof ReplaceStep && step.from === 0 && step.to === tr.docs[index].content.size,
            ),
          ) ||
          transactions.some(
            (tr) =>
              isHistoryTransaction(tr) ||
              tr.getMeta(externalMarkdownPatchMeta) ||
              tr.getMeta(replaceReferenceDefinitionsMeta),
          ) ||
          !current.doc.attrs[referenceDefinitionsAttribute]?.length
        )
          return null;
        return current.tr.setDocAttribute(referenceDefinitionsAttribute, []);
      },
    }),
);
