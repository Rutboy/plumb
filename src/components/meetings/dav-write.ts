import { editorText as t } from "@/i18n";
import { local } from "@/platform";
import type { DavIntent, DavResult } from "@/lib/calendar/types";

export type DavOperation = { workspace: string; intent: DavIntent };
export type Recovery = DavOperation & { action: "check" | "retry" | "reload" | "refresh" };

export async function resolveWrite(
  { workspace, intent }: DavOperation,
  action: "submit" | "check" | "retry",
): Promise<DavResult> {
  if (action === "check") return local.calendarReceipt(workspace, intent);
  try {
    return await local.calendarWrite(workspace, action === "retry" ? { ...intent, retry: true } : intent);
  } catch {
    return { phase: "unknown" };
  }
}
export function uncertain(result: DavResult) {
  return result.phase === "unknown" || result.phase === "sent" || result.phase === "prepared";
}
export function writeMessage(result: DavResult) {
  if (uncertain(result)) return t("Результат пока неизвестен. Проверяем его в календаре.");
  switch (result.problem) {
    case "notAccepted":
      return t("Изменения не отправлены. Проверьте черновик и сохраните ещё раз.");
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
    case "denied":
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
