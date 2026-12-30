import type { RootContent, Root } from "mdast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";

const parser = unified().use(remarkParse).use(remarkGfm);

// KakDela lib/import/markdown.ts. The lookup set is the complete authority.
export function resolvePath(note: string, href: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(href.split("#", 1)[0]);
  } catch {
    return null;
  }
  if (!decoded || /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(decoded) || /[\u0000-\u001f?]/u.test(decoded)) return null;
  const parts = note.split("/").slice(0, -1);
  for (const part of decoded.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/").normalize("NFC");
}

export function relativePath(from: string, to: string) {
  const base = from.split("/").slice(0, -1),
    target = to.split("/");
  while (base.length && base[0] === target[0]) {
    base.shift();
    target.shift();
  }
  return (
    "../".repeat(base.length) +
    target.map((s) => encodeURIComponent(s).replaceAll("(", "%28").replaceAll(")", "%29")).join("/")
  );
}

type Resolve = (href: string, image: boolean, obsidian: boolean) => string | undefined;
export function projectMarkdown(
  source: string,
  resolve: Resolve,
  importing = false,
  isolate = false,
  escaped?: (token: string) => void,
) {
  // No inline destination, reference, definition or embed can start without a bracket.
  if (!source.includes("[")) return source;
  // CommonMark definitions apply to the entire document. On append, give
  // incoming definitions a private label so they cannot shadow earlier days.
  const labels = new Map<string, string>();
  function label(identifier: string) {
    if (!labels.has(identifier)) labels.set(identifier, crypto.randomUUID());
    return "[" + labels.get(identifier) + "]";
  }
  const edits: { from: number; to: number; text: string }[] = [];
  const used = new Map<string, boolean>();
  const nodes: RootContent[] = [];
  function walk(node: Root | RootContent) {
    if (node.type !== "root") nodes.push(node);
    if (node.type === "imageReference" || node.type === "linkReference")
      used.set(node.identifier, node.type === "imageReference" || !!used.get(node.identifier));
    if ("children" in node) for (const child of node.children) walk(child as RootContent);
  }
  walk(parser.parse(source));
  for (const node of nodes) {
    const from = node.position?.start.offset,
      to = node.position?.end.offset;
    if (from === undefined || to === undefined) continue;
    const raw = source.slice(from, to);
    if (isolate && node.type === "definition") {
      const boundary = raw.indexOf("]:");
      if (boundary < 1) throw new Error("definition");
      edits.push({ from, to: from + boundary + 1, text: label(node.identifier) });
    }
    if (isolate && (node.type === "imageReference" || node.type === "linkReference")) {
      const start = node.referenceType === "shortcut" ? to : from + raw.lastIndexOf("][") + 1;
      if (start <= from) throw new Error("reference");
      edits.push({ from: start, to, text: label(node.identifier) });
    }
    if (node.type === "text" && importing) {
      // KakDela's remark serializer can escape both opening brackets of a
      // wiki token. A text node cannot prove it used to be an active link.
      if (escaped) for (const match of raw.matchAll(/\\\[\\\[[^\]\r\n]+\\?\]\\?\]/gu)) escaped(match[0]);
      for (const match of raw.matchAll(/!\[\[([^\]\r\n]+)\]\]/gu)) {
        if (raw[match.index - 1] === "\\") continue;
        const [href, label] = match[1].split("|", 2);
        if (!/\.(png|jpe?g|avif|gif|webp|bmp)$/i.test(href)) continue;
        const url = resolve(href, true, true);
        if (!url) continue;
        const fallback =
          href
            .split("/")
            .at(-1)
            ?.replace(/\.[^.]+$/, "") ?? "";
        const alt = label && /^\d{1,4}$/.test(label) ? fallback + "|" + label : label || fallback;
        edits.push({
          from: from + match.index,
          to: from + match.index + match[0].length,
          text: "![" + alt.replace(/[\\[\]]/g, "\\$&") + "](" + url + ")",
        });
      }
      continue;
    }
    if (node.type !== "image" && node.type !== "link" && node.type !== "definition") continue;
    if (node.type === "definition" && !used.has(node.identifier)) continue;
    const url = resolve(
      node.url,
      node.type === "image" || (node.type === "definition" && !!used.get(node.identifier)),
      false,
    );
    if (!url || url === node.url) continue;
    // Patch the destination only. Preserve the authored label, title and line endings.
    const labelEnd = node.type === "link" ? (node.children.at(-1)?.position?.end.offset ?? from) - from : 0;
    const start = node.type === "definition" ? raw.indexOf("]:") + 2 : raw.indexOf("](", labelEnd) + 2;
    if (start < 2) throw new Error("destination");
    const dest = start + (raw.slice(start).match(/^\s*/)?.[0].length ?? 0);
    let end = dest;
    if (raw[dest] === "<") {
      end = raw.indexOf(">", dest) + 1;
      if (!end) throw new Error("destination");
    } else {
      let depth = 0;
      for (; end < raw.length; end++) {
        if (raw[end] === "\\") {
          end++;
          continue;
        }
        if (/\s/.test(raw[end])) break;
        if (raw[end] === "(") depth++;
        if (raw[end] === ")" && depth-- === 0) break;
      }
    }
    const fileTitle = importing && url.startsWith("/api/note-files/") && !node.title ? ' "kakdela-file-v1"' : "";
    edits.push({ from: from + dest, to: from + end, text: url + fileTitle });
  }
  const chunks: string[] = [];
  let offset = 0;
  for (const edit of edits.sort((a, b) => a.from - b.from)) {
    if (edit.from < offset) throw new Error("overlap");
    chunks.push(source.slice(offset, edit.from), edit.text);
    offset = edit.to;
  }
  chunks.push(source.slice(offset));
  return chunks.join("");
}
