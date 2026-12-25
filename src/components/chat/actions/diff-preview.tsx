import { editorText as t } from "@/i18n";
import type { ReactNode } from "react";
import { CalendarDays, FileText, Minus, Plus, Repeat2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { NotePreview } from "./note-preview";
import type { Proposal, TaskPreview } from "./types";
import styles from "./actions.module.css";

function DiffRow({
  change,
  children,
  note = false,
}: {
  change: "removed" | "added" | "context";
  children: ReactNode;
  note?: boolean;
}) {
  const Icon = change === "removed" ? Minus : Plus;
  return (
    <div
      className={styles.diffRow}
      data-diff={change}
      data-note-row={note || undefined}
      role="group"
      aria-label={change === "removed" ? t("Было") : change === "added" ? t("Будет") : t("Без изменений")}
    >
      {change === "context" ? <span /> : <Icon className="size-4 shrink-0" aria-hidden="true" />}
      <div className={styles.diffContent}>{children}</div>
    </div>
  );
}

function TaskLine({ title, snapshot }: { title: string; snapshot: TaskPreview }) {
  const terminal = snapshot.status !== "OPEN";
  return (
    <div className={styles.taskLine}>
      <Checkbox
        checked={snapshot.status === "DONE"}
        disabled
        className="disabled:opacity-100"
        aria-label={
          snapshot.status === "DONE"
            ? t("Завершённая задача")
            : snapshot.status === "CANCELED"
              ? t("Отменённая задача")
              : t("Открытая задача")
        }
      />
      <div className={styles.taskContent}>
        <span className={terminal ? styles.terminalTask : undefined}>{title}</span>
        {snapshot.status === "CANCELED" && <span className={styles.caption}>{t("Отменена")}</span>}
        {snapshot.date !== undefined && (
          <span className={styles.taskDate}>
            <CalendarDays className="size-4" aria-hidden="true" />
            {snapshot.date ?? t("Без даты")}
          </span>
        )}
        {snapshot.children && <NotePreview text={snapshot.children} />}
      </div>
    </div>
  );
}

// Changed blocks are never clipped, collapsed, paginated or moved into a dialog.
export function ChangePreview({ proposal: p }: { proposal: Proposal }) {
  if (p.kind === "task" && p.task)
    return (
      <div className={styles.diff}>
        <DiffRow change="removed">
          <TaskLine title={p.title} snapshot={p.task.before} />
        </DiffRow>
        <DiffRow change="added">
          <TaskLine title={p.title} snapshot={p.task.after} />
        </DiffRow>
        {p.task.next && (
          <DiffRow change="added">
            <p className={styles.nextTask}>
              <Repeat2 className="size-4" aria-hidden="true" />
              {t("Следующее повторение")}
              {p.task.recurrenceLabel ? ` · ${p.task.recurrenceLabel}` : ""}
            </p>
            <TaskLine title={p.title} snapshot={p.task.next} />
          </DiffRow>
        )}
      </div>
    );
  if (p.kind === "move")
    return (
      <div className={styles.diff}>
        <DiffRow change="removed">
          <div className={styles.cardLine}>
            <FileText className="size-4" aria-hidden="true" />
            <span>{p.title}</span>
            <span className={styles.column}>{p.before}</span>
          </div>
        </DiffRow>
        <DiffRow change="added">
          <div className={styles.cardLine}>
            <FileText className="size-4" aria-hidden="true" />
            <span>{p.title}</span>
            <span className={styles.column}>{p.after}</span>
          </div>
        </DiffRow>
      </div>
    );
  const beforeContext = p.contextBefore?.split("\n\n").slice(-2).join("\n\n");
  return (
    <div className={styles.diff}>
      {beforeContext && (
        <DiffRow change="context" note>
          <NotePreview text={beforeContext} />
        </DiffRow>
      )}
      {p.removed && (
        <DiffRow change="removed" note>
          <NotePreview text={p.removed} />
        </DiffRow>
      )}
      {p.markdown && (
        <DiffRow change="added" note>
          <NotePreview text={p.markdown} />
        </DiffRow>
      )}
      {p.contextAfter && (
        <DiffRow change="context" note>
          <NotePreview text={p.contextAfter} />
        </DiffRow>
      )}
    </div>
  );
}
