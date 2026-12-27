import { useState } from "react";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { editorText } from "@/i18n";
import type { Mutation } from "@/model";

// A committed transaction can be followed by a failed snapshot read. In
// that state retry only the read, without changing or repeating the write.
export function useMeetingWrite() {
  const journal = useJournalController();
  const [refreshOnly, setRefreshOnly] = useState(false);
  async function write(change: Mutation) {
    let committed = refreshOnly;
    try {
      if (committed) {
        await journal.reload();
        setRefreshOnly(false);
      } else
        await journal.mutate(change, () => {
          committed = true;
        });
    } catch (error) {
      if (committed) setRefreshOnly(true);
      throw error;
    }
  }
  return {
    write,
    refreshOnly,
    refreshError: refreshOnly ? editorText("Изменения сохранены. Не удалось обновить календарь.") : null,
  };
}
