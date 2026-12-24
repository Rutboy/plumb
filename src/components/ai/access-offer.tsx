import { editorText } from "@/i18n";

import { useId } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";

import styles from "./access-offer.module.css";

export function AccessOffer({
  code,
  onOpenSettings,
  onDismiss,
}: {
  code: "PROVIDER_REQUIRED" | "PROVIDER_KEY_REQUIRED";
  onOpenSettings(): void;
  onDismiss(): void;
}) {
  const id = useId();
  const needsKey = code === "PROVIDER_KEY_REQUIRED";
  return (
    <section
      data-ai-access-offer
      className={styles.offer}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
    >
      <header className={styles.copy}>
        <h2 id={`${id}-title`} className={styles.heading}>
          {needsKey ? editorText("Добавьте API-ключ") : editorText("Подключите ИИ-провайдера")}
        </h2>
        <p id={`${id}-description`} className="text-sm leading-normal text-muted-foreground">
          {needsKey
            ? editorText("Укажите API-ключ выбранного провайдера.")
            : editorText(
                "Выберите внешнего провайдера и добавьте его API-ключ. Стоимость запросов определяет провайдер.",
              )}
        </p>
      </header>
      <Button
        className={styles.close}
        type="button"
        variant="ghost"
        size="icon"
        aria-label={editorText("Закрыть предложение")}
        onClick={onDismiss}
      >
        <X aria-hidden="true" />
      </Button>
      <div className={styles.actions}>
        <Button type="button" onClick={onOpenSettings}>
          {editorText("Открыть настройки ИИ")}
        </Button>
      </div>
    </section>
  );
}
