import { editorText as t } from "@/i18n";
import { useId } from "react";
import {
  ArrowRightLeft,
  CalendarDays,
  Check,
  CircleHelp,
  CircleX,
  FilePenLine,
  FilePlus2,
  LoaderCircle,
  LockKeyhole,
  RotateCcw,
  SquareCheck,
  Trash2,
  TriangleAlert,
  Undo2,
  WifiOff,
} from "lucide-react";

import {
  ChatNoteDestinationFields,
  type ChatNoteDestinationFieldsProps,
} from "@/components/chat/chat-note-destination-fields";
import { Button } from "@/components/ui/button";
import type { Proposal } from "./types";
import { ChangePreview } from "./diff-preview";
import { canUndo, hasActionPanel } from "./presentation-state";
import styles from "./actions.module.css";

type Controls = {
  onApply(): void;
  onReject(): void;
  onCheck(): void;
  onUndo(): void;
  onCheckUndo(): void;
  checking?: boolean;
  undoChecking?: boolean;
};

function TargetLocation({ proposal: p }: { proposal: Proposal }) {
  const source = p.kind === "create" && !p.createsEntry ? p.location || t("Без папки") : (p.sourceTitle ?? p.title);
  return (
    <p className={styles.location}>
      {[p.space, p.sourcePath, source, p.section].filter(Boolean).join(" / ")}
      {p.createsEntry && t(" · новая запись")}
    </p>
  );
}

export type ActionDestinationProps = Omit<ChatNoteDestinationFieldsProps, "idPrefix">;

export function Destination(props: ActionDestinationProps) {
  const id = useId();
  return (
    <div className={styles.destination}>
      <ChatNoteDestinationFields {...props} idPrefix={id} />
    </div>
  );
}

function ProposalStatus({
  proposal: p,
  onOpen,
  ...controls
}: Controls & { proposal: Proposal; onOpen(opener: HTMLElement): void }) {
  const applied = p.state === "applied",
    undoPending = p.undoState === "pending",
    undoUnknown = p.undoState === "unknown",
    undone = p.undoState === "undone";
  const current = applied
    ? controls.undoChecking
      ? "undo-checking"
      : p.undoState
        ? `undo-${p.undoState}`
        : "applied"
    : controls.checking
      ? "checking"
      : p.state;
  const statuses: Record<
    string,
    { title: string; icon: typeof Check; description?: string; tone?: "pending" | "success"; alert?: boolean }
  > = {
    preparing: { title: t("Готовлю изменение…"), icon: LoaderCircle, tone: "pending" },
    applying: {
      title: p.approval === "auto" ? t("Применяем автоматически…") : t("Применяем…"),
      icon: LoaderCircle,
      tone: "pending",
    },
    applied: {
      title: p.approval === "auto" ? t("Применено автоматически") : t("Применено"),
      icon: Check,
      tone: "success",
    },
    checking: { title: t("Проверяем состояние…"), icon: LoaderCircle, tone: "pending" },
    unknown: {
      title: t("Результат пока неизвестен"),
      icon: CircleHelp,
      description: t("Изменение могло выполниться. Проверьте состояние перед новой попыткой."),
    },
    "network-error": {
      title: t("Результат пока неизвестен"),
      icon: WifiOff,
      description: t("Изменение могло выполниться. Проверьте состояние перед новой попыткой."),
    },
    "undo-pending": { title: t("Отменяем изменения…"), icon: LoaderCircle, tone: "pending" },
    "undo-checking": { title: t("Проверяем отмену…"), icon: LoaderCircle, tone: "pending" },
    "undo-undone": {
      title: p.kind === "create" ? t("Создание отменено") : t("Изменения отменены"),
      icon: Check,
      tone: "success",
    },
    "undo-conflict": {
      title: t("Отмена остановлена"),
      icon: TriangleAlert,
      description: t("После применения данные изменились. Ваши правки сохранены."),
      alert: true,
    },
    "undo-denied": {
      title: t("Нет права отменить изменения"),
      icon: LockKeyhole,
      description: t("Изменения остаются применёнными."),
      alert: true,
    },
    "undo-failed": {
      title: t("Не удалось отменить изменения"),
      icon: TriangleAlert,
      description: t("Отмена не выполнялась. Изменения остаются применёнными."),
      alert: true,
    },
    "undo-unknown": {
      title: t("Результат отмены неизвестен"),
      icon: CircleHelp,
      description: t("Проверьте состояние, чтобы узнать, отменены ли изменения."),
    },
  };
  const status = statuses[current];
  if (!status) return null;
  const Icon = status.icon;
  return (
    <div className={styles.result} data-action-status={current} data-tone={status.tone}>
      {status.description ? (
        <div className={styles.resultNotice}>
          <p role={status.alert ? "alert" : "status"}>
            {status.title} · {status.description}
          </p>
        </div>
      ) : (
        <p role="status">
          <Icon
            className={`size-4 shrink-0${status.tone === "pending" ? " animate-spin motion-reduce:animate-none" : ""}`}
            aria-hidden="true"
          />
          {status.title}
        </p>
      )}
      {applied ? (
        <div className={styles.actions}>
          {(canUndo(p) || undoPending) && (
            <Button type="button" variant="outline" disabled={undoPending} onClick={controls.onUndo}>
              <Undo2 className="size-4" aria-hidden="true" />
              {p.undoState === "failed" ? t("Повторить отмену") : t("Отменить изменения")}
            </Button>
          )}
          {undoUnknown && (
            <Button type="button" variant="outline" disabled={controls.undoChecking} onClick={controls.onCheckUndo}>
              {t("Проверить состояние отмены")}
            </Button>
          )}
          {!(undone && p.kind === "create") && (
            <Button
              type="button"
              variant="ghost"
              disabled={undoPending || undoUnknown}
              onClick={(event) => onOpen(event.currentTarget)}
            >
              {t("Открыть")}
            </Button>
          )}
        </div>
      ) : (
        ["unknown", "network-error"].includes(p.state) && (
          <Button type="button" variant="outline" disabled={controls.checking} onClick={controls.onCheck}>
            {t("Проверить состояние")}
          </Button>
        )
      )}
    </div>
  );
}

export type ProposalCardProps = Controls & {
  proposal: Proposal;
  onOpen(opener: HTMLElement): void;
  destination?: ActionDestinationProps;
  applyDisabled?: boolean;
};

export function ProposalCard({ proposal: p, onOpen, destination, applyDisabled, ...controls }: ProposalCardProps) {
  if (!hasActionPanel(p)) return null;
  const Icon =
    p.kind === "task"
      ? p.task?.before.date !== undefined || p.task?.after.date !== undefined
        ? CalendarDays
        : p.task?.after.status === "CANCELED"
          ? CircleX
          : p.task?.after.status === "OPEN"
            ? RotateCcw
            : SquareCheck
      : p.kind === "move"
        ? ArrowRightLeft
        : p.kind === "create"
          ? FilePlus2
          : p.removed && !p.markdown
            ? Trash2
            : FilePenLine;
  const undoPending = p.undoState === "pending";
  return (
    <section
      tabIndex={-1}
      className={styles.proposal}
      data-proposal={p.id}
      data-state={p.state}
      data-undo-state={p.undoState}
      aria-label={`${p.intent}: ${p.title}`}
      aria-busy={p.state === "applying" || undoPending || controls.checking || controls.undoChecking || undefined}
    >
      <div className={styles.proposalHeading}>
        <header className={styles.proposalHeader}>
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          <h2>{p.intent}</h2>
        </header>
        <TargetLocation proposal={p} />
        {p.append && !p.createsEntry && (
          <p className={`${styles.caption} ${styles.locationHint}`}>{t("В конец записи")}</p>
        )}
      </div>
      {p.state !== "preparing" && (
        <>
          {p.kind === "create" && !p.createsEntry && p.state === "ready" && destination && (
            <Destination {...destination} />
          )}
          <ChangePreview proposal={p} />
        </>
      )}
      <ProposalStatus proposal={p} onOpen={onOpen} {...controls} />
      {p.state === "ready" && (
        <div className={styles.actions}>
          <Button
            disabled={
              applyDisabled ||
              (p.kind === "create" &&
                !p.createsEntry &&
                (!p.title.trim() ||
                  !destination ||
                  destination.pending ||
                  destination.folderState !== "ready" ||
                  !destination.validFolder ||
                  !destination.spaceId))
            }
            onClick={controls.onApply}
          >
            {t("Применить")}
          </Button>
          <Button variant="outline" disabled={applyDisabled} onClick={controls.onReject}>
            {t("Отклонить")}
          </Button>
        </div>
      )}
    </section>
  );
}
