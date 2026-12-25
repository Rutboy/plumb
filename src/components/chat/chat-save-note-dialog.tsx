import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { local, uuid, saveChatNote } from "@/platform";
import { noteProjections } from "@/autosave";
import { editorText as t } from "@/i18n";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { notePathForId } from "@/lib/app-view";
import { prepareChatNoteMarkdown, suggestedChatNoteTitle } from "@/lib/ai/chat/note-markdown";
import type { ChatRun } from "@/lib/client/ai-chat";
import type { Folder } from "@/model";
import { citations } from "./chat-sources";
import { ChatSaveNoteDialogView } from "./chat-save-note-dialog-view";
import { CreatedToast } from "./created-note-toast";
import styles from "./save-note.module.css";

export type Snapshot = { row: ChatRun; selection?: string; opener: HTMLElement };
export function paths(folders: Folder[]) {
  const map = new Map(folders.filter((f) => !f.filter && f.area !== "archive").map((f) => [f.id, f]));
  return Array.from(map.values(), (folder) => {
    const path = [folder.name];
    let parent = folder.parentId;
    while (parent && path.length <= map.size) {
      const f = map.get(parent);
      if (!f) break;
      path.unshift(f.name);
      parent = f.parentId;
    }
    return { id: folder.id, path: path.join(" / ") };
  }).sort((a, b) => a.path.localeCompare(b.path));
}
export function ChatSaveNoteDialog({ snapshot, onClose }: { snapshot: Snapshot; onClose(): void }) {
  const { activeSpace, spaces, router, reload } = useJournalController();
  const { row, selection } = snapshot;
  const [mode, setMode] = useState(selection ? "fragment" : "answer");
  const [title, setTitle] = useState(() => suggestedChatNoteTitle(selection ?? row.answer));
  const [spaceId, setSpaceId] = useState<string>(activeSpace.id);
  const [folderId, setFolderId] = useState("root");
  const [folders, setFolders] = useState<ReturnType<typeof paths>>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [id] = useState(uuid);
  const lock = useRef(false);
  useEffect(() => {
    let live = true;
    setState("loading");
    local
      .snapshot(spaceId, false)
      .then((data) => {
        if (live) {
          setFolders(paths(data.folders));
          setState("ready");
        }
      })
      .catch(() => {
        if (live) setState("error");
      });
    return () => {
      live = false;
    };
  }, [spaceId, attempt]);
  const complete = row.status === "completed";
  const markdown = mode === "fragment" ? (selection ?? "") : row.answer;
  const validFolder = state === "ready" && (folderId === "root" || folders.some((f) => f.id === folderId));
  async function submit() {
    if (lock.current || !title.trim() || !validFolder) return;
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      const content = prepareChatNoteMarkdown(
        markdown,
        citations(row),
        mode === "answer" && complete,
        row.web || row.sources.length > 0,
      );
      if (content.length > 100000) {
        setError(t("Заметка может содержать до 100 000 символов. Выделите меньший фрагмент."));
        return;
      }
      await saveChatNote(spaceId, {
        kind: "saveChatNote",
        id,
        answer: row.answerId,
        folderId: folderId === "root" ? null : folderId,
        title: title.trim(),
        markdown: content,
        ...noteProjections(content),
      });
      if (spaceId === activeSpace.id) await reload();
      onClose();
      toast.custom(
        (key) => (
          <CreatedToast
            id={key}
            title={title.trim()}
            onOpen={() => {
              toast.dismiss(key);
              router.push(notePathForId(id, spaceId));
            }}
          />
        ),
        { id: "ai-chat-save-note-created", duration: 3000, position: "top-center", className: styles.toastItem },
      );
    } catch {
      setError(t("Не удалось создать заметку. Проверьте расположение и повторите попытку."));
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  return (
    <ChatSaveNoteDialogView
      snapshot={{ selection, complete }}
      mode={mode}
      markdown={markdown}
      writable={spaces.some((s) => s.id === spaceId)}
      error={error}
      prior={false}
      onModeChange={setMode}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      isPending={() => lock.current}
      onClose={onClose}
      onReturnFocus={() => snapshot.opener.focus({ preventScroll: true })}
      title={title}
      spaceId={spaceId}
      folderId={folderId}
      spaces={spaces}
      folders={folders}
      folderState={state}
      validFolder={validFolder}
      pending={pending}
      onTitleChange={setTitle}
      onSpaceChange={(value) => {
        setSpaceId(value);
        setFolderId("root");
        setState("loading");
      }}
      onFolderChange={setFolderId}
      onReloadFolders={() => setAttempt((a) => a + 1)}
    />
  );
}
