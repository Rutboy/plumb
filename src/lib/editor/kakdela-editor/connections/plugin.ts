import { editorText } from "@/i18n";
import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import { editorViewCtx, type Editor } from "@milkdown/kit/core";
import type { Mark, Node } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { findHashtags } from "@/lib/hashtags";
import { dateKeySchema } from "@/lib/date";
import { findMentions } from "@/lib/mentions";
import { findWikiLinks, formatWikiLink } from "@/lib/wiki-links";
import { isPlainPrimaryClick } from "@/lib/internal-note-links";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";
import { createTapTracker } from "@/lib/ui/pointer-tap";
import { BlockDuplicateStep } from "../commands/block-duplicate-step";
import { BlockMoveStep } from "../commands/block-move-step";
import { findConnectionQuery, type ConnectionQuery } from "./query";
import type {
  EditorConnectionBinding,
  EditorConnectionKind,
  EditorConnectionsOptions,
  EditorConnectionSuggestion,
} from "./types";

export const connectionIdentityKey = new PluginKey("kakdela-connection-identity");
type Span = { from: number; to: number; mark: Mark };
type Occurrence = { kind: "WIKI" | "MEMBER"; ordinal: number; from: number; to: number; value: string; mark?: Mark };

function markSpans(doc: Node, markName: string): Span[] {
  const spans: Span[] = [];
  doc.descendants((node, from) => {
    if (!node.isText) return;
    const mark = node.marks.find((candidate) => candidate.type.name === markName);
    if (!mark) return;
    const previous = spans.at(-1);
    if (previous?.to === from && previous.mark.eq(mark)) previous.to += node.nodeSize;
    else spans.push({ from, to: from + node.nodeSize, mark });
  });
  return spans;
}

export function occurrences(doc: Node): Occurrence[] {
  const result: Occurrence[] = [];
  let wikiOrdinal = 0;
  for (const span of markSpans(doc, "wiki_link")) {
    for (const link of findWikiLinks(doc.textBetween(span.from, span.to))) {
      result.push({
        kind: "WIKI",
        ordinal: wikiOrdinal++,
        from: span.from + link.from,
        to: span.from + link.to,
        value: link.target,
        mark: span.mark,
      });
    }
  }
  let mentionOrdinal = 0;
  for (const span of markSpans(doc, "member_mention")) {
    for (const mention of findMentions(doc.textBetween(span.from, span.to))) {
      result.push({
        kind: "MEMBER",
        ordinal: mentionOrdinal++,
        from: span.from + mention.from,
        to: span.from + mention.to,
        value: mention.value,
        mark: span.mark,
      });
    }
  }
  return result;
}

export function editorConnectionBindings(state: EditorState): EditorConnectionBinding[] {
  return occurrences(state.doc).flatMap((item) =>
    typeof item.mark?.attrs.targetId === "string"
      ? [{ kind: item.kind, ordinal: item.ordinal, targetId: item.mark.attrs.targetId as string }]
      : [],
  );
}

export function bindWikiTarget(editor: Editor, ordinal: number, target: string, targetId: string): boolean {
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    if (!view.editable) return false;
    const occurrence = occurrences(view.state.doc).find((item) => item.kind === "WIKI" && item.ordinal === ordinal);
    if (!occurrence?.mark || occurrence.value !== target) return false;
    if (occurrence.mark.attrs.targetId !== targetId) {
      view.dispatch(
        view.state.tr
          .removeMark(occurrence.from, occurrence.to, occurrence.mark)
          .addMark(occurrence.from, occurrence.to, occurrence.mark.type.create({ target, targetId }))
          .setMeta(connectionIdentityKey, "bind"),
      );
    }
    return true;
  });
}

function unavailable(options: EditorConnectionsOptions, targetId: string | null) {
  return !!targetId && options.isWikiTargetAvailable?.(targetId) === false;
}

function hydrate(transaction: Transaction, options: EditorConnectionsOptions) {
  const map = new Map(
    options.getBindings!().map((binding) => [`${binding.kind}:${binding.ordinal}`, binding.targetId]),
  );
  for (const item of occurrences(transaction.doc)) {
    const type = transaction.doc.type.schema.marks[item.kind === "WIKI" ? "wiki_link" : "member_mention"]!;
    const targetId = map.get(`${item.kind}:${item.ordinal}`) ?? null;
    if (item.kind === "MEMBER" && !targetId && !item.mark) continue;
    const attrs =
      item.kind === "WIKI"
        ? { target: item.value, targetId, unavailable: unavailable(options, targetId) }
        : { value: item.value, targetId };
    transaction.addMark(item.from, item.to, type.create(attrs));
  }
  return transaction;
}

export function refreshConnectionBindings(editor: Editor, options?: EditorConnectionsOptions, authored = false) {
  if (!options?.getBindings) return;
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(
      hydrate(view.state.tr, options)
        .setMeta(connectionIdentityKey, authored ? "bind" : "hydrate")
        .setMeta("addToHistory", false),
    );
  });
}

export function focusEditorReference(editor: Editor, ordinal: number) {
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const item = occurrences(view.state.doc).find(
      (candidate) => candidate.kind === "WIKI" && candidate.ordinal === ordinal,
    );
    if (!item) return false;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, item.from, item.to)).scrollIntoView(),
    );
    view.focus();
    // The application shell applies its route scroll reset after child effects.
    // Reveal this explicit reference once the new frame has settled, using the
    // same outer scroll contract as caret visibility, without scrolling pages.
    view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
      if (view.isDestroyed || view.state.selection.from !== item.from || view.state.selection.to !== item.to) return;
      const container = view.dom.closest<HTMLElement>("[data-editor-scroll-container]");
      if (!container) return;
      const bounds = container.getBoundingClientRect();
      const coords = view.coordsAtPos(item.from);
      const adjustment = coords.top - bounds.top - container.clientHeight / 2;
      if (Math.abs(adjustment) > 1) container.scrollBy({ top: adjustment, behavior: "auto" });
    });
    return true;
  });
}

function reconcileWikiMarks(
  transaction: Transaction,
  changedRanges: Array<{ from: number; to: number }>,
  options: EditorConnectionsOptions,
) {
  const type = transaction.doc.type.schema.marks.wiki_link!;
  for (const span of markSpans(transaction.doc, "wiki_link")) {
    const links = findWikiLinks(transaction.doc.textBetween(span.from, span.to));
    if (
      links.length === 1 &&
      links[0]!.from === 0 &&
      links[0]!.to === span.to - span.from &&
      links[0]!.target === span.mark.attrs.target &&
      // Undo can restore a mark after the destination has moved or been trashed.
      span.mark.attrs.unavailable === unavailable(options, span.mark.attrs.targetId)
    )
      continue;
    transaction.removeMark(span.from, span.to, type);
    for (const link of links)
      transaction.addMark(
        span.from + link.from,
        span.from + link.to,
        type.create({
          target: link.target,
          targetId: link.target === span.mark.attrs.target ? span.mark.attrs.targetId : null,
          unavailable: link.target === span.mark.attrs.target && unavailable(options, span.mark.attrs.targetId),
        }),
      );
  }
  // Only freshly authored ranges become links. Existing escaped examples stay
  // unmarked even though CommonMark removes their visible backslash on parse.
  transaction.doc.descendants((node, position) => {
    if (!node.isTextblock || node.type.spec.code) return;
    let text = "";
    node.forEach((child) => {
      const excluded =
        !child.isText ||
        child.marks.some((mark) => ["code_inline", "code", "link", "wiki_link"].includes(mark.type.name));
      text += excluded ? " ".repeat(child.nodeSize) : child.text;
    });
    for (const link of findWikiLinks(text)) {
      const from = position + 1 + link.from;
      const to = position + 1 + link.to;
      if (changedRanges.some((range) => range.from < to && range.to > from)) {
        transaction.addMark(from, to, type.create({ target: link.target, targetId: null }));
      }
    }
    return false;
  });
  const mentionType = transaction.doc.type.schema.marks.member_mention!;
  const symbolRanges = [...changedRanges];
  for (const span of markSpans(transaction.doc, "member_mention")) {
    if (transaction.doc.textBetween(span.from, span.to) !== `@${span.mark.attrs.value}`) {
      transaction.removeMark(span.from, span.to, mentionType);
      symbolRanges.push(span);
    }
  }
  const tagType = transaction.doc.type.schema.marks.connection_tag!;
  for (const span of markSpans(transaction.doc, "connection_tag")) {
    if (transaction.doc.textBetween(span.from, span.to) !== `#${span.mark.attrs.value}`) {
      transaction.removeMark(span.from, span.to, tagType);
      symbolRanges.push(span);
    }
  }
  transaction.doc.descendants((node, position) => {
    if (!node.isTextblock || node.type.spec.code) return;
    let text = "";
    node.forEach((child) => {
      const excluded =
        !child.isText ||
        child.marks.some((mark) => ["code_inline", "code", "link", "wiki_link"].includes(mark.type.name));
      // Mask inline nodes without turning a leading wiki link into four
      // spaces of Markdown code indentation before an authored mention.
      text += excluded ? "\ufffc".repeat(child.nodeSize) : child.text;
    });
    const apply = (items: Array<{ from: number; to: number; value: string }>, kind: "tag" | "mention") => {
      const type = kind === "tag" ? tagType : mentionType;
      for (const item of items) {
        const from = position + 1 + item.from;
        const to = position + 1 + item.to;
        if (!symbolRanges.some((range) => range.from < to && range.to > from)) continue;
        const previous = transaction.doc
          .resolve(from)
          .nodeAfter?.marks.find((mark) => mark.type === type && mark.attrs.value === item.value);
        transaction.addMark(
          from,
          to,
          type.create({
            value: item.value,
            ...(kind === "mention" ? { targetId: previous?.attrs.targetId ?? null } : {}),
          }),
        );
      }
    };
    apply(findHashtags(text), "tag");
    apply(findMentions(text), "mention");
    return false;
  });
  return transaction;
}

function activeQuery(view: EditorView): ConnectionQuery | null {
  const selection = view.state.selection;
  if (!view.editable || !selection.empty || !(selection instanceof TextSelection) || view.composing) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  if (
    $from
      .marks()
      .some((mark) =>
        ["code_inline", "inlineCode", "code", "link", "wiki_link", "member_mention", "connection_tag"].includes(
          mark.type.name,
        ),
      )
  )
    return null;
  const query = findConnectionQuery($from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc"));
  return query ? { ...query, from: $from.start() + query.from, to: $from.start() + query.to } : null;
}

export function createConnectionsPlugin(options: EditorConnectionsOptions) {
  let popup: HTMLElement | null = null;
  let query: ConnectionQuery | null = null;
  let suggestions: EditorConnectionSuggestion[] = [];
  let selected = 0;
  let controller: AbortController | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let closedQuery = "";
  let loading = false;
  let failed = false;
  let liveView: EditorView | null = null;
  let lastBindings = "";
  const tapTracker = createTapTracker();
  let tapPointer: number | null = null;
  let suppressCompatibilityClick = false;
  const signature = (value: ConnectionQuery | null) =>
    value ? `${value.kind}:${value.from}:${value.to}:${value.query}` : "";

  const close = () => {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
    controller?.abort();
    controller = null;
    popup?.remove();
    popup = null;
    liveView?.dom.removeAttribute("aria-controls");
    liveView?.dom.removeAttribute("aria-activedescendant");
  };
  const activate = (view: EditorView, kind: EditorConnectionKind, target: string, position: number) => {
    const kindKey = kind === "wiki" ? "WIKI" : "MEMBER";
    const occurrence = occurrences(view.state.doc).find(
      (item) => item.kind === kindKey && item.from <= position && item.to > position,
    );
    const targetId = occurrence?.mark?.attrs.targetId as string | undefined;
    options.onActivate({ kind, target, ordinal: occurrence?.ordinal ?? 0, ...(targetId ? { targetId } : {}) });
  };
  const choose = (view: EditorView, index: number) => {
    const current = activeQuery(view);
    if (!query || signature(current) !== signature(query)) return;
    const suggestion = suggestions[index];
    const value = suggestion?.value ?? query.query.trim();
    if (!value) return;
    const selectedId = query.kind === "wiki" && dateKeySchema.safeParse(value).success ? undefined : suggestion?.id;
    const raw =
      query.kind === "wiki"
        ? formatWikiLink(value)
        : `${query.kind === "tag" ? "#" : "@"}${value.replace(/^[#@]/u, "")}`;
    const transaction = view.state.tr.insertText(raw, query.from, query.to);
    if (query.kind === "wiki")
      transaction.addMark(
        query.from,
        query.from + raw.length,
        view.state.schema.marks.wiki_link!.create({ target: value, targetId: selectedId ?? null }),
      );
    if (query.kind === "mention" && selectedId)
      transaction.addMark(
        query.from,
        query.from + raw.length,
        view.state.schema.marks.member_mention!.create({ value: raw.slice(1), targetId: selectedId }),
      );
    const end = query.from + raw.length;
    transaction.setSelection(TextSelection.create(transaction.doc, end));
    const position = query.from;
    const kind = query.kind;
    if (kind !== "wiki") closedQuery = signature({ kind, query: raw.slice(1), from: position, to: end });
    close();
    query = null;
    view.dispatch(transaction.scrollIntoView());
    const ordinal =
      occurrences(view.state.doc).find(
        (item) => item.from === position && item.kind === (kind === "wiki" ? "WIKI" : "MEMBER"),
      )?.ordinal ?? 0;
    options.onSelect?.({ kind, ordinal, id: selectedId, value });
    if (!suggestion && kind === "wiki") options.onActivate({ kind, target: value, ordinal });
    view.focus();
  };
  const positionPopup = (view: EditorView) => {
    const element = popup;
    if (!element || !query) return;
    let coords: ReturnType<EditorView["coordsAtPos"]>;
    try {
      coords = view.coordsAtPos(query.to);
    } catch {
      return;
    }
    const anchor = {
      getBoundingClientRect: () => ({
        x: coords.left,
        y: coords.top,
        top: coords.top,
        bottom: coords.bottom,
        left: coords.left,
        right: coords.left,
        width: 0,
        height: coords.bottom - coords.top,
      }),
    };
    void computePosition(anchor, element, {
      strategy: "fixed",
      placement: "bottom-start",
      middleware: [offset(6), flip(), shift({ padding: 8 })],
    })
      .then(({ x, y }) => {
        if (element !== popup) return;
        element.style.left = `${x}px`;
        element.style.top = `${y}px`;
      })
      .catch(() => {});
  };
  const render = (view: EditorView) => {
    if (!query || !view.hasFocus()) {
      close();
      return;
    }
    if (!popup) {
      popup = view.dom.ownerDocument.createElement("div");
      popup.className = "kakdela-editor kakdela-connection-popup";
      popup.id = `kakdela-connections-${Math.random().toString(36).slice(2)}`;
      popup.setAttribute("role", "listbox");
      popup.setAttribute(
        "aria-label",
        query.kind === "wiki"
          ? editorText("Связать с заметкой")
          : query.kind === "tag"
            ? editorText("Теги")
            : editorText("Упоминания"),
      );
      view.dom.ownerDocument.body.append(popup);
      view.dom.setAttribute("aria-controls", popup.id);
    }
    popup.replaceChildren();
    if (loading || failed || (suggestions.length === 0 && (query.kind !== "wiki" || !query.query.trim()))) {
      const status = view.dom.ownerDocument.createElement("div");
      status.className = "kakdela-connection-status";
      status.setAttribute("role", "status");
      status.textContent = loading
        ? editorText("Поиск…")
        : failed
          ? editorText("Не удалось загрузить. Продолжайте ввод.")
          : editorText("Нет совпадений");
      popup.append(status);
    } else {
      const missingValue = query.query.trim();
      const rows =
        suggestions.length > 0
          ? suggestions
          : [
              {
                value: missingValue,
                label: dateKeySchema.safeParse(missingValue).success
                  ? `${editorText("Открыть день")} ${missingValue}`
                  : `${editorText("Создать «")}${missingValue}»`,
              },
            ];
      rows.forEach((row, index) => {
        const button = view.dom.ownerDocument.createElement("button");
        button.type = "button";
        button.className = "kakdela-connection-option";
        button.id = `${popup!.id}-${index}`;
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(index === selected));
        button.tabIndex = -1;
        const title = view.dom.ownerDocument.createElement("span");
        title.textContent = row.label;
        button.append(title);
        if (row.context) {
          const context = view.dom.ownerDocument.createElement("small");
          context.textContent = row.context;
          button.append(context);
        }
        button.addEventListener("pointerdown", (event) => {
          if (event.button !== 0 || event.isPrimary === false) return;
          event.preventDefault();
          suppressCompatibilityClick = false;
          if (event.pointerType !== "mouse") {
            tapPointer = event.pointerId;
            tapTracker.start(event);
          } else {
            tapPointer = null;
            tapTracker.cancel();
          }
        });
        button.addEventListener("pointermove", (event) => {
          if (tapPointer === event.pointerId) tapTracker.move(event);
        });
        button.addEventListener("pointerup", (event) => {
          if (tapPointer !== event.pointerId) return;
          tapPointer = null;
          suppressCompatibilityClick = true;
          if (!tapTracker.finish(event)) return;
          // iOS WebKit suppresses its compatibility click after preventing
          // pointerdown to preserve the editor caret. Commit the explicit tap.
          event.preventDefault();
          choose(view, index);
        });
        button.addEventListener("pointercancel", (event) => {
          if (tapPointer !== event.pointerId) return;
          tapPointer = null;
          tapTracker.cancel();
          suppressCompatibilityClick = true;
        });
        button.addEventListener("click", (event) => {
          if (event.detail !== 0 && suppressCompatibilityClick) {
            suppressCompatibilityClick = false;
            return;
          }
          suppressCompatibilityClick = false;
          choose(view, index);
        });
        popup!.append(button);
      });
      view.dom.setAttribute("aria-activedescendant", `${popup.id}-${selected}`);
      const active = popup.querySelector<HTMLElement>('[aria-selected="true"]');
      if (active) {
        if (active.offsetTop < popup.scrollTop) popup.scrollTop = active.offsetTop;
        else if (active.offsetTop + active.offsetHeight > popup.scrollTop + popup.clientHeight)
          popup.scrollTop = active.offsetTop + active.offsetHeight - popup.clientHeight;
      }
    }
    positionPopup(view);
  };
  const updateQuery = (view: EditorView) => {
    const next = activeQuery(view);
    if (signature(next) === signature(query)) return;
    query = next;
    close();
    selected = 0;
    suggestions = [];
    failed = false;
    if (!next || signature(next) === closedQuery || !view.hasFocus()) return;
    loading = true;
    const request = new AbortController();
    controller = request;
    render(view);
    const search = () => {
      searchTimer = null;
      if (request.signal.aborted) return;
      void options
        .search(next.kind, next.query, request.signal)
        .then((results) => {
          if (request.signal.aborted || signature(next) !== signature(query)) return;
          suggestions = results.slice(0, 20);
          loading = false;
          render(view);
        })
        .catch(() => {
          if (request.signal.aborted) return;
          loading = false;
          failed = true;
          render(view);
        });
    };
    if (next.kind === "wiki") searchTimer = setTimeout(search, 250);
    else search();
  };

  return $prose(
    () =>
      new Plugin({
        key: connectionIdentityKey,
        appendTransaction(transactions, _oldState, state) {
          if (transactions.some((transaction) => transaction.getMeta(connectionIdentityKey))) return null;
          if (!transactions.some((transaction) => transaction.docChanged)) return null;
          const ranges: Array<{ from: number; to: number }> = [];
          transactions.forEach((transaction, transactionIndex) =>
            transaction.mapping.maps.forEach((map, stepIndex) => {
              // A structural move or copy already has its original marks.
              // Treating it as typed input promotes escaped literal examples.
              const step = transaction.steps[stepIndex];
              if (step instanceof BlockMoveStep || step instanceof BlockDuplicateStep) return;
              map.forEach((_a, _b, from, to) => {
                const remaining = transaction.mapping.slice(stepIndex + 1);
                let mappedFrom = remaining.map(from, 1);
                let mappedTo = remaining.map(to, -1);
                for (const next of transactions.slice(transactionIndex + 1)) {
                  mappedFrom = next.mapping.map(mappedFrom, 1);
                  mappedTo = next.mapping.map(mappedTo, -1);
                }
                // Empty deletion ranges still intersect the interior of a token.
                // Invalidated semantic spans are re-scanned separately, including
                // deletions at their ends, without promoting adjacent escaped examples.
                ranges.push({ from: mappedFrom, to: mappedTo });
              });
            }),
          );
          const external = transactions.some((transaction) => transaction.getMeta(externalMarkdownPatchMeta));
          const transaction = reconcileWikiMarks(state.tr, external ? [] : ranges, options);
          if (external && options.getBindings) hydrate(transaction, options);
          return transaction.docChanged
            ? transaction.setMeta(connectionIdentityKey, "reconcile").setMeta("addToHistory", false)
            : null;
        },
        props: {
          handleKeyDown(view, event) {
            if (!popup || !query || view.composing) return false;
            if (event.key === "Escape") {
              closedQuery = signature(query);
              close();
              return true;
            }
            const count =
              suggestions.length || (query.kind === "wiki" && query.query.trim() && !loading && !failed ? 1 : 0);
            if (!count) return false;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              selected = (selected + (event.key === "ArrowDown" ? 1 : count - 1)) % count;
              render(view);
              return true;
            }
            if (event.key === "Enter") {
              choose(view, selected);
              return true;
            }
            return false;
          },
          handleDOMEvents: {
            keydown(view, event) {
              if (
                event.key !== "Enter" ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                event.shiftKey ||
                !(event.target instanceof HTMLElement)
              )
                return false;
              const target = event.target.closest<HTMLElement>(
                '[role="link"][data-kakdela-wiki], [role="link"][data-kakdela-mention], [role="link"][data-kakdela-tag]',
              );
              if (!target || target !== view.dom.ownerDocument.activeElement || !view.dom.contains(target))
                return false;
              const wiki = target.getAttribute("data-kakdela-wiki");
              const mention = target.getAttribute("data-kakdela-mention");
              const tag = target.getAttribute("data-kakdela-tag");
              event.preventDefault();
              activate(
                view,
                wiki !== null ? "wiki" : mention !== null ? "mention" : "tag",
                wiki ?? mention ?? tag ?? "",
                view.posAtDOM(target, 0),
              );
              return true;
            },
            click(view, event) {
              if (!(event instanceof MouseEvent) || !isPlainPrimaryClick(event) || !(event.target instanceof Element))
                return false;
              const target = event.target.closest<HTMLElement>(
                "[data-kakdela-wiki], [data-kakdela-mention], [data-kakdela-tag]",
              );
              if (!target || !view.dom.contains(target)) return false;
              const wiki = target.getAttribute("data-kakdela-wiki");
              const mention = target.getAttribute("data-kakdela-mention");
              const tag = target.getAttribute("data-kakdela-tag");
              event.preventDefault();
              activate(
                view,
                wiki !== null ? "wiki" : mention !== null ? "mention" : "tag",
                wiki ?? mention ?? tag ?? "",
                view.posAtDOM(target, 0),
              );
              return true;
            },
            focus(view) {
              query = null;
              updateQuery(view);
              return false;
            },
            blur() {
              close();
              return false;
            },
          },
        },
        view(view) {
          liveView = view;
          const window = view.dom.ownerDocument.defaultView;
          const reposition = () => positionPopup(view);
          window?.addEventListener("resize", reposition);
          window?.addEventListener("scroll", reposition, true);
          window?.visualViewport?.addEventListener("resize", reposition);
          if (options.getBindings)
            queueMicrotask(() => {
              if (liveView !== view) return;
              view.dispatch(
                hydrate(view.state.tr, options)
                  .setMeta(connectionIdentityKey, "hydrate")
                  .setMeta("addToHistory", false),
              );
            });
          return {
            update() {
              const bindings = editorConnectionBindings(view.state);
              const serialized = JSON.stringify(bindings);
              if (serialized !== lastBindings) {
                lastBindings = serialized;
                options.onBindingsChange?.(bindings);
              }
              updateQuery(view);
            },
            destroy() {
              close();
              query = null;
              liveView = null;
              window?.removeEventListener("resize", reposition);
              window?.removeEventListener("scroll", reposition, true);
              window?.visualViewport?.removeEventListener("resize", reposition);
            },
          };
        },
      }),
  );
}
