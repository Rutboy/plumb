import { editorViewCtx, serializerCtx } from "@milkdown/kit/core";
import { Milkdown, MilkdownProvider, useEditor } from "@milkdown/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { resolveJournalExperience } from "@/lib/editor/experience";
import type { KakDelaEditor, KakDelaEditorExperience } from "@/lib/editor/kakdela-editor";
import {
  acceptMarkdownUpdate,
  createMarkdownPersistenceController,
  flushActiveNestedEditorControl,
  installReliableEditorLifecycle,
  type MarkdownPersistenceController,
} from "@/lib/editor/milkdown-reliability";

export type MarkdownEditorRuntime = {
  instance: KakDelaEditor;
  persistence: MarkdownPersistenceController;
  flush(preserveFocus?: boolean): void;
};

type MarkdownEditorProps = {
  initialValue: string;
  readOnly: boolean;
  label: string;
  create(
    root: HTMLElement,
    persistence: MarkdownPersistenceController,
    experience: KakDelaEditorExperience,
  ): { instance: KakDelaEditor; dispose(): void };
  onChange(markdown: string): void;
  onSettled?(markdown: string): void;
  onReady(runtime: MarkdownEditorRuntime): void;
  onError(): void;
  onDestroy(): void;
};

// The Milkdown React host and layout flush are from KakDela components/markdown-editor.tsx.
// Creation and persistence callbacks connect that host to Plumb's local note session.
function KakDelaEditorHost(props: MarkdownEditorProps) {
  const latest = useRef(props);
  latest.current = props;
  const kakDelaEditorRef = useRef<ReturnType<MarkdownEditorProps["create"]> | null>(null);
  const [persistenceController] = useState(() => createMarkdownPersistenceController(props.initialValue));
  // The desktop window retains its desktop editor on resize. Touch windows
  // use the source's one-shot compact experience decision.
  const [experience] = useState(() =>
    window.matchMedia?.("(pointer: coarse)").matches ? resolveJournalExperience(window.innerWidth) : "desktop",
  );
  const editor = useEditor((root) => {
    const resource = latest.current.create(root, persistenceController, experience);
    kakDelaEditorRef.current = resource;
    if (latest.current.readOnly) resource.instance.setReadonly(true);
    installReliableEditorLifecycle(resource.instance.editor);
    return resource.instance.editor;
  }, []);

  const editorAccessorRef = useRef(editor.get);
  useLayoutEffect(() => {
    editorAccessorRef.current = editor.get;
  }, [editor.get]);

  const flushLocalDraft = (preserveFocus = false) => {
    const instance = editorAccessorRef.current();
    if (!instance) return;
    flushActiveNestedEditorControl(instance, preserveFocus);
    acceptMarkdownUpdate(
      persistenceController,
      instance.action((ctx) => ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc)),
      (markdown) => latest.current.onChange(markdown),
      (markdown) => latest.current.onSettled?.(markdown),
    );
  };
  const flushLocalDraftRef = useRef(flushLocalDraft);
  useLayoutEffect(() => {
    flushLocalDraftRef.current = flushLocalDraft;
  });
  useLayoutEffect(
    () => () => {
      flushLocalDraftRef.current();
      latest.current.onDestroy();
      kakDelaEditorRef.current?.dispose();
      kakDelaEditorRef.current = null;
    },
    [],
  );

  useEffect(() => {
    function protectUnserializedDraft(event: BeforeUnloadEvent) {
      if (!persistenceController.dirtySinceEmit) return;
      flushLocalDraftRef.current(true);
      event.preventDefault();
      event.returnValue = "";
    }
    function preserveBeforeBackground() {
      if (document.visibilityState === "hidden" && persistenceController.dirtySinceEmit) {
        flushLocalDraftRef.current(true);
      }
    }
    window.addEventListener("beforeunload", protectUnserializedDraft);
    document.addEventListener("visibilitychange", preserveBeforeBackground);
    return () => {
      window.removeEventListener("beforeunload", protectUnserializedDraft);
      document.removeEventListener("visibilitychange", preserveBeforeBackground);
    };
  }, [persistenceController]);

  useEffect(() => {
    if (editor.loading) return;
    const instance = kakDelaEditorRef.current?.instance;
    if (!instance || editorAccessorRef.current() !== instance.editor) {
      latest.current.onError();
      return;
    }
    instance.editor.action((ctx) => {
      const dom = ctx.get(editorViewCtx).dom;
      dom.setAttribute("role", "textbox");
      dom.setAttribute("aria-label", latest.current.label);
      dom.setAttribute("aria-multiline", "true");
    });
    latest.current.onReady({
      instance,
      persistence: persistenceController,
      flush: (preserveFocus) => flushLocalDraftRef.current(preserveFocus),
    });
  }, [editor.loading, persistenceController]);

  return (
    <div className={`markdown-editor kakdela-editor is-${experience}-experience`} data-testid="markdown-editor">
      <Milkdown />
    </div>
  );
}

export function MarkdownEditor(props: MarkdownEditorProps) {
  return (
    <MilkdownProvider>
      <KakDelaEditorHost {...props} />
    </MilkdownProvider>
  );
}
