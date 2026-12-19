import type { Parent, PhrasingContent } from "mdast";
import type { Processor } from "unified";

export interface MarkerNode extends Parent {
  type: "marker";
  children: PhrasingContent[];
  data?: {
    hName: "mark";
  };
}

declare module "mdast" {
  interface PhrasingContentMap {
    marker: MarkerNode;
  }

  interface RootContentMap {
    marker: MarkerNode;
  }
}

type Code = number | null;

type Point = {
  line: number;
  column: number;
  offset: number;
  _index: number;
  _bufferIndex: number;
};

type Token = {
  type: string;
  start: Point;
  end: Point;
  _open?: boolean;
  _close?: boolean;
};

type Event = ["enter" | "exit", Token, TokenizeContext];
type State = (code: Code) => State | undefined;
type Resolver = (events: Event[], context: TokenizeContext) => Event[];

type Construct = {
  name?: string;
  tokenize: Tokenizer;
  resolveAll?: Resolver;
};

type Effects = {
  enter(type: string): Token;
  exit(type: string): Token;
  consume(code: Code): void;
};

type TokenizeContext = {
  previous: Code;
  events: Event[];
  parser: {
    constructs: {
      insideSpan: {
        null: Array<Pick<Construct, "resolveAll">>;
      };
    };
  };
};

type Tokenizer = (
  this: TokenizeContext,
  effects: Effects,
  ok: State,
  nok: State,
) => State;

type CompileContext = {
  enter(node: MarkerNode, token: Token): void;
  exit(token: Token): void;
};

type MarkdownTracker = {
  current(): { lineShift: number };
  move(value: string): string;
};

type MarkdownState = {
  containerPhrasing(
    node: MarkerNode,
    info: { before: string; after: string; lineShift: number },
  ): string;
  createTracker(info: { lineShift: number }): MarkdownTracker;
  enter(construct: string): () => undefined;
};

type MarkdownHandler = {
  (
    node: MarkerNode,
    parent: Parent | undefined,
    state: MarkdownState,
    info: { lineShift: number },
  ): string;
  peek?: () => string;
};

type MarkerProcessorData = {
  micromarkExtensions?: unknown[];
  fromMarkdownExtensions?: unknown[];
  toMarkdownExtensions?: unknown[];
};

const equalsCode = 61;

// The delimiter resolver follows the proven attention-token pattern from
// micromark-extension-gfm-strikethrough 2.1.0, adapted from `~` to exact `==`.
// See LICENSE.micromark-extension-gfm-strikethrough in this directory.

/** Match CommonMark attention rules without another runtime dependency. */
function classifyCharacter(code: Code): 1 | 2 | undefined {
  if (code === null || code < 0) return 1;
  const character = String.fromCodePoint(code);
  if (/\s/u.test(character)) return 1;
  if (/[\p{P}\p{S}]/u.test(character)) return 2;
  return undefined;
}

function resolveConstructs(
  constructs: Array<Pick<Construct, "resolveAll">>,
  events: Event[],
  context: TokenizeContext,
) {
  const called: Resolver[] = [];
  for (const construct of constructs) {
    const resolve = construct.resolveAll;
    if (resolve && !called.includes(resolve)) {
      events = resolve(events, context);
      called.push(resolve);
    }
  }
  return events;
}

function replaceEvents(
  events: Event[],
  start: number,
  deleteCount: number,
  replacement: Event[],
) {
  events.splice(start, deleteCount);
  for (let index = 0; index < replacement.length; index += 10_000) {
    events.splice(start + index, 0, ...replacement.slice(index, index + 10_000));
  }
}

function markerSyntax() {
  const tokenizer: Construct = {
    name: "marker",
    tokenize: tokenizeMarker,
    resolveAll: resolveAllMarker,
  };

  return {
    text: { [equalsCode]: tokenizer },
    insideSpan: { null: [tokenizer] },
    attentionMarkers: { null: [equalsCode] },
  };

  function resolveAllMarker(events: Event[], context: TokenizeContext) {
    let index = -1;

    while (++index < events.length) {
      const closing = events[index];
      if (
        closing?.[0] !== "enter"
        || closing[1].type !== "markerSequenceTemporary"
        || !closing[1]._close
      ) continue;

      let open = index;
      while (open--) {
        const opening = events[open];
        if (
          opening?.[0] !== "exit"
          || opening[1].type !== "markerSequenceTemporary"
          || !opening[1]._open
        ) continue;

        opening[1].type = "markerSequence";
        closing[1].type = "markerSequence";

        const marker: Token = {
          type: "marker",
          start: { ...opening[1].start },
          end: { ...closing[1].end },
        };
        const markerText: Token = {
          type: "markerText",
          start: { ...opening[1].end },
          end: { ...closing[1].start },
        };
        const replacement: Event[] = [
          ["enter", marker, context],
          ["enter", opening[1], context],
          ["exit", opening[1], context],
          ["enter", markerText, context],
          ...resolveConstructs(
            context.parser.constructs.insideSpan.null,
            events.slice(open + 1, index),
            context,
          ),
          ["exit", markerText, context],
          ["enter", closing[1], context],
          ["exit", closing[1], context],
          ["exit", marker, context],
        ];

        replaceEvents(events, open - 1, index - open + 3, replacement);
        index = open + replacement.length - 2;
        break;
      }
    }

    for (const event of events) {
      if (event[1].type === "markerSequenceTemporary") {
        event[1].type = "data";
      }
    }
    return events;
  }

  function tokenizeMarker(
    this: TokenizeContext,
    effects: Effects,
    ok: State,
    nok: State,
  ) {
    const previous = this.previous;
    const lastEvent = this.events.at(-1);
    let size = 0;

    return start;

    function start(code: Code) {
      if (
        previous === equalsCode
        && lastEvent?.[1].type !== "characterEscape"
      ) return nok(code);

      effects.enter("markerSequenceTemporary");
      return more(code);
    }

    function more(code: Code): State | undefined {
      const before = classifyCharacter(previous);
      if (code === equalsCode) {
        if (size > 1) return nok(code);
        effects.consume(code);
        size += 1;
        return more;
      }
      if (size !== 2) return nok(code);

      const token = effects.exit("markerSequenceTemporary");
      const after = classifyCharacter(code);
      token._open = !after || (after === 2 && Boolean(before));
      token._close = !before || (before === 2 && Boolean(after));
      return ok(code);
    }
  }
}

function markerFromMarkdown() {
  return {
    canContainEols: ["marker"],
    enter: {
      marker(this: CompileContext, token: Token) {
        this.enter({
          type: "marker",
          children: [],
          data: { hName: "mark" },
        }, token);
      },
    },
    exit: {
      marker(this: CompileContext, token: Token) {
        this.exit(token);
      },
    },
  };
}

const markerToMarkdownHandler: MarkdownHandler = (node, _parent, state, info) => {
  const tracker = state.createTracker(info);
  const exit = state.enter("marker");
  let value = tracker.move("==");
  value += state.containerPhrasing(node, {
    ...tracker.current(),
    before: value,
    after: "=",
  });
  value += tracker.move("==");
  exit();
  return value;
};
markerToMarkdownHandler.peek = () => "=";

function markerToMarkdown() {
  return {
    unsafe: [{
      character: "=",
      after: "=",
      inConstruct: "phrasing",
    }],
    handlers: { marker: markerToMarkdownHandler },
  };
}

/**
 * Adds portable `==text==` marker syntax to remark without raw HTML.
 * The same plugin is shared by KakDela Editor and read-only note rendering.
 */
export function remarkMarker(this: Processor) {
  const data = this.data() as MarkerProcessorData;
  const micromarkExtensions = data.micromarkExtensions
    ?? (data.micromarkExtensions = []);
  const fromMarkdownExtensions = data.fromMarkdownExtensions
    ?? (data.fromMarkdownExtensions = []);
  const toMarkdownExtensions = data.toMarkdownExtensions
    ?? (data.toMarkdownExtensions = []);

  micromarkExtensions.push(markerSyntax());
  fromMarkdownExtensions.push(markerFromMarkdown());
  toMarkdownExtensions.push(markerToMarkdown());
}
