import { editorText } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { aiPlatform, chatRequest } from "@/platform";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { aiProviderIds, type AIProviderId, type AISettingsDTO, type AIChange } from "@/lib/ai/types";
import { speechSettingsChanged } from "@/lib/client/speech";
import { AIKeyForm } from "./ai-key-form";
import { SpeechSection } from "./speech-section";

import styles from "./settings.module.css";

import { MemorySection } from "./memory-section";
import { useMemorySettings } from "./use-memory-settings";

export function AiSection({ focusSpeech }: { focusSpeech?: boolean } = {}) {
  const memory = useMemorySettings();
  return (
    <div className="grid gap-6">
      <ConnectionSection memory={memory} focusSpeech={focusSpeech} />
    </div>
  );
}

function ConnectionSection({
  memory,
  focusSpeech,
}: {
  memory: ReturnType<typeof useMemorySettings>;
  focusSpeech?: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [settings, setSettings] = useState<AISettingsDTO>();
  const [web, setWeb] = useState<boolean>();
  const [webError, setWebError] = useState(false);
  const [webAttempt, setWebAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    chatRequest({ kind: "preference" })
      .then((page) => {
        if (live) setWeb(page);
      })
      .catch(() => {
        if (live) setWebError(true);
      });
    return () => {
      live = false;
    };
  }, [webAttempt]);
  async function updateWeb(enabled: boolean) {
    setAIState("saving");
    setAIOperation("web-search");
    try {
      await chatRequest({ kind: "web", enabled });
      setWeb(enabled);
      setAIState("saved");
      window.dispatchEvent(new Event("chat-web"));
    } catch {
      setAIState("error");
    }
  }
  const [aiOperation, setAIOperation] = useState<AIChange["action"] | "web-search">();
  const [aiState, setAIState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  useEffect(() => {
    let live = true;
    aiPlatform
      .settings()
      .then((value) => {
        if (live) setSettings(value);
      })
      .catch(() => {
        if (live) setAIState("error");
      });
    return () => {
      live = false;
    };
  }, [attempt]);
  useEffect(() => {
    const changed = () => setAttempt((value) => value + 1);
    window.addEventListener(speechSettingsChanged, changed);
    return () => window.removeEventListener(speechSettingsChanged, changed);
  }, []);

  async function updateAI(change: AIChange) {
    if (aiState === "saving") return false;
    setAIOperation(change.action);
    setAIState("saving");
    try {
      const next = await aiPlatform.configure(change);
      setSettings(next);
      setAIState("saved");
      window.dispatchEvent(new Event(speechSettingsChanged));
      return true;
    } catch {
      setAIState("error");
      return false;
    }
  }
  const connection = !settings ? (
    aiState === "error" ? (
      <div className="grid gap-2">
        <p role="alert">{editorText("Не удалось открыть хранилище ключей.")}</p>
        <Button
          variant="outline"
          onClick={() => {
            setAIState("idle");
            setAttempt(attempt + 1);
          }}
        >
          {editorText("Повторить")}
        </Button>
      </div>
    ) : (
      <p role="status">{editorText("Загрузка…")}</p>
    )
  ) : null;
  const aiProvider = settings?.provider,
    aiHasKey = settings?.hasKey;
  const status = (
    <>
      {aiState === "error" && aiOperation !== "save" && (
        <p className="text-sm text-destructive" role="alert">
          {editorText("Не удалось сохранить настройки ИИ. Попробуйте ещё раз.")}
        </p>
      )}
      {aiState === "saving" && aiOperation !== "save" && (
        <p className="text-sm text-muted-foreground" role="status">
          {aiOperation === "delete" ? editorText("Удаляем API-ключ…") : editorText("Сохраняем настройки ИИ…")}
        </p>
      )}
      {aiState === "saved" && (
        <p className="text-sm text-muted-foreground" role="status">
          {aiOperation === "save"
            ? editorText("Ключ сохранён. Его действительность не проверялась.")
            : editorText("Настройки ИИ сохранены")}
        </p>
      )}
    </>
  );
  return (
    <>
      {connection ?? (
        <div role="group" aria-label={editorText("Подключение ИИ")} className="grid min-w-0 gap-4">
          <div className="grid gap-2">
            <Label htmlFor="ai-provider">{editorText("ИИ-провайдер")}</Label>
            <Select
              value={aiProvider ?? "NONE"}
              disabled={aiState === "saving"}
              onValueChange={(value) => {
                void updateAI({ action: "select", provider: value === "NONE" ? null : (value as AIProviderId) });
              }}
            >
              <SelectTrigger id="ai-provider" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="NONE">{editorText("Не выбрано")}</SelectItem>
                {aiProviderIds.map((provider) => (
                  <SelectItem key={provider} value={provider}>
                    {provider === "OPENAI" ? "OpenAI" : "OpenRouter"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!aiProvider && (
            <p className="text-sm text-muted-foreground">
              {editorText(
                "Выберите внешнего ИИ-провайдера и добавьте его API-ключ. Стоимость запросов определяет провайдер.",
              )}
            </p>
          )}
          {aiProvider && (
            <AIKeyForm
              key={aiProvider}
              id="ai-api-key"
              label={editorText("API-ключ")}
              hasKey={!!aiHasKey}
              pending={aiState === "saving"}
              error={aiState === "error" && aiOperation === "save"}
              saved={aiState === "saved" && aiOperation === "save"}
              onSave={(key) => updateAI({ action: "save", provider: aiProvider, key })}
              onDelete={() => void updateAI({ action: "delete", provider: aiProvider })}
            />
          )}

          {aiOperation !== "web-search" && status}
        </div>
      )}
      <SpeechSection focus={focusSpeech} textProvider={aiProvider} />
      <div role="group" aria-label={editorText("Поведение Чата")} className="grid min-w-0 gap-6 border-t pt-6">
        <div className={styles.webSearchToggle}>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="ai-web-search">{editorText("Поиск в интернете")}</Label>
            <p id="ai-web-search-description" className="text-sm leading-normal text-muted-foreground">
              {editorText("Находит информацию в интернете. Может увеличить стоимость ответа.")}
            </p>
          </div>
          <Label htmlFor="ai-web-search" className={styles.webSearchSwitchTarget}>
            <Switch
              id="ai-web-search"
              checked={web ?? false}
              disabled={web === undefined || !settings || aiState === "saving"}
              aria-describedby="ai-web-search-description"
              onCheckedChange={(value) => void updateWeb(value)}
            />
          </Label>
        </div>
        {webError && (
          <div className="grid gap-2">
            <p role="alert" className="text-sm text-destructive">
              {editorText("Не удалось загрузить настройку веб-поиска.")}
            </p>
            <Button
              variant="outline"
              onClick={() => {
                setWebError(false);
                setWebAttempt((value) => value + 1);
              }}
            >
              {editorText("Повторить")}
            </Button>
          </div>
        )}
        {aiOperation === "web-search" && status}
        <MemorySection controller={memory} />
      </div>
    </>
  );
}
