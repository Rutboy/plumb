import type { Parent, Text } from "mdast";
import type { Processor } from "unified";
import { findHashtags } from "@/lib/hashtags";
import { findMentions } from "@/lib/mentions";
import { escapePortableTableText, portablePhrasingText, preserveSourceImageAlt } from "./portable-text";

export interface ConnectionSymbolNode extends Parent {
  type: "connectionSymbol";
  kind: "tag" | "mention";
  value: string;
  children: Text[];
}
declare module "mdast" {
  interface PhrasingContentMap {
    connectionSymbol: ConnectionSymbolNode;
  }
  interface RootContentMap {
    connectionSymbol: ConnectionSymbolNode;
  }
}
type Code = number | null;
type Token = { type: string };
type State = (code: Code) => State | undefined;
type Effects = {
  enter(type: string): void;
  exit(type: string): void;
  consume(code: Code): void;
  check(construct: { tokenize: (effects: Effects, ok: State, nok: State) => State }, ok: State, nok: State): State;
};
type CompileContext = {
  stack: Array<Parent | ConnectionSymbolNode>;
  enter(node: ConnectionSymbolNode, token: Token): void;
  exit(token: Token): void;
  sliceSerialize(token: Token): string;
};

function symbolSyntax() {
  const construct = { name: "connectionSymbol", tokenize };
  return { text: { 35: construct, 64: construct, 92: construct } };
  function tokenize(this: { previous: Code }, effects: Effects, ok: State, nok: State): State {
    const previous = this.previous;
    let raw = "";
    let kind: "tag" | "mention" = "tag";
    const character = (code: Code) => (code !== null && code >= 0 ? String.fromCharCode(code) : "");
    return start;
    function start(code: Code) {
      kind = code === 64 ? "mention" : "tag";
      const before = character(previous);
      if (/[\p{L}\p{N}\p{M}_-]/u.test(before) || (kind === "tag" ? /[#/]/u.test(before) : /[@./\\:+]/u.test(before)))
        return nok(code);
      effects.enter("connectionSymbol");
      effects.consume(code);
      raw += character(code);
      if (code === 92) return escapedHash;
      return content;
    }
    function escapedHash(code: Code) {
      if (code !== 35) return nok(code);
      effects.consume(code);
      raw += "#";
      return content;
    }
    function content(code: Code): State | undefined {
      const char = character(code);
      if (char && (/[\p{L}\p{N}\p{M}_-]/u.test(char) || (code! >= 0xd800 && code! <= 0xdfff))) {
        effects.consume(code);
        raw += char;
        return content;
      }
      if (code === 92) return effects.check({ tokenize: escapedCharacter }, consumeEscape, finish)(code);
      if (code === 47 && kind === "tag") return effects.check({ tokenize: slashSegment }, consumeSlash, finish)(code);
      if (code === 46 && kind === "mention") return effects.check({ tokenize: domainSuffix }, nok, finish)(code);
      if (code === 47 && kind === "mention") return nok(code);
      return finish(code);
    }
    function finish(code: Code) {
      const result = kind === "tag" ? findHashtags(raw) : findMentions(raw);
      if (result.length !== 1 || result[0]!.to !== raw.length) return nok(code);
      effects.exit("connectionSymbol");
      return ok(code);
    }
    function consumeEscape(code: Code) {
      effects.consume(code);
      raw += "\\";
      return consumeEscapedCharacter;
    }
    function consumeEscapedCharacter(code: Code) {
      effects.consume(code);
      raw += character(code);
      return content;
    }
    function consumeSlash(code: Code) {
      effects.consume(code);
      raw += "/";
      return content;
    }
    function escapedCharacter(effects: Effects, ok: State, nok: State): State {
      return (code) => {
        effects.consume(code);
        return (next) => (/[_-]/u.test(character(next)) ? ok(next) : nok(next));
      };
    }
    function slashSegment(effects: Effects, ok: State, nok: State): State {
      return (code) => {
        effects.consume(code);
        return (next) => (/[\p{L}\p{N}\p{M}_-]/u.test(character(next)) || next === 92 ? ok(next) : nok(next));
      };
    }
    function domainSuffix(effects: Effects, ok: State, nok: State): State {
      return (code) => {
        effects.consume(code);
        return (next) => (/[\p{L}\p{N}]/u.test(character(next)) ? ok(next) : nok(next));
      };
    }
  }
}

export function remarkSymbols(this: Processor) {
  const data = this.data() as {
    micromarkExtensions?: unknown[];
    fromMarkdownExtensions?: unknown[];
    toMarkdownExtensions?: unknown[];
  };
  (data.micromarkExtensions ??= []).push(symbolSyntax());
  (data.fromMarkdownExtensions ??= []).push({
    enter: {
      connectionSymbol(this: CompileContext, token: Token) {
        this.enter({ type: "connectionSymbol", kind: "tag", value: "", children: [] }, token);
      },
    },
    exit: {
      connectionSymbol(this: CompileContext, token: Token) {
        const node = this.stack.at(-1) as ConnectionSymbolNode;
        const raw = this.sliceSerialize(token);
        node.kind = raw.startsWith("@") ? "mention" : "tag";
        const value = (node.kind === "tag" ? findHashtags(raw) : findMentions(raw))[0]!.value;
        node.value = `${node.kind === "tag" ? "#" : "@"}${value}`;
        node.children = [{ type: "text", value: node.value }];
        this.exit(token);
      },
    },
  });
  (data.toMarkdownExtensions ??= []).push({
    unsafe: [{ character: "@", before: "(?:^|[\\s(])", after: "[^\\s]" }],
    handlers: {
      connectionSymbol: (node: ConnectionSymbolNode, _parent: unknown, state: { stack: string[] }) =>
        escapePortableTableText(portablePhrasingText(node), state.stack),
    },
  });
  return (tree: Parent, file: { value?: unknown }) => {
    preserveSourceImageAlt(tree, file.value);
    let ordinal = 0;
    const source = typeof file.value === "string" ? file.value : "";
    const sourceRanges = source
      ? new Set([
          ...findHashtags(source).map((item) => `tag:${item.from}:${item.to}`),
          ...findMentions(source).map((item) => `mention:${item.from}:${item.to}`),
        ])
      : null;
    const visit = (node: Parent) => {
      if (node.type === "connectionSymbol") {
        const symbol = node as ConnectionSymbolNode;
        symbol.data = {
          hName: "a",
          hProperties: {
            href: "#",
            className: [symbol.kind === "tag" ? "journal-hashtag" : "note-mention"],
            [`data-kakdela-${symbol.kind}`]: symbol.value.slice(1),
            ...(symbol.kind === "mention" ? { "data-mention-ordinal": ordinal++ } : {}),
          },
        };
      }
      if ("children" in node)
        node.children.forEach((child, index) => {
          if (child.type === "connectionSymbol" && sourceRanges) {
            const symbol = child as ConnectionSymbolNode;
            const key = `${symbol.kind}:${symbol.position?.start.offset}:${symbol.position?.end.offset}`;
            if (!sourceRanges.has(key)) {
              node.children[index] = { type: "text", value: symbol.value, position: symbol.position } as Text;
              return;
            }
          }
          visit(child as Parent);
        });
    };
    visit(tree);
  };
}
