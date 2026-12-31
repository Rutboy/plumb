import { $nodeSchema, $prose, $remark, $view } from "@milkdown/kit/utils";
import { Plugin, type Transaction } from "@milkdown/kit/prose/state";
import { closeHistory } from "@milkdown/kit/prose/history";
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";
import { createRoot } from "react-dom/client";
import { parseManagedAudioHref } from "@/lib/audio/markdown";
import { kakDelaFeatureConfig } from "../../core/slice";
import { KakDelaFeature } from "../index";
import type { DefineFeature } from "../shared";
import { AudioBlock } from "./component";
import { remarkAudio } from "./markdown";
import type { AudioBlockSession, AudioFeatureConfig } from "./types";
import { audioOccurrenceTitle } from "@/lib/audio/summary-markdown";

type AudioEntry = {
  view: EditorView;
  node: ProseMirrorNode;
  session: AudioBlockSession;
  getPos(): number | undefined;
  refreshEditable(): void;
};
const sessionsByView = new WeakMap<EditorView, ReadonlySet<AudioEntry>>();

export function hasAudioDraftInRange(view: EditorView, from: number, to: number) {
  for (const { session, getPos } of sessionsByView.get(view) ?? []) {
    const position = getPos();
    if (position === undefined || position < from || position >= to) continue;
    const { phase, error } = session.getSnapshot();
    if (error || (phase !== "ready" && phase !== "empty")) return true;
  }
  return false;
}

export function dropIntoAudioBlock(
  view: EditorView,
  position: number,
  ticket: string,
  admit?: (session: AudioBlockSession) => boolean,
) {
  const node = view.state.doc.nodeAt(position);
  if (!view.editable || view.composing || node?.type.name !== "audio-block" || node.attrs.src) return;
  for (const entry of sessionsByView.get(view) ?? []) {
    if (entry.node === node && entry.getPos() === position) {
      if (!admit || admit(entry.session)) void entry.session.drop(ticket);
      return;
    }
  }
}

export const audioRemarkPlugin = $remark("kakdelaAudio", () => remarkAudio);
export const audioSchema = $nodeSchema("audio-block", () => ({
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  attrs: {
    src: { default: "", validate: "string" },
    label: { default: "Аудиозапись", validate: "string" },
    occurrenceId: { default: "", validate: "string" },
  },
  parseDOM: [
    {
      tag: "div[data-kakdela-audio]",
      getAttrs: (dom) => {
        const ref = parseManagedAudioHref(dom.getAttribute("data-kakdela-audio") ?? "");
        return ref
          ? {
              src: ref.href,
              label: dom.textContent || "Аудиозапись",
              occurrenceId: dom.getAttribute("data-audio-occurrence") || "",
            }
          : false;
      },
    },
  ],
  toDOM: (node) => [
    "div",
    { "data-kakdela-audio": node.attrs.src, "data-audio-occurrence": node.attrs.occurrenceId },
    ["a", { href: node.attrs.src }, node.attrs.label],
  ],
  parseMarkdown: {
    match: (node) => node.type === "kakdelaAudio",
    runner: (state, node, type) => {
      state.addNode(type, { src: node.src, label: node.label, occurrenceId: node.occurrenceId });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "audio-block",
    runner: (state, node) => {
      // An empty picker exists only in the editor.
      if (!parseManagedAudioHref(node.attrs.src)) return;
      state
        .openNode("paragraph")
        .openNode("link", undefined, {
          url: node.attrs.src,
          title: node.attrs.occurrenceId ? audioOccurrenceTitle(node.attrs.occurrenceId) : null,
        })
        .addNode("text", undefined, node.attrs.label || "Аудиозапись")
        .closeNode()
        .closeNode();
    },
  },
}));

/** Resolve identity against today's document, never a job-start document offset. */
export function currentAudioPosition(view: EditorView, assetId: string, getPos: () => number | undefined) {
  const preferred = getPos();
  if (preferred === undefined) return null;
  let position: number | null = null;
  view.state.doc.descendants((node, pos) => {
    if (
      pos === preferred &&
      node.type.name === "audio-block" &&
      parseManagedAudioHref(node.attrs.src)?.assetId === assetId
    )
      position = pos;
  });
  return position;
}

export const audio: DefineFeature<AudioFeatureConfig> = (editor, config) => {
  if (!config) return;
  const sessions = new Set<AudioEntry>();
  const approvals = new WeakMap<Transaction, Set<AudioEntry>>();
  const protectDraft = $prose(
    () =>
      new Plugin({
        appendTransaction(transactions, old, state) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const previous = new Map<string, ProseMirrorNode[]>();
          old.doc.descendants((node) => {
            if (node.type.name !== "audio-block" || !node.attrs.occurrenceId) return;
            const nodes = previous.get(node.attrs.occurrenceId) ?? [];
            nodes.push(node);
            previous.set(node.attrs.occurrenceId, nodes);
          });
          const groups = new Map<string, Array<{ node: ProseMirrorNode; pos: number }>>();
          const tr = state.tr;
          state.doc.descendants((node, pos) => {
            if (node.type.name !== "audio-block" || !node.attrs.src) return;
            const id = node.attrs.occurrenceId as string;
            if (!id) return;
            const nodes = groups.get(id) ?? [];
            nodes.push({ node, pos });
            groups.set(id, nodes);
          });
          for (const [id, nodes] of groups) {
            if (nodes.length < 2) continue;
            const oldNodes = previous.get(id);
            const retained = oldNodes?.length === 1 ? nodes.filter((entry) => entry.node === oldNodes[0]) : [];
            // A copy inserted BEFORE its source must not take over the source job.
            // If object identity cannot resolve that ambiguity, invalidate every
            // duplicate and keep any ready result on the server for recovery.
            const keep = retained.length === 1 ? retained[0] : undefined;
            for (const entry of nodes)
              if (entry !== keep)
                tr.setNodeMarkup(entry.pos, undefined, { ...entry.node.attrs, occurrenceId: crypto.randomUUID() });
          }
          return tr.docChanged ? tr : null;
        },
        view(view) {
          sessionsByView.set(view, sessions);
          let editable = view.editable;
          return {
            update(current) {
              if (editable === current.editable) return;
              editable = current.editable;
              sessions.forEach((entry) => {
                if (!editable) entry.session.cancelImport();
                entry.refreshEditable();
              });
            },
          };
        },
        filterTransaction(transaction, state) {
          if (!transaction.docChanged) return true;
          const nodes = new Set<ProseMirrorNode>();
          transaction.doc.descendants((node) => {
            nodes.add(node);
          });
          for (const entry of sessions) {
            const previousPosition = entry.getPos();
            const movedOrRemoved =
              previousPosition !== undefined && transaction.mapping.mapResult(previousPosition, 1).deleted;
            if (nodes.has(entry.node) && !movedOrRemoved) continue;
            if (approvals.get(transaction)?.has(entry)) continue;
            const retry = () => {
              const { view } = entry;
              if (view.isDestroyed || !view.editable || view.state.doc !== state.doc || !sessions.has(entry)) return;
              // A range can contain more than one draft. Never carry consent
              // to another transaction or ask again for an already approved block.
              const accepted = approvals.get(transaction) ?? new Set<AudioEntry>();
              approvals.set(transaction, accepted.add(entry));
              view.dispatch(transaction);
            };
            if (entry.session.confirmDiscard?.(retry) === false) return false;
          }
          return true;
        },
      }),
  );
  const nodeView = $view(audioSchema.node, () => (initialNode, view, getPos) => {
    let node = initialNode;
    let destroyed = false;
    const dom = view.dom.ownerDocument.createElement("div");
    dom.contentEditable = "false";
    dom.className = "kakdela-audio-node";
    const root = createRoot(dom);
    const session = config.createSession(String(node.attrs.src), (src, label) => {
      if (destroyed || !view.editable) return false;
      const pos = getPos();
      if (pos === undefined) return false;
      const current = view.state.doc.nodeAt(pos);
      if (current !== node) return false;
      const tr = view.state.tr.setNodeMarkup(pos, undefined, {
        ...current.attrs,
        src,
        label: label ?? current.attrs.label,
        occurrenceId: (current.attrs.src === src && current.attrs.occurrenceId) || crypto.randomUUID(),
      });
      // Preserve the native drop's independent undo step.
      view.dispatch(label === undefined ? tr : closeHistory(tr));
      if (label !== undefined && !view.isDestroyed) view.dispatch(closeHistory(view.state.tr));
      const applied = getPos();
      return applied !== undefined && view.state.doc.nodeAt(applied)?.attrs.src === src;
    });
    const entry = { view, node, session, getPos, refreshEditable: () => render() };
    sessions.add(entry);
    const render = () => {
      dom.dataset.kakdelaAudio = String(node.attrs.src);
      root.render(
        <AudioBlock
          session={session}
          jobs={config.jobs}
          occurrence={String(node.attrs.occurrenceId)}
          ensureOccurrence={() => {
            const pos = getPos();
            if (destroyed || !view.editable || pos === undefined || view.state.doc.nodeAt(pos) !== node) return null;
            if (node.attrs.occurrenceId) return String(node.attrs.occurrenceId);
            const id = crypto.randomUUID();
            view.dispatch(view.state.tr.setNodeAttribute(pos, "occurrenceId", id));
            return view.state.doc.nodeAt(pos)?.attrs.occurrenceId === id ? id : null;
          }}
          replaceTranscript={(text) => {
            const pos = getPos();
            if (destroyed || !view.editable || pos === undefined || view.state.doc.nodeAt(pos) !== node || !text.trim())
              return false;
            const paragraph = view.state.schema.nodes.paragraph!.create(null, view.state.schema.text(text));
            const tr = closeHistory(view.state.tr.replaceWith(pos, pos + node.nodeSize, paragraph));
            view.dispatch(tr.scrollIntoView());
            return view.state.doc.nodeAt(pos)?.eq(paragraph) ?? false;
          }}
          label={String(node.attrs.label)}
          editable={view.editable}
          canEdit={() => view.editable}
          remove={() => {
            const pos = getPos();
            if (!view.editable || pos === undefined || view.state.doc.nodeAt(pos)?.type !== node.type) return;
            view.dispatch(closeHistory(view.state.tr.delete(pos, pos + node.nodeSize)).scrollIntoView());
            view.focus();
          }}
          clear={() => {
            const pos = getPos();
            if (!view.editable || pos === undefined) return;
            const current = view.state.doc.nodeAt(pos);
            if (!current || current.type !== node.type || !parseManagedAudioHref(current.attrs.src)) return;
            view.dispatch(
              closeHistory(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, src: "" })).scrollIntoView(),
            );
            view.focus();
          }}
        />,
      );
    };
    render();
    return {
      dom,
      update(next: ProseMirrorNode) {
        if (next.type !== node.type) return false;
        if (next.attrs.src !== node.attrs.src && next.attrs.src !== session.getSnapshot().src) return false;
        if (session.getSnapshot().phase === "importing" && !next.eq(node)) session.cancelImport();
        node = next;
        entry.node = next;
        render();
        return true;
      },
      stopEvent: (event: Event) => event.type !== "dragstart" && event.type !== "dragend",
      ignoreMutation: () => true,
      destroy() {
        destroyed = true;
        sessions.delete(entry);
        session.destroy();
        queueMicrotask(() => root.unmount());
      },
    };
  });
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.Audio))
    .use([audioRemarkPlugin, audioSchema, protectDraft, nodeView].flat());
};
