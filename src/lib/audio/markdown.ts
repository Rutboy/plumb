import type { Definition, Link, Nodes, Parent, Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";

const MANAGED_AUDIO_HREF =
  /^\/api\/audio\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$/;
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkStringify);

export interface ManagedAudioReference {
  assetId: string;
  href: string;
}

/** Only authenticated application asset URLs identify an audio block. */
export function parseManagedAudioHref(href: string): ManagedAudioReference | null {
  const match = MANAGED_AUDIO_HREF.exec(href);
  return match ? { assetId: match[1].toLowerCase(), href } : null;
}

function walk(
  node: Nodes,
  visit: (node: Nodes, parent?: Parent, index?: number) => void,
  parent?: Parent,
  index?: number,
) {
  visit(node, parent, index);
  if ("children" in node) node.children.forEach((child, childIndex) => walk(child, visit, node, childIndex));
}

export function parseManagedAudioMarkdown(source: string): {
  references: readonly ManagedAudioReference[];
  counts: ReadonlyMap<string, number>;
  rewrite(replacements: ReadonlyMap<string, string>): string;
} {
  // CommonMark can decode character references and punctuation escapes in a
  // destination. Fall back to the parser for either; a literal-only document
  // without this URL cannot contain an authenticated audio reference.
  if (!source.includes("/api/audio/") && !/[&\\]/.test(source)) {
    return { references: [], counts: new Map(), rewrite: () => source };
  }
  const tree = parser.parse(source) as Root;
  const definitions = new Map<string, Definition>();
  walk(tree, (node) => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
  });
  const references = new Map<string, ManagedAudioReference>();
  const counts = new Map<string, number>();
  walk(tree, (node) => {
    const href =
      node.type === "link"
        ? node.url
        : node.type === "linkReference"
          ? definitions.get(node.identifier)?.url
          : undefined;
    const reference = href ? parseManagedAudioHref(href) : null;
    if (reference) {
      references.set(reference.assetId, reference);
      counts.set(reference.assetId, (counts.get(reference.assetId) ?? 0) + 1);
    }
  });
  return {
    references: [...references.values()],
    counts,
    rewrite(replacements) {
      if (![...references.keys()].some((id) => replacements.has(id))) return source;
      const replacedDefinitions = new Set<string>();
      walk(tree, (node, parent, index) => {
        const href =
          node.type === "link"
            ? node.url
            : node.type === "linkReference"
              ? definitions.get(node.identifier)?.url
              : undefined;
        const reference = href ? parseManagedAudioHref(href) : null;
        const replacement = reference && replacements.get(reference.assetId);
        if (!replacement) return;
        if (node.type === "link") node.url = replacement;
        else if (node.type === "linkReference" && parent && index !== undefined) {
          replacedDefinitions.add(node.identifier);
          const link: Link = {
            type: "link",
            url: replacement,
            title: definitions.get(node.identifier)?.title,
            children: node.children,
          };
          parent.children[index] = link;
        }
      });
      const remaining = new Set<string>();
      walk(tree, (node) => {
        if (node.type === "linkReference" || node.type === "imageReference") remaining.add(node.identifier);
      });
      // Shared image definitions remain intact; only consumed link definitions go.
      walk(tree, (node) => {
        if ("children" in node)
          node.children = node.children.filter(
            (child) =>
              child.type !== "definition" ||
              !replacedDefinitions.has(child.identifier) ||
              remaining.has(child.identifier),
          ) as typeof node.children;
      });
      return parser.stringify(tree);
    },
  };
}

export function collectManagedAudioReferences(source: string): readonly ManagedAudioReference[] {
  return parseManagedAudioMarkdown(source).references;
}

/** Counts occurrences as well as identities for creation entitlement checks. */
export function countManagedAudioReferences(source: string): ReadonlyMap<string, number> {
  return parseManagedAudioMarkdown(source).counts;
}

export function rewriteManagedAudioReferences(source: string, replacements: ReadonlyMap<string, string>): string {
  return parseManagedAudioMarkdown(source).rewrite(replacements);
}
