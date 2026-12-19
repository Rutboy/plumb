import type { Parent, PhrasingContent, Text } from "mdast";
import type { Processor } from "unified";
import { findWikiLinks } from "@/lib/wiki-links";
import { decodeTableWikiBody } from "@/lib/markdown-structure";
import { escapePortableTableText, portablePhrasingText, preserveSourceImageAlt } from "./portable-text";

export interface WikiLinkNode extends Parent {
  type: "wikiLink";
  value: string;
  target: string;
  alias: string | null;
  children: Text[];
}

declare module "mdast" {
  interface PhrasingContentMap {
    wikiLink: WikiLinkNode;
  }
  interface RootContentMap {
    wikiLink: WikiLinkNode;
  }
}

type Code = number | null;
type Token = { type: string };
type State = (code: Code) => State | undefined;
type Effects = { enter(type: string): void; exit(type: string): void; consume(code: Code): void };
type CompileContext = {
  stack: Array<Parent | WikiLinkNode>;
  enter(node: WikiLinkNode, token: Token): void;
  exit(token: Token): void;
  sliceSerialize(token: Token): string;
};

function wikiSyntax() {
  return { text: { 91: { name: "wikiLink", tokenize } } };

  function tokenize(effects: Effects, ok: State, nok: State): State {
    let raw = "";
    return start;
    function take(code: Code) {
      effects.consume(code);
      raw += String.fromCharCode(code!);
    }
    function start(code: Code) {
      if (code !== 91) return nok(code);
      effects.enter("wikiLink");
      take(code);
      return second;
    }
    function second(code: Code) {
      if (code !== 91) return nok(code);
      take(code);
      return content;
    }
    function content(code: Code): State | undefined {
      if (code === null || code < 0 || code === 10 || code === 13) return nok(code);
      take(code);
      if (!raw.endsWith("]]")) return content;
      const complete = (inTable = false) =>
        findWikiLinks(raw, { inTable }).some((link) => link.from === 0 && link.to === raw.length);
      const plain = complete();
      const table = complete(true);
      if (!plain && !table) return content;
      // An escaped literal ] at a table target's edge can look like the first
      // closing delimiter before GFM's outer escape layer has been removed.
      if (plain && !table && raw.endsWith("\\\\]]")) return possibleThirdBracket;
      effects.exit("wikiLink");
      return ok;
    }
    function possibleThirdBracket(code: Code): State | undefined {
      if (code === 93) return content(code);
      effects.exit("wikiLink");
      return ok(code);
    }
  }
}

function wikiFromMarkdown() {
  return {
    enter: {
      wikiLink(this: CompileContext, token: Token) {
        this.enter({ type: "wikiLink", value: "", target: "", alias: null, children: [] }, token);
      },
    },
    exit: {
      wikiLink(this: CompileContext, token: Token) {
        const node = this.stack.at(-1) as WikiLinkNode;
        const raw = this.sliceSerialize(token);
        const occurrence = findWikiLinks(raw)[0] ?? findWikiLinks(raw, { inTable: true })[0]!;
        node.value = raw;
        node.target = occurrence.target;
        node.alias = occurrence.alias;
        node.children = [{ type: "text", value: occurrence.alias ?? occurrence.target }];
        this.exit(token);
      },
    },
  };
}

/** Wiki syntax is registered before CommonMark can unescape its brackets. */
export function remarkWikiLinks(this: Processor) {
  const data = this.data() as {
    micromarkExtensions?: unknown[];
    fromMarkdownExtensions?: unknown[];
    toMarkdownExtensions?: unknown[];
  };
  (data.micromarkExtensions ??= []).push(wikiSyntax());
  (data.fromMarkdownExtensions ??= []).push(wikiFromMarkdown());
  (data.toMarkdownExtensions ??= []).push({
    unsafe: [{ character: "[", after: "\\[" }],
    handlers: {
      wikiLink(node: WikiLinkNode, _parent: unknown, state: { stack: string[] }) {
        // Milkdown's mark serializer supplies literal text children; parsed
        // Markdown supplies `value`. Neither path writes technical identity.
        return escapePortableTableText(portablePhrasingText(node), state.stack);
      },
      memberMention(node: { children: Text[] }, _parent: unknown, state: { stack: string[] }) {
        return escapePortableTableText(portablePhrasingText(node), state.stack);
      },
    },
  });
  return (tree: Parent, file: { value?: unknown }) => {
    preserveSourceImageAlt(tree, file.value);
    const source = typeof file.value === "string" ? file.value : "";
    const sourceLinks = source ? new Map(findWikiLinks(source).map((link) => [link.from, link])) : null;
    let ordinal = 0;
    const visit = (node: Parent | PhrasingContent, inTableCell = false) => {
      if (node.type === "wikiLink") {
        const wiki = node as WikiLinkNode;
        if (inTableCell) {
          const value = decodeTableWikiBody(wiki.value).text;
          const parsed = findWikiLinks(wiki.value, { inTable: true })[0];
          if (parsed) {
            wiki.value = value;
            wiki.target = parsed.target;
            wiki.alias = parsed.alias;
            wiki.children = [{ type: "text", value: parsed.alias ?? parsed.target }];
          }
        }
        const occurrence = findWikiLinks(wiki.value)[0];
        wiki.data = {
          hName: "a",
          hProperties: {
            href: occurrence?.date ? `/day/${occurrence.date}` : "#",
            className: ["wiki-link"],
            "data-wiki-target": wiki.target,
            "data-wiki-alias": wiki.alias ?? "",
            "data-wiki-ordinal": ordinal++,
          },
        };
      }
      if ("children" in node) {
        const parent = node as Parent;
        const children: Parent["children"] = [];
        for (const child of node.children) {
          if (child.type === "wikiLink" && sourceLinks) {
            const wiki = child as WikiLinkNode;
            const start = wiki.position?.start.offset;
            const end = wiki.position?.end.offset;
            const candidate = start === undefined ? undefined : sourceLinks.get(start);
            const occurrence = candidate && end !== undefined && candidate.to <= end ? candidate : undefined;
            if (!occurrence) {
              // A table-only escape form outside a real table stays literal.
              children.push({
                type: "text",
                value: wiki.value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, "$1"),
                position: wiki.position,
              } as Text);
              continue;
            }
            wiki.value = occurrence.raw;
            wiki.target = occurrence.target;
            wiki.alias = occurrence.alias;
            wiki.children = [{ type: "text", value: occurrence.alias ?? occurrence.target }];
            children.push(wiki);
            visit(wiki, inTableCell || node.type === "tableCell");
            if (end! > occurrence.to) children.push({ type: "text", value: source.slice(occurrence.to, end) } as Text);
            continue;
          }
          children.push(child);
          visit(child as Parent | PhrasingContent, inTableCell || node.type === "tableCell");
        }
        parent.children = children;
      }
    };
    visit(tree);
  };
}
