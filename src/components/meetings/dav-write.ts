import { editorText as t } from "@/i18n";
import type { DavResult } from "@/lib/calendar/types";

export function uncertain(result: DavResult) {
  return result.phase === "unknown" || result.phase === "sent" || result.phase === "prepared";
}
export function writeMessage(result: DavResult) {
  if (uncertain(result)) return t("Результат пока неизвестен. Проверяем его в календаре.");
  switch (result.problem) {
    case "conflict":
      return t("Встреча изменилась в календаре. Обновите данные и проверьте черновик.");
    case "guests":
      return t("Подтвердите возможную отправку уведомлений гостям.");
    case "locked":
      return t("Сервер заблокировал встречу. Попробуйте позже.");
    case "revoked":
    case "identity":
    case "unauthorized":
    case "credentials":
      return t("Нужно подключить заново");
    case "access":
    case "validator":
      return t("Сервер не разрешает это изменение.");
    case "missing":
      return t("Встреча или календарь больше недоступны.");
    case "busy":
      return t("Дождитесь проверки предыдущего изменения в этом календаре.");
    case "retry":
      return t("Сервер просит подождать. Попробуйте позже.");
    case "unconfirmed":
      return t("Изменение не подтверждено. Проверьте встречу в исходном календаре.");
    case "unsupported":
    case "limit":
      return t("Не удалось безопасно изменить событие. Проверьте повторение и часовой пояс в исходном календаре.");
    default:
      return t("Не удалось сохранить встречу в календаре. Проверьте подключение.");
  }
}
