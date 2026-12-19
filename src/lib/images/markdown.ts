import type {
  Definition,
  Image,
  ImageReference,
  Nodes,
  Parent,
  Root,
} from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { dateKeySchema, type DateKey } from "@/lib/date";

const ASSET_HREF = /^\/api\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const PORTABLE_HREF = /^\.\/images\/(\d{4}-\d{2}-\d{2})\/([0-9a-f]{64})\.webp$/i;

export type ManagedImageToken = `asset:${string}` | `sha256:${string}`;

export type ManagedImageReference =
  | {
      kind: "asset-id";
      token: `asset:${string}`;
      assetId: string;
      href: string;
    }
  | {
      kind: "content-hash";
      token: `sha256:${string}`;
      contentHash: string;
      date: DateKey;
      href: string;
    };

export interface ManagedImageMarkdown {
  references: readonly ManagedImageReference[];
  rewrite(replacements: ReadonlyMap<ManagedImageToken, string>): string;
}

interface LocatedImage {
  node: Image | ImageReference;
  parent: Parent;
  index: number;
  reference: ManagedImageReference;
  title: string | null | undefined;
}

interface LocatedDefinition {
  node: Definition;
  parent: Parent;
  index: number;
}

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkStringify);

export function parseManagedImageHref(href: string): ManagedImageReference | null {
  const assetMatch = ASSET_HREF.exec(href);
  if (assetMatch) {
    const assetId = assetMatch[1].toLowerCase();
    return {
      kind: "asset-id",
      token: `asset:${assetId}`,
      assetId,
      href,
    };
  }

  const portableMatch = PORTABLE_HREF.exec(href);
  if (!portableMatch) return null;

  const parsedDate = dateKeySchema.safeParse(portableMatch[1]);
  if (!parsedDate.success) return null;

  const contentHash = portableMatch[2].toLowerCase();
  return {
    kind: "content-hash",
    token: `sha256:${contentHash}`,
    contentHash,
    date: parsedDate.data,
    href,
  };
}

export function parseManagedImageMarkdown(source: string): ManagedImageMarkdown {
  // CommonMark image syntax requires this literal opener, including reference
  // images. Character references cannot introduce Markdown delimiters.
  if (!source.includes("![")) return { references: [], rewrite: () => source };
  const tree = markdown.parse(source) as Root;
  const definitions = new Map<string, LocatedDefinition>();

  walk(tree, (node, parent, index) => {
    if (node.type === "definition" && parent && index !== undefined) {
      // CommonMark resolves duplicate definitions to the first occurrence.
      // Keep the same rule at every managed-image boundary so ownership checks
      // and portable rewrites cannot disagree with the rendered document.
      if (!definitions.has(node.identifier)) {
        definitions.set(node.identifier, { node, parent, index });
      }
    }
  });

  const located: LocatedImage[] = [];
  const uniqueReferences = new Map<ManagedImageToken, ManagedImageReference>();

  walk(tree, (node, parent, index) => {
    if (!parent || index === undefined) return;

    let href: string;
    let title: string | null | undefined;
    if (node.type === "image") {
      href = node.url;
      title = node.title;
    } else if (node.type === "imageReference") {
      const definition = definitions.get(node.identifier)?.node;
      if (!definition) return;
      href = definition.url;
      title = definition.title;
    } else {
      return;
    }

    const reference = parseManagedImageHref(href);
    if (!reference) return;

    located.push({ node, parent, index, reference, title });
    if (!uniqueReferences.has(reference.token)) {
      uniqueReferences.set(reference.token, reference);
    }
  });

  const references = [...uniqueReferences.values()];

  return {
    references,
    rewrite(replacements) {
      // Validation still resolves every managed asset, but an identity rewrite
      // must not normalize unrelated Markdown or turn an autosave ACK into a
      // transformed document (and strand the next revision on its old baseline).
      if (located.every(({ reference }) => {
        const replacement = replacements.get(reference.token);
        return replacement === undefined || replacement === reference.href;
      })) {
        return source;
      }

      const rewrittenDefinitions = new Set<string>();
      for (const occurrence of located) {
        const replacement = replacements.get(occurrence.reference.token);
        if (replacement === undefined) continue;

        if (occurrence.node.type === "image") {
          occurrence.node.url = replacement;
          continue;
        }

        rewrittenDefinitions.add(occurrence.node.identifier);

        const replacementNode: Image = {
          type: "image",
          url: replacement,
          alt: occurrence.node.alt,
          title: occurrence.title,
        };
        occurrence.parent.children[occurrence.index] = replacementNode;
      }


      if (rewrittenDefinitions.size > 0) {
        const remainingReferenceIdentifiers = new Set<string>();
        walk(tree, (node) => {
          if (node.type === "imageReference" || node.type === "linkReference") {
            remainingReferenceIdentifiers.add(node.identifier);
          }
        });
        const removals = new Map<Parent, number[]>();
        for (const identifier of rewrittenDefinitions) {
          const definition = definitions.get(identifier);
          if (!definition) continue;
          if (!remainingReferenceIdentifiers.has(identifier)) {
            const indexes = removals.get(definition.parent) ?? [];
            indexes.push(definition.index);
            removals.set(definition.parent, indexes);
          }
        }
        for (const [parent, indexes] of removals) {
          for (const index of indexes.sort((left, right) => right - left)) parent.children.splice(index, 1);
        }
      }

      return markdown.stringify(tree);
    },
  };
}

function imageDefinitions(tree: Root): ReadonlyMap<string, Definition> {
  const definitions = new Map<string, Definition>();
  walk(tree, (node) => {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node);
    }
  });
  return definitions;
}

function imageHref(node: Nodes, definitions: ReadonlyMap<string, Definition>): string | null {
  if (node.type === "image") return node.url;
  if (node.type === "imageReference") return definitions.get(node.identifier)?.url ?? null;
  return null;
}

export function collectManagedImageReferences(source: string): readonly ManagedImageReference[] {
  return parseManagedImageMarkdown(source).references;
}

/** Detects inline binary image payloads without matching code blocks or ordinary links. */
export function containsImageDataUri(source: string): boolean {
  if (!source.includes("![")) return false;
  const tree = markdown.parse(source) as Root;
  const definitions = imageDefinitions(tree);
  let found = false;
  walk(tree, (node) => {
    if (found) return;
    const href = imageHref(node, definitions);
    if (href !== null && /^data:/i.test(href.trimStart())) found = true;
  });
  return found;
}

export function rewriteManagedImageReferences(
  source: string,
  replacements: ReadonlyMap<ManagedImageToken, string>,
): string {
  return parseManagedImageMarkdown(source).rewrite(replacements);
}

function walk(
  node: Nodes,
  visitor: (node: Nodes, parent?: Parent, index?: number) => void,
  parent?: Parent,
  index?: number,
): void {
  visitor(node, parent, index);
  if (!("children" in node)) return;
  node.children.forEach((child, childIndex) => walk(child, visitor, node, childIndex));
}
