import { editorText as t } from "@/i18n";

import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";

export type CalendarAiAccessProps = {
  providerName: string;
  account: string;
  calendars: string[];
  grantedCalendars: string[];
  checked: boolean;
  pending: boolean;
  disabled?: boolean;
  error: string | null;
  unavailableReason?: string;
  needsScopeUpdate: boolean;
  retryEnabled?: boolean;
  onChange: (checked: boolean) => void;
};

// Approved R5 presentation; controllers own all authorization and persistence.
export function CalendarAiAccess({
  providerName,
  account,
  calendars,
  grantedCalendars,
  checked,
  pending,
  disabled,
  error,
  unavailableReason,
  needsScopeUpdate,
  retryEnabled,
  onChange,
}: CalendarAiAccessProps) {
  const id = useId();
  const description = unavailableReason
    ? `${unavailableReason}${checked ? " " + t("Доступ к Чату можно отключить.") : ""}`
    : needsScopeUpdate
      ? `${t("Доступны Чату")} · ${grantedCalendars.join(", ")}. ${t("Новые календари пока не разрешены.")}`
      : null;
  return (
    <div className="grid min-w-0 gap-2" aria-busy={pending}>
      <div className="flex min-h-control items-center justify-between gap-4">
        <Label htmlFor={id} className="min-h-control min-w-0 flex-1 leading-normal">
          {t("Использовать встречи в Чате")}
          <span className="sr-only"> · {providerName}</span>
        </Label>
        <div className="flex shrink-0 items-center gap-1">
          <span className="flex size-4 items-center justify-center">
            {pending && <Spinner aria-label={t("Сохранение настройки")} className="motion-reduce:animate-none" />}
          </span>
          <Label htmlFor={id} className="flex min-h-control min-w-control items-center justify-center">
            <Switch
              id={id}
              aria-label={`${t("Использовать встречи в Чате")} · ${providerName}`}
              aria-describedby={
                [description && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined
              }
              checked={checked}
              disabled={disabled || pending || (Boolean(unavailableReason) && !checked)}
              onCheckedChange={onChange}
            />
          </Label>
        </div>
      </div>
      <p className="text-sm leading-normal text-pretty break-words text-muted-foreground">
        {t("Чат использует только уже импортированные встречи выбранных календарей.")}
      </p>
      {description && (
        <p id={`${id}-help`} className="text-sm leading-normal text-pretty break-words text-muted-foreground">
          {description}
        </p>
      )}
      {needsScopeUpdate && !unavailableReason && (
        <div className="grid gap-1">
          <Button variant="outline" className="w-fit" disabled={pending || disabled} onClick={() => onChange(true)}>
            {t("Обновить разрешение")}
          </Button>
        </div>
      )}
      <span className="sr-only">
        {account}; {t("выбрано календарей")} · {calendars.length}
      </span>
      {error && (
        <div role="alert" id={`${id}-error`} className="grid gap-1 text-sm text-destructive">
          <p>{error}</p>
          <Button
            variant="ghost"
            className="w-fit"
            disabled={pending || disabled}
            onClick={() => onChange(retryEnabled ?? !checked)}
          >
            {t("Повторить")}
          </Button>
        </div>
      )}
    </div>
  );
}
