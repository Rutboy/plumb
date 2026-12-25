import { editorText as t } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import type { MemorySettingsController } from "./use-memory-settings";
import styles from "./settings.module.css";

/** Approved R16 presentation, driven exclusively by confirmed library state. */
export function MemorySection({ controller }: { controller: MemorySettingsController }) {
  const { summary, state, pending, action } = controller;
  const [confirm, setConfirm] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (state === "success" && action === "clear") {
      queueMicrotask(() => {
        setConfirm(false);
        if (!confirm) toggle.current?.focus({ preventScroll: true });
      });
    }
  }, [state, action, confirm]);
  const unknown = state === "unknown",
    clearError = state === "error" && action === "clear";
  const settingStatus =
    state === "pending" && action === "toggle"
      ? t("Сохраняем настройку…")
      : state === "error" && action === "toggle"
        ? t("Не удалось сохранить настройку. Прежнее значение сохранено. Попробуйте переключить ещё раз.")
        : unknown && action === "toggle"
          ? t("Результат изменения настройки неизвестен. Сначала проверьте результат.")
          : summary?.restored
            ? t(
                "Память из резервной копии отключена. В ней могут быть ранее удалённые факты. Очистите её или включите, чтобы использовать восстановленные сведения.",
              )
            : summary && !summary.enabled && !summary.empty
              ? t("Память не используется. Сохранённые факты остаются.")
              : null;
  return (
    <section className="grid gap-4 border-t pt-6" aria-label={t("Память библиотеки")}>
      <div className="grid gap-2">
        <div className={styles.webSearchToggle}>
          <div className="grid gap-2">
            <Label htmlFor="memory-enabled">{t("Память")}</Label>
            <p id="memory-description" className="ui-body text-muted-foreground">
              {t("Запоминает важные факты и использует их в следующих разговорах.")}
            </p>
          </div>
          <Label htmlFor="memory-enabled" className={styles.webSearchSwitchTarget}>
            <Switch
              ref={toggle}
              id="memory-enabled"
              checked={summary?.enabled ?? false}
              disabled={!summary || pending || unknown}
              aria-busy={!summary || pending || undefined}
              aria-describedby={`memory-description${settingStatus ? " memory-setting-status" : ""}`}
              onCheckedChange={(value) => void controller.toggle(value)}
            />
          </Label>
        </div>
        {settingStatus && (
          <p
            id="memory-setting-status"
            role={state === "error" ? "alert" : "status"}
            className="ui-body text-muted-foreground"
          >
            {settingStatus}
          </p>
        )}
        {!summary && (
          <p role={state === "error" ? "alert" : "status"} className="ui-body text-muted-foreground">
            {state === "error" ? t("Не удалось загрузить настройку памяти.") : t("Загружаем настройку памяти…")}
          </p>
        )}
        {!summary && state === "error" && (
          <Button variant="outline" onClick={() => void controller.refresh()}>
            {t("Повторить")}
          </Button>
        )}
      </div>
      <div className="grid gap-2">
        <div
          className={summary?.empty ? "grid items-center gap-4 sm:grid-cols-[minmax(0,1fr)_auto]" : "flex justify-end"}
        >
          {summary?.empty && (
            <p role="status" aria-live="polite" aria-atomic="true" className="ui-body text-muted-foreground">
              {t("Память пуста. Заметки, встречи и история чатов сохранены.")}
            </p>
          )}
          <AlertDialog
            open={confirm}
            onOpenChange={(value) => {
              if (!pending) setConfirm(value);
            }}
          >
            <AlertDialogTrigger asChild>
              <Button variant="destructive" disabled={!summary || pending || summary.empty || unknown}>
                {t("Очистить память")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent
              onEscapeKeyDown={(event) => {
                if (pending) event.preventDefault();
              }}
              onCloseAutoFocus={(event) => {
                if (summary?.empty) {
                  event.preventDefault();
                  toggle.current?.focus({ preventScroll: true });
                }
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Очистить память?")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t(
                    "Все сохранённые воспоминания будут удалены. Это не удалит заметки, встречи и историю чатов. Отменить действие нельзя.",
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              {clearError && (
                <p role="alert" className="ui-body text-destructive">
                  {t("Не удалось очистить память. Воспоминания не удалены. Попробуйте ещё раз.")}
                </p>
              )}
              {unknown && (
                <p role="status" className="ui-body">
                  {t(
                    "Не удалось подтвердить очистку. Сначала проверьте результат в настройках. Повторная очистка пока недоступна.",
                  )}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={pending}>{t("Отмена")}</AlertDialogCancel>
                <Button variant="destructive" disabled={pending || unknown} onClick={() => void controller.clear()}>
                  {pending ? t("Очищаем…") : t("Очистить память")}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        {summary && !summary.enabled && (
          <p className="ui-meta text-muted-foreground">{t("Очистка не включает память.")}</p>
        )}
        {clearError && !confirm && (
          <p role="alert" className="ui-body text-destructive">
            {t("Не удалось очистить память. Воспоминания не удалены. Повторите через «Очистить память».")}
          </p>
        )}
        {unknown && (
          <>
            <p role="status" className="ui-body">
              {t("Результат неизвестен. Изменение не повторяется автоматически.")}
            </p>
            <Button variant="outline" onClick={() => void controller.check()}>
              {t("Проверить результат")}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
