import { useState, useEffect } from "react";
import { aiPlatform } from "./platform";
import { editorText as t } from "./i18n";
import { findSummaryAudioBlock } from "./lib/audio/summary-markdown";
import { Button } from "./components/ui/button";
import { toast } from "sonner";

// If the node was removed or replaced, the saved result still belongs to
// this note. Never guess which of the other blocks should receive it.
export function AudioRecovery({ note, markdown }: { note: string; markdown: string }) {
  const [missing, setMissing] = useState<Awaited<ReturnType<typeof aiPlatform.audioRecovery>>>([]);
  const [text, setText] = useState("");
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const jobs = await aiPlatform.audioRecovery(note);
        if (stopped) return;
        const absent = jobs.filter(
          (j) => !findSummaryAudioBlock(markdown, j.asset, j.occurrence, { allowNested: true }),
        );
        setMissing(absent.filter((j) => j.status === "ready"));
        if (absent.some((j) => j.status !== "ready")) timer = setTimeout(read, 3000);
      } catch {
        if (!stopped) setMissing([]);
      }
    }
    timer = setTimeout(read, 500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [markdown, note]);
  if (!missing.length) return null;
  return (
    <div className="flex flex-col gap-2">
      {missing.map(({ asset, occurrence }) => (
        <Button
          key={occurrence}
          size="compact"
          variant="ghost"
          onClick={async () => {
            try {
              const state = await aiPlatform.audioJob({
                target: { note, asset, occurrence },
                summary: true,
                action: "read",
              });
              setText(state.summary?.result ?? "");
            } catch {
              toast.error(t("Не удалось получить сводку"));
            }
          }}
        >
          {t("Показать сводку удалённой записи")}
        </Button>
      ))}
      {text && (
        <>
          <div className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{text}</div>
          <Button
            variant="ghost"
            size="compact"
            onClick={() =>
              void navigator.clipboard.writeText(text).then(
                () => toast.success(t("Текст скопирован")),
                () => toast.error(t("Не удалось скопировать. Выделите текст и скопируйте его вручную.")),
              )
            }
          >
            {t("Скопировать")}
          </Button>
          <Button variant="ghost" size="compact" onClick={() => setText("")}>
            {t("Скрыть сводку")}
          </Button>
        </>
      )}
    </div>
  );
}
