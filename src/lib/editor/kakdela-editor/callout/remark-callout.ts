import type {
  BlockContent,
  Blockquote,
  Paragraph,
  Parent,
  Text,
} from "mdast";
import type { Processor } from "unified";

export interface CalloutNode extends Parent {
  type: "callout";
  calloutType: string;
  children: BlockContent[];
  data?: {
    hName: "aside";
    hProperties: {
      className: string[];
      "data-callout-type": string;
    };
  };
}

declare module "mdast" {
  interface BlockContentMap {
    callout: CalloutNode;
  }

  interface RootContentMap {
    callout: CalloutNode;
  }
}

type MarkdownTracker = {
  current(): { lineShift: number };
  move(value: string): string;
  shift(value: number): void;
};

type MarkdownState = {
  containerFlow(
    node: CalloutNode,
    info: { lineShift: number },
  ): string;
  createTracker(info: { lineShift: number }): MarkdownTracker;
  enter(construct: string): () => undefined;
  indentLines(
    value: string,
    map: (line: string, index: number, blank: boolean) => string,
  ): string;
};

type MarkdownHandler = (
  node: CalloutNode,
  parent: Parent | undefined,
  state: MarkdownState,
  info: { lineShift: number },
) => string;

type CalloutProcessorData = {
  toMarkdownExtensions?: unknown[];
};

type TreeNode = {
  type: string;
  children?: TreeNode[];
};

const calloutTypePattern = /^[A-Za-z][A-Za-z0-9_-]*$/;
const calloutMarkerPattern = /^\[!([A-Za-z][A-Za-z0-9_-]*)\][\t ]*(?:\r?\n|$)/;

export function normalizeCalloutType(value: unknown): string {
  return typeof value === "string" && calloutTypePattern.test(value)
    ? value
    : "note";
}

function readCalloutMarker(node: Blockquote) {
  const firstBlock = node.children[0];
  if (firstBlock?.type !== "paragraph") return null;
  const firstInline = firstBlock.children[0];
  if (firstInline?.type !== "text") return null;
  const match = calloutMarkerPattern.exec(firstInline.value);
  if (!match) return null;
  return {
    markerLength: match[0].length,
    paragraph: firstBlock,
    text: firstInline,
    type: match[1]!,
  };
}

function contentWithoutMarker(
  node: Blockquote,
  marker: ReturnType<typeof readCalloutMarker> & {},
): BlockContent[] {
  const paragraph = marker.paragraph as Paragraph;
  const text = marker.text as Text;
  text.value = text.value.slice(marker.markerLength);
  if (text.value === "") paragraph.children.shift();
  if (paragraph.children[0]?.type === "break") paragraph.children.shift();

  const children = node.children as BlockContent[];
  if (paragraph.children.length === 0) children.shift();
  if (children.length === 0) {
    children.push({ type: "paragraph", children: [] });
  }
  return children;
}

function transformCallouts(parent: TreeNode) {
  if (!parent.children) return;

  for (let index = 0; index < parent.children.length; index += 1) {
    const child = parent.children[index]!;
    if (child.type === "blockquote") {
      const blockquote = child as unknown as Blockquote;
      const marker = readCalloutMarker(blockquote);
      if (marker) {
        const type = normalizeCalloutType(marker.type);
        const callout: CalloutNode = {
          type: "callout",
          calloutType: type,
          children: contentWithoutMarker(blockquote, marker),
          data: {
            hName: "aside",
            hProperties: {
              className: ["kakdela-callout"],
              "data-callout-type": type,
            },
          },
        };
        parent.children[index] = callout as unknown as TreeNode;
        transformCallouts(callout as unknown as TreeNode);
        continue;
      }
    }
    transformCallouts(child);
  }
}

const calloutToMarkdownHandler: MarkdownHandler = (node, _parent, state, info) => {
  const exit = state.enter("blockquote");
  const tracker = state.createTracker(info);
  tracker.move("> ");
  tracker.shift(2);
  const marker = tracker.move(`[!${normalizeCalloutType(node.calloutType)}]\n`);
  const content = state.containerFlow(node, tracker.current());
  const value = state.indentLines(`${marker}${content}`, (line, _index, blank) => (
    `>${blank ? "" : " "}${line}`
  ));
  exit();
  return value;
};

function calloutToMarkdown() {
  return {
    handlers: { callout: calloutToMarkdownHandler },
  };
}

/**
 * Promotes Obsidian-style blockquotes to a shared structural MDAST node and
 * serializes that node back to portable `> [!type]` Markdown.
 */
export function remarkCallout(this: Processor) {
  const data = this.data() as CalloutProcessorData;
  const toMarkdownExtensions = data.toMarkdownExtensions
    ?? (data.toMarkdownExtensions = []);
  toMarkdownExtensions.push(calloutToMarkdown());

  return (tree: TreeNode) => {
    transformCallouts(tree);
  };
}
