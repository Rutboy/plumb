import { CalendarAiAccess } from "./calendar-ai-access";
import { useEffect, useRef, useState } from "react";
import { CalendarSettingsView, type CalendarProviderState } from "./calendar-settings-view";
import type {
  CalendarIntegrationDTO,
  CalendarProviderKindDTO,
  CalendarSettingsDTO,
  CalendarAccountRequest,
} from "@/lib/calendar/types";
import { local } from "@/platform";
import { editorText as t } from "@/i18n";
type Provider = CalendarProviderKindDTO;
type Integration = CalendarIntegrationDTO;
type ProviderState = CalendarProviderState;
const emptyState = (): ProviderState => ({
  busy: false,
  error: null,
  formOpen: false,
  username: "",
  password: "",
  serverUrl: "",
});

function message(code: string) {
  switch (code) {
    case "unsafe":
      return t("Этот адрес сервера нельзя использовать. Укажите публичный адрес календаря с HTTPS.");
    case "empty":
      return t("Доступных календарей нет. Проверьте календарь в вашем сервисе.");
    case "revoked":
    case "unauthorized":
    case "access":
      return t("Неверный логин или пароль. Проверьте данные и попробуйте ещё раз.");
    case "credentials":
      return t("Системное хранилище паролей недоступно.");
    case "format":
      return t("Сервер вернул неполные данные календаря.");
    case "stale":
    case "local":
      return t("Подключение изменилось. Обновите настройки и попробуйте ещё раз.");
    default:
      return t("Сервер календаря недоступен. Попробуйте подключиться позже.");
  }
}
export function CalendarSettings({
  workspace,
  visible = true,
  onPendingChange,
}: {
  workspace: string;
  visible?: boolean;
  onPendingChange?(pending: boolean): void;
}) {
  const [chat, setChat] = useState<Partial<Record<Provider, { pending: boolean; retry?: boolean; revision: string }>>>(
    {},
  );
  const [settings, setSettings] = useState<CalendarSettingsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<Record<Provider, ProviderState>>(() => ({
    YANDEX: emptyState(),
    CALDAV: emptyState(),
  }));
  const mounted = useRef(false);
  const reload = useRef<() => void>(() => undefined);
  const pending = useRef(new Set<Provider>());
  function updateState(provider: Provider, update: Partial<ProviderState>) {
    if (update.formOpen !== undefined) {
      const field = update.formOpen ? (provider === "CALDAV" ? "server" : "username") : "connect";
      requestAnimationFrame(() => document.getElementById("calendar-" + provider.toLowerCase() + "-" + field)?.focus());
    }
    setStates((current) => ({ ...current, [provider]: { ...current[provider], ...update } }));
  }

  const sequence = useRef(0);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    mounted.current = true;
    async function load() {
      const request = ++sequence.current;
      try {
        const result = await local.calendarAccounts(workspace, { kind: "settings" });
        if ("problem" in result) throw Error();
        if (active && request === sequence.current) {
          setSettings(result);
          setError(null);
        }
      } catch {
        if (active && request === sequence.current) setError(t("Не удалось загрузить настройки календаря."));
      }
    }
    reload.current = () => void load();
    void load();
    const subscription = local.onCalendars(() => void load());
    return () => {
      active = false;
      void subscription.then((stop) => stop());
    };
  }, [workspace, visible]);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  function begin(provider: Provider): boolean {
    if (pending.current.has(provider)) return false;
    pending.current.add(provider);
    onPendingChange?.(true);
    updateState(provider, { busy: true, error: null });
    return true;
  }

  function finish(provider: Provider) {
    pending.current.delete(provider);
    onPendingChange?.(pending.current.size > 0);
    if (mounted.current) updateState(provider, { busy: false });
  }

  async function run(provider: Provider, request: CalendarAccountRequest) {
    if (!begin(provider)) return;
    if (request.kind === "connect") updateState(provider, { password: "" });
    try {
      const result = await local.calendarAccounts(workspace, request);
      if (!mounted.current) return;
      if ("problem" in result) {
        updateState(provider, { error: message(result.problem) });
        return;
      }
      if (request.kind !== "select") updateState(provider, emptyState());
      reload.current();
    } catch {
      if (mounted.current) {
        updateState(provider, { error: message("local") });
        reload.current();
      }
    } finally {
      finish(provider);
    }
  }
  function connectCalDav(provider: Provider) {
    const form = states[provider];
    return run(provider, {
      kind: "connect",
      provider,
      login: form.username.trim(),
      password: form.password,
      revision: settings?.integrations.find((i) => i.provider === provider)?.revision,
      ...(provider === "CALDAV" ? { server: form.serverUrl.trim() } : {}),
    });
  }
  function disconnect({ provider, revision }: Integration) {
    return run(provider, { kind: "disconnect", provider, revision });
  }
  function selectCalendar({ provider, revision }: Integration, calendar: string, selected: boolean) {
    return run(provider, { kind: "select", provider, revision, calendar, selected });
  }
  function access(i: Integration, busy: boolean) {
    const { provider, revision } = i;
    const state = chat[provider];
    const selected = i.calendars.filter((c) => c.available && i.selectedCalendarIds.includes(c.id));
    const granted = selected.filter((c) => i.chatCalendarIds?.includes(c.id));
    const retry = state?.revision === i.chatRevision && state ? state.retry : undefined;
    async function save(enabled: boolean) {
      if (!begin(provider)) return;
      setChat((old) => ({ ...old, [provider]: { pending: true, revision: i.chatRevision } }));
      try {
        const result = await local.calendarAccounts(workspace, {
          kind: "chatAccess",
          provider,
          revision,
          expected: i.chatRevision,
          calendars: enabled ? selected.map((c) => c.id) : [],
        });
        if ("problem" in result) throw Error();
        setChat((old) => ({ ...old, [provider]: undefined }));
        if (mounted.current) {
          ++sequence.current;
          setSettings(result);
        }
      } catch {
        setChat((old) => ({ ...old, [provider]: { pending: false, revision: i.chatRevision, retry: enabled } }));
        reload.current();
      } finally {
        finish(provider);
      }
    }
    return (
      <CalendarAiAccess
        providerName={t(provider === "YANDEX" ? "Яндекс Календарь" : "Другой CalDAV")}
        account={i.account}
        calendars={selected.map((c) => c.name)}
        grantedCalendars={granted.map((c) => c.name)}
        checked={granted.length > 0}
        pending={Boolean(state?.pending)}
        disabled={busy}
        unavailableReason={
          i.needsReconnect || i.error === "identity"
            ? t("Переподключите календарь для доступа Чата.")
            : !selected.length
              ? t("Выберите доступный календарь.")
              : undefined
        }
        needsScopeUpdate={granted.length > 0 && granted.length < selected.length}
        retryEnabled={retry}
        error={retry === undefined ? null : t("Не удалось сохранить доступ Чата.")}
        onChange={save}
      />
    );
  }
  if (!visible) return null;
  return (
    <CalendarSettingsView
      renderIntegrationAccessory={access}
      {...{ settings, error, states, updateState, connectCalDav, selectCalendar, disconnect }}
      reload={() => reload.current()}
    />
  );
}
