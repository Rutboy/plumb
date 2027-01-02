import { KeyRound, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { editorText as t } from "@/i18n";
import styles from "./settings.module.css";

export function AIKeyForm({
  id,
  label,
  hasKey,
  pending,
  error,
  saved,
  shared,
  onSave,
  onDelete,
}: {
  id: string;
  label: string;
  hasKey: boolean;
  pending: boolean;
  error: boolean;
  saved?: boolean;
  shared?: boolean;
  onSave(key: string): Promise<boolean>;
  onDelete(): void;
}) {
  const [key, setKey] = useState("");
  return (
    <form
      className="grid gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (key.trim() && !pending && (await onSave(key))) setKey("");
      }}
    >
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={id}>{label}</Label>
          {hasKey && saved && (
            <span role="status" className="ui-meta text-muted-foreground">
              {t("Сохранён")}
            </span>
          )}
        </div>
        <Input
          id={id}
          className={styles.apiKey}
          type="password"
          autoComplete="off"
          value={key}
          disabled={pending}
          aria-invalid={error || undefined}
          aria-describedby={error ? id + "-error" : undefined}
          placeholder={t(hasKey ? "Новый ключ для замены" : "Вставьте API-ключ")}
          onChange={(event) => setKey(event.target.value)}
        />
        {error && (
          <p id={id + "-error"} role="alert" className="text-sm text-destructive">
            {t("Не удалось сохранить ключ. Он остался в поле — попробуйте ещё раз.")}
          </p>
        )}
        <p className="text-sm leading-normal text-muted-foreground">
          {t("Запросы выполняются через ваш аккаунт у провайдера по его тарифам.")}
        </p>
        {shared && hasKey && (
          <p className="text-sm text-muted-foreground">
            {t("Этот ключ используется для текста и транскрибации. Удаление отключит оба подключения.")}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={!key.trim() || pending} aria-busy={pending || undefined}>
          {pending ? <LoaderCircle className="save-icon-spinning" aria-hidden /> : <KeyRound aria-hidden />}
          {t(hasKey ? "Заменить ключ" : "Сохранить ключ")}
        </Button>
        {hasKey && (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive-action-foreground hover:text-destructive-action-foreground"
            disabled={pending}
            onClick={onDelete}
          >
            {t("Удалить ключ")}
          </Button>
        )}
      </div>
    </form>
  );
}
