import { useCallback, useLayoutEffect, useEffect, useRef, useState } from "react";
import { chatRequest } from "@/platform";
import { editorText as t } from "@/i18n";
import type { ChatDocumentDTO } from "@/lib/client/ai-chat";

// SQLite owns the draft. Fence both the route and older polling replies.
export function useChatDocuments(id: string | undefined, enabled: boolean) {
  const [documents, setRows] = useState<ChatDocumentDTO[]>([]);
  const [error, setError] = useState("");
  const [poll, setPoll] = useState(0);
  const [pending, setPending] = useState(false);
  const serial = useRef(0);
  const reset = useCallback((rows: ChatDocumentDTO[]) => {
    serial.current++;
    setRows(rows);
    setError("");
    setPending(false);
  }, []);
  useLayoutEffect(() => {
    reset([]);
    return () => {
      serial.current++;
    };
  }, [id, enabled, reset]);
  const run = useCallback(
    async (
      action:
        | { operation: "list" }
        | { operation: "add"; ticket?: string }
        | { operation: "remove" | "retry"; file: string },
    ) => {
      const token = ++serial.current;
      if (action.operation !== "list") {
        setPending(true);
        setError("");
      }
      try {
        const rows = await chatRequest({ kind: "files", id, action });
        if (token !== serial.current) return;
        setRows(rows);
        if (action.operation === "list" && rows.length === 0)
          setError(t("Срок хранения файлов истёк. Выберите их снова."));
      } catch {
        if (token === serial.current)
          setError(
            action.operation === "retry"
              ? t("Повторите через минуту или выберите другой файл.")
              : t("Не удалось подготовить файлы. Проверьте формат, размер и количество."),
          );
      } finally {
        if (token === serial.current) {
          setPending(false);
          setPoll((n) => n + 1);
        }
      }
    },
    [id],
  );
  useEffect(() => {
    if (!enabled || pending || !documents.length) return;
    const timer = setTimeout(
      () => void run({ operation: "list" }),
      documents.some((d) => d.status === "PROCESSING") ? 350 : 60000,
    );
    return () => clearTimeout(timer);
  }, [documents, enabled, run, pending, error, poll]);
  return {
    documents,
    reset,
    error,
    pending,
    blocked: pending || documents.some((d) => d.status !== "READY"),
    add: useCallback((ticket?: string) => run({ operation: "add", ticket }), [run]),
    remove: (file: string) => run({ operation: "remove", file }),
    retry: (file: string) => run({ operation: "retry", file }),
  };
}
