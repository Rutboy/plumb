import { editorText as t } from "@/i18n";
import { useEffect, useState } from "react";
import type { Components } from "react-markdown";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KakDelaReadOnlyMarkdown } from "@/lib/editor/kakdela-editor/read-only-markdown";
import { AnswerCode } from "./answer-code";

export function CopyChatText({
  text,
  label = t("Копировать сообщение"),
}: {
  text: string | (() => string);
  label?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("idle"), 2_000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <span className="chat-copy-action">
      <Button
        variant="ghost"
        size="icon"
        aria-label={state === "copied" ? t("Скопировано") : label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(typeof text === "string" ? text : text());
            setState("copied");
          } catch {
            setState("error");
          }
        }}
      >
        {state === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </Button>
      {state === "error" && (
        <span role="status" className="ui-meta">
          {t("Не удалось скопировать. Выделите текст вручную.")}
        </span>
      )}
    </span>
  );
}
const chatComponents: Components = { pre: ({ children }) => <AnswerCode>{children}</AnswerCode> };
export function ChatMarkdown({
  text,
  components,
  streaming = false,
}: {
  text: string;
  components?: Components;
  streaming?: boolean;
}) {
  return (
    <KakDelaReadOnlyMarkdown
      text={text}
      streaming={streaming}
      components={components ? { ...chatComponents, ...components } : chatComponents}
    />
  );
}
