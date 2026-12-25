import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { chatRequest, local } from "@/platform";
import { editorText as t } from "@/i18n";
import type { ChatAction, ChatRun, ActionCommand } from "@/lib/client/ai-chat";
import { beginCommit, endCommit } from "@/lib/client/chat-fence";
import { Button } from "@/components/ui/button";
import { regularNotePath, dayPath } from "@/lib/app-view";
import { paths } from "../chat-save-note-dialog";
import { useChatSession } from "../chat-session";
import { ProposalCard } from "./presentation";
import styles from "./actions.module.css";

function ActionItem({ action, row }: { action: ChatAction; row: ChatRun }) {
  const { spaces, scope, updateActions, setDraft, draft } = useChatSession();
  const { router, reload } = useJournalController();
  const [title, setTitle] = useState(action.title);
  const [spaceId, setSpace] = useState(action.spaceId ?? "");
  const [folderId, setFolder] = useState(action.folderId ?? "root");
  const [folders, setFolders] = useState<ReturnType<typeof paths>>([]);
  const [folderState, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, retry] = useState(0);
  const [pending, setPending] = useState<ActionCommand["operation"]>();
  const [unknown, setUnknown] = useState(false);
  const lock = useRef(false);
  const create = action.kind === "create" && action.state === "ready";
  useEffect(() => {
    if (!create) return;
    let active = true;
    setState("loading");
    local
      .snapshot(spaceId, false)
      .then((data) => {
        if (active) {
          setFolders(paths(data.folders));
          setState("ready");
        }
      })
      .catch(() => {
        if (active) setState("error");
      });
    return () => {
      active = false;
    };
  }, [spaceId, attempt, create]);
  const revised =
    create && (title !== action.title || spaceId !== action.spaceId || folderId !== (action.folderId ?? "root"));
  async function perform(command: ActionCommand) {
    if (lock.current || !beginCommit(action.id)) return;
    lock.current = true;
    setPending(command.operation);
    try {
      const actions = await chatRequest({ kind: "action", id: action.id, revision: action.revision, command });
      updateActions(row.run, actions);
      setUnknown(false);
      if (["APPLY", "CHECK", "UNDO"].includes(command.operation)) {
        await reload();
        window.dispatchEvent(new Event("pending-notes-changed"));
      }
    } catch {
      setUnknown(true);
    } finally {
      endCommit(action.id);
      setPending(undefined);
      lock.current = false;
    }
  }
  const check = () => void perform({ operation: "CHECK" });
  const intent = {
    create: t("Создать заметку"),
    task: t("Изменить задачу"),
    move: t("Переместить карточку"),
    edit: t("Изменить запись"),
  }[action.kind];
  if (action.state === "stale" || action.state === "expired")
    return (
      <div role="alert" className="chat-incomplete">
        {t("Предложение устарело. Изменения не применены.")}
        <Button variant="ghost" disabled={!!draft} onClick={() => setDraft(row.text)}>
          {t("Подготовить заново")}
        </Button>
      </div>
    );
  const destination = create
    ? {
        title,
        spaceId,
        folderId,
        spaces: spaces.filter((s) => scope === "ALL_SPACES" || s.id === scope),
        folders,
        folderState,
        validFolder: folderId === "root" || folders.some((f) => f.id === folderId),
        pending: !!pending,
        onTitleChange: setTitle,
        onSpaceChange: (v: string) => {
          setFolder("root");
          setSpace(v);
        },
        onFolderChange: setFolder,
        onReloadFolders: () => retry((a) => a + 1),
      }
    : undefined;
  const status = pending === "APPLY" ? "applying" : unknown ? "unknown" : action.state;
  return (
    <>
      <ProposalCard
        proposal={{
          ...action,
          title,
          intent,
          before: action.before || t("Без статуса"),
          after: (action.after || t("Без статуса")) + (action.anchor ? " · " + t("Перед") + " " + action.anchor : ""),
          state: status,
          undoState: pending === "UNDO" ? "pending" : action.undoState,
        }}
        destination={destination}
        applyDisabled={!!pending || !!revised}
        checking={pending === "CHECK"}
        onApply={() => void perform({ operation: "APPLY" })}
        onReject={() => void perform({ operation: "REJECT" })}
        onCheck={check}
        onCheckUndo={check}
        onUndo={() => void perform({ operation: "UNDO" })}
        onOpen={async () => {
          const data = await local.snapshot(spaceId, false).catch(() => null);
          const n = data?.notes.find(
            (n) => n.id === ((action.undoState !== "undone" && action.movedTo) || action.target) && !n.deletedAt,
          );
          if (!n) {
            toast.error(t("Источник недоступен"));
            return;
          }
          router.push(
            (n.day ? dayPath({ id: spaceId }, n.day) : regularNotePath({ id: spaceId }, n.id)) +
              (action.taskId ? "?task=" + encodeURIComponent(action.taskId) : ""),
          );
        }}
      />
      {revised && !unknown && (
        <Button
          variant="outline"
          disabled={!title.trim() || !!pending || folderState !== "ready" || !destination?.validFolder}
          onClick={() =>
            void perform({
              operation: "REVISE",
              title: title.trim(),
              spaceId,
              folderId: folderId === "root" ? null : folderId,
            })
          }
        >
          {t("Обновить предложение")}
        </Button>
      )}
    </>
  );
}
export function ChatActionFeedback({ row }: { row: ChatRun }) {
  return (
    <div className={styles.group}>
      {row.actions?.map((action) => (
        <ActionItem key={action.id + action.revision} action={action} row={row} />
      ))}
    </div>
  );
}
