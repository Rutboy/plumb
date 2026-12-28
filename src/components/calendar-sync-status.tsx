import { editorText as t, getLanguage } from "@/i18n";
import type { CalendarSyncStatus } from "@/lib/calendar/types";

export function syncProblem(code: string) {
  switch (code) {
    case "revoked":
      return t("Сервис отозвал доступ к аккаунту. Встречи скрыты.");
    case "credentials":
      return t("Для обновления календарей введите данные аккаунта заново.");
    case "vault":
      return t("Системное хранилище паролей недоступно.");
    case "identity":
      return t("Не удалось подтвердить, что это прежний аккаунт.");
    case "format":
    case "empty":
      return t("Сервер вернул неполные данные календаря.");
    case "retry":
      return t("Сервис временно ограничил запросы. Попробуйте позже.");
    case "unsafe":
      return t("Сервис вернул небезопасный адрес календаря.");
    case "unauthorized":
    case "access":
    case "missing":
      return t("Не удалось проверить доступ к календарю.");
    case "denied":
      return t("Доступ к календарю отозван.");
    case "network":
    case "timeout":
      return t("Нет связи с сервером календаря.");
    case "limit":
      return t("Ответ сервера превышает допустимый размер.");
    case "local":
      return t("Не удалось сохранить обновление на устройстве.");
    default:
      return t("Не удалось обновить календарь");
  }
}

export function CalendarSyncInfo({
  status,
  available = true,
  selected = true,
  paused = false,
}: {
  status: CalendarSyncStatus;
  available?: boolean;
  selected?: boolean;
  paused?: boolean;
}) {
  const { lastSuccess, problem, fresh } = status;
  const label = !available
    ? problem === "denied"
      ? syncProblem(problem)
      : t("Календарь больше недоступен")
    : !selected
      ? t("Календарь не выбран")
      : paused
        ? t("Синхронизация приостановлена")
        : problem
          ? syncProblem(problem)
          : fresh
            ? t("Данные за 30 прошедших и 90 ближайших дней обновлены")
            : lastSuccess
              ? t("Данные могут быть неполными или устаревшими")
              : t("Первая синхронизация ещё не завершена");
  const date = lastSuccess ? new Date(lastSuccess * 1000) : null;
  return (
    <span className="block text-xs leading-normal text-muted-foreground">
      {label}
      {status.writePhase === "unknown" && (
        <span className="block">{t("Результат неизвестен. Изменение не повторяется автоматически.")}</span>
      )}
      {status.writePhase === "unconfirmed" && (
        <span className="block">{t("Изменение не подтверждено. Проверьте встречу в исходном календаре.")}</span>
      )}
      {date && Number.isFinite(date.getTime()) && (
        <span className="block">
          {t("Последнее успешное обновление периода")}{" "}
          <time dateTime={date.toISOString()}>{date.toLocaleString(getLanguage())}</time>
        </span>
      )}
    </span>
  );
}
