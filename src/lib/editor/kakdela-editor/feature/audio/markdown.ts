import type { Root, RootContent, PhrasingContent } from "mdast";
import { parseManagedAudioHref } from "@/lib/audio/markdown";
import { audioOccurrenceId } from "@/lib/audio/summary-markdown";

function plainLabel(children: PhrasingContent[]): string {
  return children
    .map((child) => ("value" in child ? child.value : "children" in child ? plainLabel(child.children) : ""))
    .join("");
}

/** Only a whole paragraph containing one strict managed audio link is a block. */
export function remarkAudio() {
  return (tree: Root) => {
    const definitions = new Map<string, { url: string; title?: string | null }>();
    const collect = (node: Root | RootContent) => {
      if (node.type === "definition" && !definitions.has(node.identifier.toLowerCase()))
        definitions.set(node.identifier.toLowerCase(), node);
      if ("children" in node) node.children.forEach((child) => collect(child as RootContent));
    };
    collect(tree);
    const visit = (parent: { children: RootContent[] }) => {
      parent.children.forEach((child, index) => {
        if (child.type === "paragraph" && child.children.length === 1) {
          const link = child.children[0]!;
          const target =
            link.type === "link"
              ? link
              : link.type === "linkReference"
                ? definitions.get(link.identifier.toLowerCase())
                : undefined;
          const url = target?.url;
          const ref = url ? parseManagedAudioHref(url) : null;
          if (ref && "children" in link) {
            parent.children[index] = {
              type: "kakdelaAudio",
              src: ref.href,
              label: plainLabel(link.children) || "Аудиозапись",
              occurrenceId: audioOccurrenceId(target?.title) ?? "",
            } as unknown as RootContent;
            return;
          }
        }
        if ("children" in child) visit(child as { children: RootContent[] });
      });
    };
    visit(tree);
  };
}
