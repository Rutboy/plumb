import { CalendarDays } from "lucide-react";
import { editorText as t } from "@/i18n";
import { ChatNotice } from "./chat-activity";

export function CalendarAccessNotice({ onSettings }: { onSettings: () => void }) {
  return (
    <ChatNotice
      icon={CalendarDays}
      spacing="comfortable"
      title={t("Доступ к внешним календарям")}
      description={t("Выберите подключение и разрешите Чату использовать импортированные встречи.")}
      actionLabel={t("Настройки Встреч")}
      onAction={onSettings}
    />
  );
}
