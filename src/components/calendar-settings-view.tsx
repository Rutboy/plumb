import { CalendarSyncInfo, syncProblem } from "./calendar-sync-status";
import { editorText as t } from "@/i18n";
import { local } from "@/platform";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { CalendarIntegrationDTO, CalendarProviderKindDTO, CalendarSettingsDTO } from "@/lib/calendar/types";
export type CalendarProviderState = {
  busy: boolean;
  error: string | null;
  formOpen: boolean;
  username: string;
  password: string;
  serverUrl: string;
};
const providers: { id: CalendarProviderKindDTO; name: string }[] = [
  { id: "YANDEX", name: "Яндекс Календарь" },
  { id: "CALDAV", name: "Другой CalDAV" },
];
type Provider = CalendarProviderKindDTO;
type Integration = CalendarIntegrationDTO;
export type CalendarSettingsViewProps = {
  settings: CalendarSettingsDTO | null;
  error: string | null;
  states: Record<Provider, CalendarProviderState>;
  updateState: (provider: Provider, update: Partial<CalendarProviderState>) => void;
  connectCalDav: (provider: "YANDEX" | "CALDAV") => void;
  selectCalendar: (integration: Integration, id: string, checked: boolean) => void;
  disconnect: (integration: Integration) => void;
  reload: () => void;
  actionsPlacement?: "footer" | "identity";
  integrationLayout?: "plain" | "grouped";
  renderIntegrationAccessory?: (integration: Integration, busy: boolean) => ReactNode;
};

// Pure presentation: controllers own requests, persistence and credentials.
export function CalendarSettingsView({
  settings,
  error,
  states,
  updateState,
  connectCalDav,
  selectCalendar,
  disconnect,
  reload,
  actionsPlacement = "footer",
  integrationLayout = "plain",
  renderIntegrationAccessory,
}: CalendarSettingsViewProps) {
  return (
    <div className="grid min-w-0 gap-6">
      <p className="text-sm leading-normal text-muted-foreground">
        {t("Подключайте сторонние календари для работы с ними в Plumb")}
      </p>
      {!settings && !error && <Skeleton className="h-8 w-full" aria-label={t("Загружаем настройки календаря")} />}
      {settings &&
        providers.map(({ id: provider, name: label }) => {
          const integration = settings.integrations.find((source) => source.provider === provider);
          const name = t(label);
          const state = states[provider];
          const fieldPrefix = `calendar-${provider.toLowerCase()}`;
          const actions = (
            <div className="flex min-w-0 flex-wrap gap-2 [&_button]:h-auto [&_button]:max-w-full [&_button]:min-w-0 [&_button]:whitespace-normal [&_button]:break-words [&_button]:py-2">
              {!state.formOpen && (
                <Button
                  id={fieldPrefix + "-connect"}
                  variant={integration ? "outline" : "default"}
                  disabled={state.busy}
                  className="w-fit"
                  onClick={() =>
                    updateState(provider, {
                      formOpen: true,
                      username: integration?.account ?? state.username,
                      serverUrl: integration?.needsReconnect ? "" : (integration?.serverUrl ?? state.serverUrl),
                      error: null,
                    })
                  }
                >
                  {integration
                    ? t("Подключить заново")
                    : t(provider === "YANDEX" ? "Подключить Яндекс Календарь" : "Подключить другой CalDAV")}
                </Button>
              )}
              {integration && (
                <Button
                  variant="ghost"
                  disabled={state.busy}
                  className="w-fit"
                  onClick={() => void disconnect(integration)}
                >
                  {t("Отключить")}
                </Button>
              )}
            </div>
          );
          return (
            <section
              key={provider}
              aria-label={name}
              className={cn(
                "grid min-w-0 gap-4",
                integrationLayout === "grouped"
                  ? "rounded-xl border border-border p-4"
                  : "border-b border-border pb-6 last:border-b-0 last:pb-0",
              )}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">{name}</h3>
                <span className="text-sm text-muted-foreground">
                  {integration
                    ? integration.needsReconnect
                      ? t("Нужно подключить заново")
                      : t("Подключён")
                    : t("Не подключён")}
                </span>
              </div>
              {integration?.account && (
                <p className="break-words text-sm text-muted-foreground">{integration.account}</p>
              )}
              {integration?.serverUrl && (
                <p className="break-all text-xs text-muted-foreground">{integration.serverUrl}</p>
              )}
              {actionsPlacement === "identity" && actions}
              {(integration?.error || integration?.needsReconnect) && (
                <p role="status" className="text-sm leading-normal text-muted-foreground">
                  {syncProblem(integration.error ?? "credentials")}
                </p>
              )}
              {state.formOpen && (
                <form
                  className="grid min-w-0 gap-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void connectCalDav(provider);
                  }}
                >
                  {provider === "YANDEX" ? (
                    <div className="grid gap-2 text-sm leading-normal text-muted-foreground">
                      <p>
                        {t(
                          "Создайте в Яндекс ID пароль приложения для календаря. Используйте его вместо основного пароля аккаунта.",
                        )}
                      </p>
                      <a
                        href="https://id.yandex.ru/security/app-passwords"
                        onClick={(e) => {
                          e.preventDefault();
                          void local.openExternal(e.currentTarget.href);
                        }}
                        className="w-fit rounded-sm text-primary underline underline-offset-4 focus-visible:focus-indicator"
                      >
                        {t("Создать пароль приложения")}
                      </a>
                      <p id={`${fieldPrefix}-hint`}>
                        {t("Для Яндекс 360 укажите полный адрес почты с вашим доменом. Адрес сервера уже задан.")}
                      </p>
                    </div>
                  ) : (
                    <p id={`${fieldPrefix}-hint`} className="text-sm leading-normal text-muted-foreground">
                      {t("Укажите адрес сервера или календаря с HTTPS, логин и пароль приложения вашего сервиса.")}
                    </p>
                  )}
                  <fieldset disabled={state.busy} className="grid min-w-0 gap-4">
                    {provider === "CALDAV" && (
                      <div className="grid min-w-0 gap-2">
                        <Label htmlFor={`${fieldPrefix}-server`}>{t("Адрес сервера")}</Label>
                        <Input
                          id={`${fieldPrefix}-server`}
                          type="url"
                          required
                          maxLength={2048}
                          autoComplete="url"
                          placeholder="https://calendar.example.com"
                          value={state.serverUrl}
                          onChange={(event) => updateState(provider, { serverUrl: event.target.value })}
                          className="min-h-control"
                        />
                      </div>
                    )}
                    <div className="grid min-w-0 gap-2">
                      <Label htmlFor={`${fieldPrefix}-username`}>{t("Логин")}</Label>
                      <Input
                        id={`${fieldPrefix}-username`}
                        required
                        maxLength={320}
                        autoComplete="username"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-describedby={`${fieldPrefix}-hint`}
                        value={state.username}
                        onChange={(event) => updateState(provider, { username: event.target.value })}
                        className="min-h-control"
                      />
                    </div>
                    <div className="grid min-w-0 gap-2">
                      <Label htmlFor={`${fieldPrefix}-password`}>
                        {provider === "YANDEX" ? t("Пароль приложения") : t("Пароль или пароль приложения")}
                      </Label>
                      <Input
                        id={`${fieldPrefix}-password`}
                        type="password"
                        required
                        maxLength={1024}
                        autoComplete="new-password"
                        value={state.password}
                        onChange={(event) => updateState(provider, { password: event.target.value })}
                        className="min-h-control"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit">{state.busy ? t("Подключение…") : t("Подключить")}</Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => updateState(provider, { formOpen: false, password: "", error: null })}
                      >
                        {t("Отмена")}
                      </Button>
                    </div>
                  </fieldset>
                </form>
              )}
              {integration && (
                <fieldset disabled={state.busy || integration.needsReconnect} className="grid min-w-0 gap-1">
                  <legend className="mb-1 text-xs font-medium text-muted-foreground">{t("Календари")}</legend>
                  {integration.calendars.map((calendar) => {
                    const selected = integration.selectedCalendarIds.includes(calendar.id);
                    const label = calendar.primary ? t("Основной") : calendar.name;
                    return (
                      <label
                        key={calendar.id}
                        className="flex min-h-control min-w-0 cursor-pointer items-start gap-2 py-1 text-sm"
                      >
                        <Checkbox
                          className="mt-1 shrink-0"
                          aria-label={label}
                          aria-describedby={fieldPrefix + "-" + calendar.id}
                          checked={selected}
                          onCheckedChange={(checked) => void selectCalendar(integration, calendar.id, checked === true)}
                          disabled={
                            state.busy ||
                            integration.needsReconnect ||
                            (!selected && (!calendar.available || integration.selectedCalendarIds.length >= 100))
                          }
                        />
                        <span className="min-w-0 break-words">
                          {label}
                          <span className="block text-xs text-muted-foreground">
                            {[
                              calendar.rights?.create && t("Создание"),
                              calendar.rights?.update && t("Изменение"),
                              calendar.rights?.delete && t("Удаление"),
                            ]
                              .filter(Boolean)
                              .join(" · ") || t("Только чтение")}
                          </span>
                          <span id={fieldPrefix + "-" + calendar.id}>
                            <CalendarSyncInfo
                              status={calendar}
                              selected={selected}
                              available={calendar.available}
                              paused={integration.needsReconnect || Boolean(integration.error)}
                            />
                          </span>
                        </span>
                      </label>
                    );
                  })}
                  {integration.calendars.length === 0 && !integration.error && (
                    <p className="text-sm text-muted-foreground">
                      {t("Доступных календарей нет. Проверьте календарь в вашем сервисе.")}
                    </p>
                  )}
                </fieldset>
              )}
              {integration && renderIntegrationAccessory?.(integration, state.busy)}
              {actionsPlacement === "footer" && actions}
              {state.error && (
                <p role="alert" className="text-sm text-destructive">
                  {state.error}
                </p>
              )}
            </section>
          );
        })}
      {error && (
        <div role="alert" className="grid gap-1 text-sm text-destructive">
          <p>{error}</p>
          <Button variant="ghost" className="w-fit" onClick={() => reload()}>
            {t("Повторить")}
          </Button>
        </div>
      )}
    </div>
  );
}
