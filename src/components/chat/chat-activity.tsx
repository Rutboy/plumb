import { editorText as t } from "@/i18n";

import type { MouseEventHandler } from "react";
import { Button } from "@/components/ui/button";
import { Search, WalletCards, WifiOff, type LucideIcon } from "lucide-react";

import styles from "./chat-activity.module.css";

export function ChatActivity({ kind, label }: { kind: "search" | "typing"; label?: string }) {
  const searching = kind === "search";
  return (
    <p
      className={`${styles.activity} ${searching || label ? "" : styles.typing}`}
      role="status"
      aria-label={label ? `${label}…` : searching ? t("Ищу в интернете…") : t("ИИ печатает ответ")}
    >
      {searching && <Search aria-hidden="true" className="size-4" />}
      <span aria-hidden="true">
        {label ?? (searching ? t("Ищу в интернете") : t("печатает"))}
        <span className={styles.dots}>
          <span>.</span>
          <span>.</span>
          <span>.</span>
        </span>
      </span>
    </p>
  );
}

/** Canonical notice presentation, shared with request recovery. */
export function ChatNotice({
  icon: Icon,
  title,
  description,
  actionLabel,
  pending = false,
  onAction,
  role = "status",
  spacing = "default",
  appearance = "panel",
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel: string;
  pending?: boolean;
  onAction?: MouseEventHandler<HTMLButtonElement>;
  role?: "status" | "alert";
  spacing?: "default" | "comfortable";
  appearance?: "panel" | "inline";
}) {
  return (
    <section
      className={`${styles.notice}${spacing === "comfortable" ? ` ${styles.comfortable}` : ""}${appearance === "inline" ? ` ${styles.inline}` : ""}`}
      role={role}
      aria-label={title}
    >
      <Icon aria-hidden="true" className="size-4" />
      <div className={styles.body}>
        <h2 className={styles.heading}>{title}</h2>
        <p>{description}</p>
        {onAction && (
          <Button variant="outline" disabled={pending} onClick={onAction}>
            {actionLabel}
          </Button>
        )}
      </div>
    </section>
  );
}

/** Shared run recovery, independent of which tool was active. */
export function ChatRequestNotice({
  kind,
  pending = false,
  onAction,
}: {
  kind: "access" | "unknown";
  pending?: boolean;
  onAction?: () => void;
}) {
  const funding = kind === "access";
  return (
    <ChatNotice
      icon={funding ? WalletCards : WifiOff}
      role={funding ? "alert" : "status"}
      title={funding ? t("Недостаточно средств") : t("Связь с ответом прервалась")}
      description={
        funding
          ? t("Вопрос сохранён. Проверьте баланс у вашего ИИ-провайдера.")
          : t("Ответ мог сохраниться. Проверьте его, прежде чем отправлять вопрос снова.")
      }
      actionLabel={funding ? t("Настройки ИИ") : pending ? t("Проверяем ответ…") : t("Проверить ответ")}
      pending={pending}
      onAction={onAction}
    />
  );
}
