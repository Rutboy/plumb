import { Plugin, PluginKey, type Transaction } from "@milkdown/kit/prose/state";
import { isHistoryTransaction } from "@milkdown/kit/prose/history";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import type { DateKey } from "@/lib/date";
import { findDateMentions, normalizeDayHref } from "@/lib/date-links";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";
import { isPlainPrimaryClick, resolveInternalNoteLink } from "@/lib/internal-note-links";
import type { RegularNoteId } from "@/lib/regular-note";
import { BlockDuplicateStep } from "./kakdela-editor/commands/block-duplicate-step";

type ChangedRange = { from: number; to: number };

function insertedRangesInFinalDocument(transactions: readonly Transaction[]): ChangedRange[] {
  const ranges: ChangedRange[] = [];
  transactions.forEach((transaction, transactionIndex) => {
    transaction.mapping.maps.forEach((stepMap, stepIndex) => {
      if (transaction.steps[stepIndex] instanceof BlockDuplicateStep) return;
      stepMap.forEach((_oldFrom, _oldTo, newFrom, newTo) => {
        if (newTo <= newFrom) return;
        let from = newFrom;
        let to = newTo;
        for (let index = stepIndex + 1; index < transaction.mapping.maps.length; index += 1) {
          from = transaction.mapping.maps[index]!.map(from, -1);
          to = transaction.mapping.maps[index]!.map(to, 1);
        }
        for (let index = transactionIndex + 1; index < transactions.length; index += 1) {
          from = transactions[index]!.mapping.map(from, -1);
          to = transactions[index]!.mapping.map(to, 1);
        }
        if (to > from) ranges.push({ from, to });
      });
    });
  });
  return ranges;
}

function isCompletionBoundary(text: string) {
  return /[\s.,!?;:()[\]{}—–-]/u.test(text);
}

function mentionTouchesInput(
  from: number,
  to: number,
  changedRanges: readonly ChangedRange[],
  allowCompletionBoundary: boolean,
) {
  return changedRanges.some(
    (range) => (from >= range.from && to <= range.to) || (allowCompletionBoundary && to === range.from),
  );
}

function addDateLinksInTextblock(
  transaction: Transaction,
  position: number,
  referenceDate: DateKey,
  changedRanges?: readonly ChangedRange[],
  requireCompletionBoundary = true,
  routePrefix = "",
) {
  const resolved = transaction.doc.resolve(Math.max(0, Math.min(position, transaction.doc.content.size)));
  let depth = resolved.depth;
  while (depth > 0 && !resolved.node(depth).isTextblock) depth -= 1;
  const block = resolved.node(depth);
  if (!block.isTextblock || block.type.spec.code) return transaction;

  const contentStart = resolved.start(depth);
  const link = transaction.doc.type.schema.marks.link;
  block.descendants((node, relativePosition, parent) => {
    if (!node.isText || !node.text || parent?.type.spec.code) return;
    if (
      node.marks.some(
        (mark) =>
          mark.type.name === "link" ||
          mark.type.name === "wiki_link" ||
          mark.type.name === "code_inline" ||
          mark.type.name === "code",
      )
    )
      return;
    for (const mention of findDateMentions(node.text, referenceDate)) {
      // A title being written inside [[...]] belongs to wiki autocomplete.
      // Completed wiki ranges have their own mark; incomplete ones stay text.
      if (node.text.lastIndexOf("[[", mention.from) > node.text.lastIndexOf("]]", mention.from)) continue;
      const absoluteFrom = contentStart + relativePosition + mention.from;
      const absoluteTo = contentStart + relativePosition + mention.to;
      if (
        changedRanges &&
        (!mentionTouchesInput(absoluteFrom, absoluteTo, changedRanges, requireCompletionBoundary) ||
          (requireCompletionBoundary &&
            (mention.to >= node.text.length || !isCompletionBoundary(node.text.slice(mention.to, mention.to + 1)))))
      )
        continue;
      transaction.addMark(absoluteFrom, absoluteTo, link.create({ href: `${routePrefix}${mention.href}` }));
    }
  });
  return transaction;
}

export function pasteDateLinkOrMention(
  view: EditorView,
  event: ClipboardEvent,
  referenceDate: DateKey,
  autoDateLinks: boolean,
  routePrefix = "",
) {
  const plainText = event.clipboardData?.getData("text/plain") ?? "";
  if (!plainText || plainText !== plainText.trim() || plainText.includes("\n")) return false;

  const dayLink = normalizeDayHref(plainText, view.dom.ownerDocument.defaultView?.location.origin);
  if (dayLink) {
    const link = view.state.schema.marks.link;
    const insertionFrom = view.state.selection.from;
    const transaction = view.state.tr.replaceSelectionWith(view.state.schema.text(dayLink.date));
    if (dayLink.date !== referenceDate) {
      transaction.addMark(
        insertionFrom,
        insertionFrom + dayLink.date.length,
        link.create({ href: `${routePrefix}${dayLink.href}` }),
      );
    }
    view.dispatch(transaction.scrollIntoView());
    return true;
  }

  if (!autoDateLinks || findDateMentions(plainText, referenceDate).length === 0) return false;
  const insertionPosition = view.state.selection.from;
  const transaction = view.state.tr.insertText(plainText);
  addDateLinksInTextblock(
    transaction,
    insertionPosition + plainText.length,
    referenceDate,
    [{ from: insertionPosition, to: insertionPosition + plainText.length }],
    false,
    routePrefix,
  );
  if (!transaction.docChanged) return false;
  view.dispatch(transaction.scrollIntoView());
  return true;
}

type PendingRegularLink = {
  from: number;
  to: number;
  href: string;
  pastedText: string;
};

type InternalLinkPluginMeta =
  { type: "add"; token: string; pending: PendingRegularLink } | { type: "remove"; token: string };

function mappedPendingLinks(transaction: Transaction, pendingLinks: ReadonlyMap<string, PendingRegularLink>) {
  const mapped = new Map<string, PendingRegularLink>();
  for (const [token, pending] of pendingLinks) {
    const from = transaction.mapping.map(pending.from, 1);
    const to = transaction.mapping.map(pending.to, -1);
    if (to > from) mapped.set(token, { ...pending, from, to });
  }
  return mapped;
}

function pendingLinkIsUnchanged(view: EditorView, pending: PendingRegularLink) {
  if (view.state.doc.textBetween(pending.from, pending.to) !== pending.pastedText) return false;
  let valid = true;
  view.state.doc.nodesBetween(pending.from, pending.to, (node) => {
    if (!node.isText) return;
    const mark = node.marks.find((candidate) => candidate.type.name === "link");
    if (mark?.attrs.href !== pending.href) valid = false;
  });
  return valid;
}

function insertLinkedText(view: EditorView, text: string, href: string, meta?: [PluginKey, InternalLinkPluginMeta]) {
  const link = view.state.schema.marks.link;
  const from = view.state.selection.from;
  const transaction = view.state.tr.replaceSelectionWith(view.state.schema.text(text));
  transaction.addMark(from, from + text.length, link.create({ href }));
  if (meta) transaction.setMeta(meta[0], meta[1]);
  view.dispatch(transaction.scrollIntoView());
  return { from, to: from + text.length };
}

export type InternalNoteLinkPluginOptions = {
  referenceDate?: DateKey;
  workspace?: string;
  autoDateLinks: { current: boolean };
  navigate(href: string): void;
  resolveRegularNoteTitle(id: RegularNoteId, signal: AbortSignal): Promise<string | null>;
  routePrefix?: string | (() => string);
};

export function createInternalNoteLinkSupport({
  referenceDate,
  workspace,
  autoDateLinks,
  navigate,
  resolveRegularNoteTitle,
  routePrefix = "",
}: InternalNoteLinkPluginOptions) {
  const pluginKey = new PluginKey<ReadonlyMap<string, PendingRegularLink>>("internal-note-links");
  const pendingRequests = new Map<string, AbortController>();
  const currentRoutePrefix = () => (typeof routePrefix === "function" ? routePrefix() : routePrefix);
  let nextPendingToken = 0;

  const removePending = (view: EditorView, token: string) => {
    if (!pendingRequests.delete(token)) return;
    if (pluginKey.getState(view.state)?.has(token)) {
      view.dispatch(view.state.tr.setMeta(pluginKey, { type: "remove", token } satisfies InternalLinkPluginMeta));
    }
  };

  const handlePaste = (view: EditorView, event: ClipboardEvent) => {
    // Let ProseMirror retain formatting and literal code from the clipboard.
    const { state } = view;
    const { $from, $to } = state.selection;
    if (
      !view.editable ||
      event.clipboardData?.getData("text/html") ||
      $from.parent.type.spec.code ||
      $to.parent.type.spec.code ||
      (state.storedMarks ?? $from.marks()).some((mark) => mark.type.spec.code)
    )
      return false;
    const plainText = event.clipboardData?.getData("text/plain") ?? "";
    if (!plainText || plainText !== plainText.trim() || /[\r\n]/.test(plainText)) return false;

    const origin = view.dom.ownerDocument.defaultView?.location.origin;
    const internalLink = resolveInternalNoteLink(plainText, origin);
    if (internalLink?.kind === "journal") {
      if (
        internalLink.date === referenceDate &&
        (!workspace || !internalLink.workspace || internalLink.workspace === workspace)
      ) {
        view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.text(internalLink.label)).scrollIntoView());
        return true;
      }
      insertLinkedText(
        view,
        internalLink.label,
        internalLink.href.startsWith("/spaces/") ? internalLink.href : `${currentRoutePrefix()}${internalLink.href}`,
      );
      return true;
    }

    if (internalLink?.kind === "note") {
      if (workspace && internalLink.workspace && internalLink.workspace !== workspace) {
        insertLinkedText(view, plainText, internalLink.href);
        return true;
      }
      const token = String(++nextPendingToken);
      const from = view.state.selection.from;
      const pending: PendingRegularLink = {
        from,
        to: from + plainText.length,
        href: internalLink.href,
        pastedText: plainText,
      };
      insertLinkedText(view, plainText, internalLink.href, [pluginKey, { type: "add", token, pending }]);

      const controller = new AbortController();
      pendingRequests.set(token, controller);
      void resolveRegularNoteTitle(internalLink.id, controller.signal)
        .then((title) => {
          if (!title || controller.signal.aborted) return;
          const current = pluginKey.getState(view.state)?.get(token);
          if (!current || !pendingLinkIsUnchanged(view, current)) return;
          const link = view.state.schema.marks.link;
          const transaction = view.state.tr.replaceWith(current.from, current.to, view.state.schema.text(title));
          transaction.addMark(current.from, current.from + title.length, link.create({ href: current.href }));
          view.dispatch(
            transaction.setMeta(pluginKey, { type: "remove", token } satisfies InternalLinkPluginMeta).scrollIntoView(),
          );
        })
        .catch(() => undefined)
        .finally(() => removePending(view, token));
      return true;
    }

    if (!referenceDate || !autoDateLinks.current || findDateMentions(plainText, referenceDate).length === 0) {
      return false;
    }
    const insertionPosition = view.state.selection.from;
    const transaction = view.state.tr.insertText(plainText);
    addDateLinksInTextblock(
      transaction,
      insertionPosition + plainText.length,
      referenceDate,
      [{ from: insertionPosition, to: insertionPosition + plainText.length }],
      false,
      currentRoutePrefix(),
    );
    if (!transaction.docChanged) return false;
    view.dispatch(transaction.scrollIntoView());
    return true;
  };

  const extension = $prose(
    () =>
      new Plugin<ReadonlyMap<string, PendingRegularLink>>({
        key: pluginKey,
        state: {
          init: () => new Map(),
          apply(transaction, previous) {
            const next = mappedPendingLinks(transaction, previous);
            const meta = transaction.getMeta(pluginKey) as InternalLinkPluginMeta | undefined;
            if (meta?.type === "add") next.set(meta.token, meta.pending);
            if (meta?.type === "remove") next.delete(meta.token);
            return next;
          },
        },
        view: () => ({
          destroy() {
            pendingRequests.forEach((controller) => controller.abort());
            pendingRequests.clear();
          },
        }),
        appendTransaction(transactions, _oldState, newState) {
          if (
            !referenceDate ||
            !autoDateLinks.current ||
            transactions.some((transaction) => transaction.getMeta(pluginKey))
          )
            return null;
          if (transactions.some((transaction) => transaction.getMeta(externalMarkdownPatchMeta))) return null;
          if (transactions.some(isHistoryTransaction)) return null;
          if (!transactions.some((transaction) => transaction.docChanged)) return null;
          const changedRanges = insertedRangesInFinalDocument(transactions);
          if (changedRanges.length === 0) return null;
          const transaction = newState.tr;
          addDateLinksInTextblock(
            transaction,
            newState.selection.head,
            referenceDate,
            changedRanges,
            true,
            currentRoutePrefix(),
          );
          return transaction.docChanged ? transaction.setMeta(pluginKey, true) : null;
        },
        props: {
          handlePaste,
          handleDOMEvents: {
            click(view, event) {
              if (!(event instanceof MouseEvent) || !isPlainPrimaryClick(event)) return false;
              if (!(event.target instanceof Element)) return false;
              const anchor = event.target.closest("a[href]");
              if (!anchor || !view.dom.contains(anchor)) return false;
              const internalLink = resolveInternalNoteLink(
                anchor.getAttribute("href") ?? "",
                view.dom.ownerDocument.defaultView?.location.origin,
              );
              if (!internalLink) return false;
              event.preventDefault();
              navigate(
                internalLink.kind === "journal"
                  ? internalLink.href.startsWith("/spaces/")
                    ? internalLink.href
                    : `${currentRoutePrefix()}/day/${internalLink.date}`
                  : internalLink.href,
              );
              return true;
            },
          },
        },
      }),
  );
  return { extension, handlePaste };
}

export function createInternalNoteLinkPlugin(options: InternalNoteLinkPluginOptions) {
  return createInternalNoteLinkSupport(options).extension;
}

export function createDateLinkPlugin({
  referenceDate,
  autoDateLinks,
  navigate,
}: {
  referenceDate: DateKey;
  autoDateLinks: { current: boolean };
  navigate(href: string): void;
}) {
  return createInternalNoteLinkPlugin({
    referenceDate,
    autoDateLinks,
    navigate,
    resolveRegularNoteTitle: async () => null,
  });
}
