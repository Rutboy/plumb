import { editorText } from "@/i18n";

import { useId, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SpeechSettings } from "@/lib/ai/types";
import { activateTinyASR, speechModelError, speechModelSize } from "@/lib/client/speech";

import styles from "./access-offer.module.css";

export function AccessOffer({
  code,
  onOpenSettings,
  onDismiss,
}: {
  code: "PROVIDER_REQUIRED" | "PROVIDER_KEY_REQUIRED" | "CREDENTIALS";
  onOpenSettings(): void;
  onDismiss(): void;
}) {
  const needsKey = code === "PROVIDER_KEY_REQUIRED";
  return (
    <Offer
      title={needsKey ? editorText("Добавьте API-ключ") : editorText("Подключите ИИ-провайдера")}
      description={
        code === "CREDENTIALS"
          ? editorText("Не удалось открыть хранилище ключей.")
          : needsKey
            ? editorText("Укажите API-ключ выбранного провайдера.")
            : editorText(
                "Выберите внешнего провайдера и добавьте его API-ключ. Стоимость запросов определяет провайдер.",
              )
      }
      onDismiss={onDismiss}
    >
      <Button type="button" onClick={onOpenSettings}>
        {editorText("Открыть настройки ИИ")}
      </Button>
    </Offer>
  );
}

export function SpeechAccessOffer({
  settings,
  onOpenSettings,
  onDismiss,
}: {
  settings: SpeechSettings;
  onOpenSettings(): void;
  onDismiss(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const installed = settings.model.status === "installed";
  const installing = settings.model.status === "downloading" || settings.model.status === "preparing";
  const description = installed
    ? editorText(
        "Подключите TinyASR для голосового ввода и расшифровки. Аудио будет обрабатываться на этом устройстве.",
      )
    : editorText(
        "Установите TinyASR для расшифровки на английском, русском и украинском. После установки она работает без интернета и ключа.",
      ) +
      " " +
      editorText("Размер загрузки") +
      " · " +
      speechModelSize(settings.model.totalBytes);
  return (
    <Offer
      speech
      title={editorText(installed ? "TinyASR уже установлена" : "Распознавай речь без интернета")}
      description={description}
      onDismiss={onDismiss}
    >
      <Button type="button" variant="ghost" onClick={onOpenSettings}>
        {editorText("Настроить другого провайдера")}
      </Button>
      <Button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError("");
          onOpenSettings();
          void activateTinyASR()
            .catch((cause) => setError(speechModelError(cause)))
            .finally(() => setBusy(false));
        }}
      >
        {editorText(
          installing ? "Открыть установку" : installed ? "Подключить TinyASR" : "Установить локальную модель",
        )}
      </Button>
      {error && (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
    </Offer>
  );
}

function Offer({
  title,
  description,
  onDismiss,
  children,
  speech,
}: {
  title: string;
  description: string;
  onDismiss(): void;
  children: ReactNode;
  speech?: boolean;
}) {
  const id = useId();
  return (
    <section
      data-ai-access-offer
      data-speech-access-offer={speech || undefined}
      className={styles.offer}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
    >
      <header className={styles.copy}>
        <h2 id={`${id}-title`} className={styles.heading}>
          {title}
        </h2>
        <p id={`${id}-description`} className="text-sm leading-normal text-muted-foreground">
          {description}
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
      <div className={styles.actions}>{children}</div>
    </section>
  );
}
