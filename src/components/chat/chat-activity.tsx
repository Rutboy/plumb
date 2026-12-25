import { editorText as t } from "@/i18n";

import { Search } from "lucide-react";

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
